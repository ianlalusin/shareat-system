/**
 * T-778 WO-5 - reject and cancel, ready, out, handed over, and the till's list. docs/tasks/778-wo-5.md.
 * MUTANT INDEX: allow cancel after the money arrived; keep the session open on cancel; hand over without a receipt.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openStand } from '../../src/pos/order';
import { voidUnpaidSession } from '../../src/pos/sale';
import {
  confirmWalletPayment, listOpenSiteOrders, markHandedOver, markOutForDelivery, markReady, rejectOrCancelSiteOrder, unconfirmWalletPayment, type SiteOrderActionInput,
} from '../../src/site/staff';
import { asOrg, closeAll, nowIso, sql, uuid } from './_fixtures/t525-pos';
import { accept, at, chargesOf, confirm, eventKinds, NAME, order, orderRow, pay, PHONE, sentenceOf, sessionLines, sessionOf, shop, siteAudit, type Shop } from './_fixtures/site-staff';

const MONEY = 'Money was received. Complete the sale, then refund it.';
const TAKE_BACK = 'Money was received. Send it back in the wallet app, take the payment back here, then reject.';
const ONLINE = 'This is an online order. Cancel it from Online orders.';
let s: Shop;
beforeAll(async () => {
  s = await shop();
});
afterAll(closeAll);

type Act = typeof markReady;
const run = (fn: Act, orderId: string, actor = s.f.counter) => asOrg(s.f.orgId, (tx) => fn(tx, actor, at(s, orderId)));
const tillVoid = (sessionId: string, offline = false) =>
  asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, reason: 'Wrong table', voidedAtDevice: nowIso(), offline }));
const cancel = (orderId: string, reason = 'Diner called') => asOrg(s.f.orgId, (tx) => rejectOrCancelSiteOrder(tx, s.f.counter, { ...at(s, orderId), reason }));

describe('reject and cancel', () => {
  it.each(['placed', 'awaiting_payment'])('rejects a %s order before it is accepted, with no session', async (status) => {
    const id = await order(s, { payMethod: status === 'placed' ? 'cod' : 'wallet', status });
    expect(await cancel(id)).toEqual({ wrote: true });
    expect(await orderRow(id)).toMatchObject({ status: 'rejected', cancel_reason: 'Diner called', session_id: null });
    expect(await eventKinds(id)).toEqual(['rejected']);
    expect(await sessionOf(id)).toBeUndefined();
    expect(await cancel(id)).toEqual({ wrote: false });
    expect(await eventKinds(id)).toEqual(['rejected']);
  });

  it('cancels an accepted order and voids its session, lines and fee', async () => {
    const id = await order(s, { delivery: true });
    await accept(s, id);
    await run(markReady, id);
    await cancel(id);
    expect(await orderRow(id)).toMatchObject({ status: 'cancelled', cancel_reason: 'Diner called' });
    expect((await sessionOf(id))!.status).toBe('voided');
    expect((await sessionLines(id)).map((l) => l.kitchen_status)).toEqual(['cancelled', 'cancelled']);
    expect((await chargesOf(id)).map((c) => c.status)).toEqual(['removed']);
    expect((await siteAudit(s.f)).filter((a) => a.entity_id === id).at(-1)).toMatchObject({ after: { status: 'cancelled', reason: 'Diner called' } });
    expect(await eventKinds(id)).toEqual(['accepted', 'ready', 'cancelled']);
    expect(await sentenceOf(accept(s, id))).toBe('This order was cancelled.');
  });

  it.each(['cod', 'wallet'] as const)('the till cannot void an accepted %s order, and nothing changes', async (payMethod) => {
    const id = await order(s, { payMethod, delivery: true });
    if (payMethod === 'wallet') await confirm(s, id);
    await accept(s, id);
    expect(await sentenceOf(tillVoid(id))).toBe(ONLINE);
    expect((await sessionOf(id))!.status).toBe('open');
    expect((await sessionLines(id)).map((l) => l.kitchen_status)).toEqual(['queued', 'queued']);
    expect((await chargesOf(id)).map((c) => c.status)).toEqual(['active']);
    expect((await orderRow(id)).status).toBe('accepted');
  });

  it('records a void taken offline, and the order can then be cancelled', async () => {
    const id = await order(s);
    await accept(s, id);
    expect(await tillVoid(id, true)).toEqual({ wrote: true });
    expect((await orderRow(id)).status).toBe('accepted');
    expect(await cancel(id)).toEqual({ wrote: true });
    expect((await orderRow(id)).status).toBe('cancelled');
  });

  it('still voids an ordinary take-out session at the till', async () => {
    const id = uuid();
    await asOrg(s.f.orgId, (tx) => openStand(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId: id, mode: 'take_out', headsCashier: 0, openedAtDevice: nowIso() }));
    expect(await tillVoid(id)).toEqual({ wrote: true });
    expect((await sessionOf(id))!.status).toBe('voided');
  });

  it('refuses once the wallet money is confirmed, before and after accept, and allows it when the confirmation is taken back', async () => {
    const id = await order(s, { payMethod: 'wallet' });
    await confirm(s, id);
    expect(await sentenceOf(cancel(id))).toBe(TAKE_BACK);
    await accept(s, id);
    expect(await sentenceOf(cancel(id))).toBe(MONEY);
    expect((await sessionOf(id))!.status).toBe('open');
    expect((await orderRow(id)).status).toBe('accepted');
    await asOrg(s.f.orgId, (tx) => unconfirmWalletPayment(tx, s.f.counter, { ...at(s, id), reason: 'Money not in the app' }));
    await cancel(id);
    expect((await sessionOf(id))!.status).toBe('voided');
  });

  it('refuses a cash order that was already sold', async () => {
    const id = await order(s);
    await accept(s, id);
    await pay(s, id);
    expect(await sentenceOf(cancel(id))).toBe(MONEY);
    expect((await orderRow(id)).status).toBe('accepted');
  });

  it('needs a reason, and an expired order is left alone', async () => {
    const id = await order(s);
    expect(await sentenceOf(cancel(id, ''))).toMatch(/reason/i);
    expect((await orderRow(id)).status).toBe('placed');
    expect(await sentenceOf(cancel(await order(s, { payMethod: 'wallet', status: 'expired' })))).toBe('This order has expired.');
  });
});

describe('ready, out for delivery, handed over', () => {
  it('only an accepted order can be made ready, and a repeat writes nothing', async () => {
    const id = await order(s);
    expect(await sentenceOf(run(markReady, id))).toBe('This order has not been accepted yet.');
    await accept(s, id);
    expect(await run(markReady, id)).toEqual({ wrote: true });
    expect(await run(markReady, id)).toEqual({ wrote: false });
    expect(await eventKinds(id)).toEqual(['accepted', 'ready']);
  });

  it('only a delivery order goes out', async () => {
    const pickup = await order(s);
    await accept(s, pickup);
    expect(await sentenceOf(run(markOutForDelivery, pickup))).toBe('This is a pickup order.');
    const id = await order(s, { delivery: true });
    await accept(s, id);
    await run(markOutForDelivery, id);
    expect((await orderRow(id)).status).toBe('out_for_delivery');
    expect(await sentenceOf(run(markReady, id))).toBe('This order is already out for delivery.');
  });

  it('handed over is refused before a receipt and completes the order after the sale', async () => {
    const id = await order(s, { delivery: true });
    await accept(s, id);
    await run(markOutForDelivery, id);
    expect(await sentenceOf(run(markHandedOver, id))).toBe('Ring the sale on the Pay screen first.');
    expect((await orderRow(id)).status).toBe('out_for_delivery');
    await pay(s, id);
    expect(await run(markHandedOver, id)).toEqual({ wrote: true });
    expect(await run(markHandedOver, id)).toEqual({ wrote: false });
    expect((await orderRow(id)).status).toBe('completed');
    expect((await eventKinds(id)).at(-1)).toBe('completed');
    expect((await siteAudit(s.f)).filter((a) => a.entity_id === id).at(-1)).toMatchObject({ before: { status: 'out_for_delivery' }, after: { status: 'completed' } });
  });

  it('the Pay screen of another paired tablet can ring an accepted order', async () => {
    const [p] = await sql<{ id: string }[]>`insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${s.f.orgId}, ${s.f.storeId}, 'second', ${uuid()}, ${s.f.adminId}) returning id`;
    await sql`insert into pos_terminals (org_id, store_id, terminal_no, pairing_id, created_by) values (${s.f.orgId}, ${s.f.storeId}, 2, ${p!.id}, ${s.f.personId})`;
    const id = await order(s);
    await accept(s, id);
    await pay(s, id, { pairingId: p!.id, terminalNo: 2 });
    expect(await run(markHandedOver, id)).toEqual({ wrote: true });
  });
});

describe('who may', () => {
  it('every action is refused without record_sale at the store', async () => {
    const id = await order(s, { payMethod: 'wallet' });
    const actions: ((input: SiteOrderActionInput, actor: typeof s.f.counter) => Promise<unknown>)[] = [
      (i, a) => asOrg(s.f.orgId, (tx) => confirmWalletPayment(tx, a, { ...i, reference: 'R', tenderId: s.f.gcash, checkedApp: true })),
      (i, a) => asOrg(s.f.orgId, (tx) => unconfirmWalletPayment(tx, a, { ...i, reason: 'No money' })),
      (i, a) => asOrg(s.f.orgId, (tx) => rejectOrCancelSiteOrder(tx, a, { ...i, reason: 'No money' })),
      (i, a) => asOrg(s.f.orgId, (tx) => markReady(tx, a, i)),
      (i, a) => asOrg(s.f.orgId, (tx) => markOutForDelivery(tx, a, i)),
      (i, a) => asOrg(s.f.orgId, (tx) => markHandedOver(tx, a, i)),
      (i, a) => asOrg(s.f.orgId, (tx) => listOpenSiteOrders(tx, a, i)),
    ];
    const nobody = { orgId: s.f.orgId, personId: uuid() };
    for (const [n, act] of actions.entries()) {
      for (const actor of [s.f.kitchen, s.f.managerOther, nobody]) {
        await expect(act(at(s, id), actor), `action ${n}`).rejects.toMatchObject({ name: 'AuthorizationError' });
      }
    }
    expect(await orderRow(id)).toMatchObject({ status: 'awaiting_payment', confirmed: false });
  });
});

describe('the list', () => {
  it('shows this store\'s orders still to act on, with what the till needs', async () => {
    const t = await shop();
    const list = () => asOrg(t.f.orgId, (tx) => listOpenSiteOrders(tx, t.f.counter, { storeId: t.f.storeId, pairingId: t.f.pairingId }));
    const open = await order(t, { delivery: true });
    const late = await order(t, { payMethod: 'wallet', status: 'expired' });
    const old = await order(t, { payMethod: 'wallet', status: 'expired' });
    await sql`update site_orders set created_at = now() - interval '2 days' where id = ${old}`;
    await order(t, { status: 'rejected' });
    await order(t, { status: 'completed' });
    await order(t, { storeId: t.f.store2Id });
    await accept(t, open);
    const { orders } = await list();
    expect(orders.map((o) => o.orderId).sort()).toEqual([open, late].sort());
    expect(orders.find((o) => o.orderId === open)).toMatchObject({
      status: 'accepted', fulfilment: 'delivery', payMethod: 'cod', name: NAME, phone: PHONE, total: '410.00', deliveryFee: '50.00', sessionId: open, paymentConfirmed: false, paid: false,
    });
    await pay(t, open);
    expect((await list()).orders.find((o) => o.orderId === open)!.paid).toBe(true);
  });
});
