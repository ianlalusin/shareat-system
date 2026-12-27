/**
 * T-778 WO-7b - what the till reads about an online table, and one order of each kind from placed to handed over.
 * MUTANT INDEX: put the phone number in the table read; add `online` to an ordinary table; a confirm that does not move the state version.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getSessionBill, listOpenStands, voidUnpaidSession } from '../../src/pos/sale';
import { buildPosSnapshot } from '../../src/pos/snapshot';
import { openStand } from '../../src/pos/order';
import { markHandedOver, unconfirmWalletPayment } from '../../src/site/staff';
import { asOrg, closeAll, nowIso, RATES, sql, uuid } from './_fixtures/t525-pos';
import { accept, at, confirm, NAME, order, orderRow, pay, PHONE, receiptsOf, sentenceOf, shop, type Shop } from './_fixtures/site-staff';

let s: Shop;
beforeAll(async () => {
  s = await shop();
});
afterAll(closeAll);

const read = (sessionId: string) => asOrg(s.f.orgId, (tx) => getSessionBill(tx, s.f.counter, { storeId: s.f.storeId, sessionId }, RATES));
const stands = () => asOrg(s.f.orgId, (tx) => listOpenStands(tx, s.f.counter, { storeId: s.f.storeId }));
const version = async () => (await sql<{ v: string }[]>`select state_version::text as v from pos_stores where store_id = ${s.f.storeId}`)[0]!.v;
const noDiner = (body: unknown) => {
  const text = JSON.stringify(body);
  for (const secret of [PHONE, NAME, '1 Test Street']) expect(text).not.toContain(secret);
};

describe('the table read', () => {
  it('confirmed wallet: order id, status, pay method, total, tender and reference, and nothing about the diner', async () => {
    const id = await order(s, { payMethod: 'wallet', delivery: true });
    await confirm(s, id, { reference: 'REF-777001' });
    await accept(s, id);
    const bill = await read(id);
    expect(bill.online).toEqual({ orderId: id, status: 'accepted', payMethod: 'wallet', total: '410.00', tenderId: s.f.gcash, tenderName: 'GCash', reference: 'REF-777001' });
    noDiner(bill);
  });

  it('unconfirmed wallet: no tender and no reference; confirm and take back each move the state version', async () => {
    const id = await order(s, { payMethod: 'wallet' });
    await confirm(s, id);
    await accept(s, id);
    const before = await version();
    await asOrg(s.f.orgId, (tx) => unconfirmWalletPayment(tx, s.f.counter, { ...at(s, id), reason: 'Money not in the app' }));
    const taken = await version();
    expect(taken).not.toBe(before);
    expect((await read(id)).online).toEqual({ orderId: id, status: 'accepted', payMethod: 'wallet', total: '360.00' });
    await confirm(s, id);
    expect(await version()).not.toBe(taken);
    expect((await read(id)).online).toMatchObject({ tenderId: s.f.gcash });
  });

  it('cash order: pay method cod, and the open list says it is an online table', async () => {
    const id = await order(s);
    await accept(s, id);
    expect((await read(id)).online).toEqual({ orderId: id, status: 'accepted', payMethod: 'cod', total: '360.00' });
    const list = await stands();
    expect(list.stands.find((t) => t.sessionId === id)).toMatchObject({ online: true });
    noDiner(list);
  });

  it('an ordinary table gets nothing added', async () => {
    const sessionId = uuid();
    await asOrg(s.f.orgId, (tx) => openStand(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: nowIso() }));
    expect(await read(sessionId)).not.toHaveProperty('online');
    expect((await stands()).stands.find((t) => t.sessionId === sessionId)).not.toHaveProperty('online');
    await asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, reason: 'Test table', voidedAtDevice: nowIso(), offline: false }));
  });
});

describe('the tablet price list', () => {
  it('carries the online price of each size and no diner', async () => {
    const snap = await asOrg(s.f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: s.f.pairingId, orgId: s.f.orgId, storeId: s.f.storeId } }, RATES));
    const item = snap.body.menu.menu.items.find((i) => i.id === s.bento.itemId)!;
    expect(item.variants[0]!.channels.store).toMatchObject({ orderable: true, amount: '120.00' });
    expect(item.variants[0]!.channels.online).toMatchObject({ orderable: true, amount: '150.00' });
    noDiner(snap.body);
  });
});

describe('an order from placed to handed over', () => {
  const hand = (id: string) => asOrg(s.f.orgId, (tx) => markHandedOver(tx, s.f.counter, at(s, id)));

  it('wallet: confirm, accept, the sale on the confirmed tender, handed over', async () => {
    const id = await order(s, { payMethod: 'wallet' });
    await confirm(s, id);
    await accept(s, id);
    expect(await sentenceOf(hand(id))).toBe('Ring the sale on the Pay screen first.');
    await pay(s, id);
    expect(await receiptsOf(id)).toBe(1);
    expect(await hand(id)).toEqual({ wrote: true });
    expect((await orderRow(id)).status).toBe('completed');
  });

  it('cash: accept, the sale in cash, handed over', async () => {
    const id = await order(s);
    await accept(s, id);
    await pay(s, id);
    expect(await receiptsOf(id)).toBe(1);
    expect(await hand(id)).toEqual({ wrote: true });
    expect((await orderRow(id)).status).toBe('completed');
  });
});
