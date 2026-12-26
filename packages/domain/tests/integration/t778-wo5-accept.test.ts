/**
 * T-778 WO-5 - Accept turns a website order into an online take-out session through the existing sale path. docs/tasks/778-wo-5.md.
 * MUTANT INDEX: skip idempotency; accept without authorize; drop the total comparison; price at accept time; skip the delivery fee.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv5 } from '../../src/pos/shared';
import { applyPosEvents } from '../../src/pos/inbox';
import { insOffer } from '../../../db/tests/integration/_fixtures/t401-menu';
import { acceptSiteOrder } from '../../src/site/staff';
import { asOrg, closeAll, ev, nowIso, sql, stateVersionOf, uuid } from './_fixtures/t525-pos';
import {
  accept, at, chargesOf, eventKinds, NAME, order, orderRow, PHONE, sentenceOf, sessionLines, sessionOf, shop, siteAudit, type Shop,
} from './_fixtures/site-staff';

let s: Shop;
beforeAll(async () => {
  s = await shop();
});
afterAll(closeAll);

const nothingWritten = async (orderId: string, status = 'placed') => {
  expect(await orderRow(orderId)).toMatchObject({ status, session_id: null });
  expect(await sessionOf(orderId)).toBeUndefined();
  expect(await sql`select 1 from table_session_lines where session_id = ${orderId}`).toHaveLength(0);
  expect(await eventKinds(orderId)).toEqual([]);
  expect(await sql`select 1 from audit_log where entity_id = ${orderId}`).toHaveLength(0);
};

describe('accept', () => {
  it('opens an online take-out session with the lines at online prices, a ticket per station, the fee, the event and the audit row', async () => {
    const id = await order(s, { delivery: true, notes: `  no onions\nplease ${'x'.repeat(300)}` });
    const before = await stateVersionOf(s.f);
    expect(await accept(s, id)).toEqual({ wrote: true, sessionId: id });

    expect(await sessionOf(id)).toEqual({ status: 'open', mode: 'take_out', price_channel: 'online', heads_cashier: 0, seating_note: 'Online delivery' });
    const lines = await sessionLines(id);
    expect(lines.map((l) => [l.id, l.qty, l.unit_price, l.kitchen_station_id, l.kitchen_status])).toEqual([
      [uuidv5('line-0', id), 2, '150.00', s.f.grill, 'queued'],
      [uuidv5('line-1', id), 1, '60.00', s.bar, 'queued'],
    ]);
    expect(lines[0]!.note).toBe(`no onions please ${'x'.repeat(300)}`.slice(0, 200));
    expect(lines[1]!.note).toBe(lines[0]!.note);
    expect(await chargesOf(id)).toEqual([{ name: 'Delivery fee', unit_amount: '50.00', qty: 1, status: 'active' }]);
    expect(await orderRow(id)).toMatchObject({ status: 'accepted', session_id: id });
    expect(await eventKinds(id)).toEqual(['accepted']);
    const [row] = (await siteAudit(s.f)).filter((a) => a.entity_id === id);
    expect(row).toMatchObject({ action: 'site_order.status_changed', actor_person_id: s.f.counterId, store_id: s.f.storeId, before: { status: 'placed' }, after: { status: 'accepted' } });
    expect(await stateVersionOf(s.f)).toBeGreaterThan(before);

    const mine = await sql`select before, after from audit_log where org_id = ${s.f.orgId}`;
    expect(JSON.stringify(mine)).not.toContain(PHONE);
    expect(JSON.stringify(mine)).not.toContain(NAME);
    expect(JSON.stringify(mine)).not.toContain('Test Street');
  });

  it('a pickup order has no charge and says so on the seating note', async () => {
    const id = await order(s);
    await accept(s, id);
    expect(await chargesOf(id)).toEqual([]);
    expect((await sessionOf(id))!.seating_note).toBe('Online pickup');
  });

  it('accepted twice is one session, one line set, one fee, one event, and writes nothing', async () => {
    const id = await order(s, { delivery: true });
    await accept(s, id);
    const version = await stateVersionOf(s.f);
    const audits = (await siteAudit(s.f)).length;
    expect(await accept(s, id)).toEqual({ wrote: false, sessionId: id });
    expect(await sessionLines(id)).toHaveLength(2);
    expect(await chargesOf(id)).toHaveLength(1);
    expect(await eventKinds(id)).toEqual(['accepted']);
    expect((await siteAudit(s.f)).length).toBe(audits);
    expect(await stateVersionOf(s.f)).toBe(version);
  });

  it('two accepts at the same moment make one session', async () => {
    const id = await order(s, { delivery: true });
    const both = await Promise.all([accept(s, id), accept(s, id)]);
    expect(both.map((r) => r.wrote).sort()).toEqual([false, true]);
    expect(await sessionLines(id)).toHaveLength(2);
    expect(await chargesOf(id)).toHaveLength(1);
  });

  it('charges the price the diner was shown, though the menu and the sold-out mark changed since', async () => {
    const later = await shop();
    const id = await order(later, { lines: [{ item: later.bento, qty: 1, unitPrice: '150.00' }] });
    await new Promise((r) => setTimeout(r, 50));
    await insOffer(later.f, later.bento.variantId, '999', null, 'online');
    const [day] = await sql<{ d: string }[]>`select (now() at time zone 'Asia/Manila' - interval '4 hours')::date::text as d`;
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id, set_at)
              values (${later.f.orgId}, ${later.f.storeId}, ${later.bento.itemId}, ${day!.d}, ${later.f.counterId}, now())`;
    await accept(later, id);
    expect((await sessionLines(id)).map((l) => l.unit_price)).toEqual(['150.00']);
  });

  it('refuses the whole accept when the session total differs from the order total', async () => {
    const id = await order(s, { lines: [{ item: s.bento, qty: 2, unitPrice: '149.50' }] });
    expect(await sentenceOf(accept(s, id))).toBe('The price of this order changed. Call the customer.');
    await nothingWritten(id);
  });

  it('refuses an item no longer on the menu, and writes nothing', async () => {
    const id = await order(s, { lines: [{ item: { itemId: uuid(), variantId: uuid() }, qty: 1, unitPrice: '10.00' }] });
    expect(await sentenceOf(accept(s, id))).toBe('This item is not sold online.');
    await nothingWritten(id);
  });

  it.each([
    ['awaiting_payment', 'Confirm the wallet payment first.'],
    ['cancelled', 'This order was cancelled.'],
    ['rejected', 'This order was rejected.'],
    ['expired', 'This order has expired.'],
  ])('refuses an order that is %s, and writes nothing', async (status, sentence) => {
    const id = await order(s, { payMethod: 'wallet', status });
    expect(await sentenceOf(accept(s, id))).toBe(sentence);
    await nothingWritten(id, status);
  });

  it('refuses a person without record_sale, another store, an unknown person and a tablet that is not paired', async () => {
    const id = await order(s);
    const nobody = { orgId: s.f.orgId, personId: uuid() };
    for (const actor of [s.f.kitchen, s.f.managerOther, nobody]) {
      expect(await sentenceOf(accept(s, id, actor))).not.toBe('');
    }
    const as = (over: Record<string, unknown>) => asOrg(s.f.orgId, (tx) => acceptSiteOrder(tx, s.f.counter, { ...at(s, id), ...over }));
    expect(await sentenceOf(as({ storeId: s.f.store2Id }))).not.toBe('');
    expect(await sentenceOf(as({ pairingId: null }))).toBe('This can only be done on the till tablet.');
    expect(await sentenceOf(as({ pairingId: s.f.pairingRevokedId }))).toMatch(/not paired/);
    await nothingWritten(id);
  });

  it('refuses a person without record_sale who repeats an accept', async () => {
    const id = await order(s);
    await accept(s, id);
    await expect(accept(s, id, s.f.kitchen)).rejects.toMatchObject({ name: 'AuthorizationError' });
  });

  it('gives an order of another store and an unknown order the same answer', async () => {
    const elsewhere = await order(s, { storeId: s.f.store2Id });
    expect(await sentenceOf(accept(s, elsewhere))).toBe('Order not found.');
    expect(await sentenceOf(accept(s, uuid()))).toBe('Order not found.');
  });

  it('the tablet outbox cannot open an online session', async () => {
    const sessionId = uuid();
    const payload = { sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: nowIso(), priceChannel: 'online' };
    const r = await applyPosEvents({ pairing: { pairingId: s.f.pairingId, orgId: s.f.orgId, storeId: s.f.storeId }, events: [ev(1, 'stand.opened', s.f.counterId, payload)] });
    expect(r.results.map((x) => x.status)).toEqual(['quarantined']);
    expect(await sessionOf(sessionId)).toBeUndefined();
  });
});
