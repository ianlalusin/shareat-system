/** T-778 WO-7a - a paid website order whose table was voided offline has no sale to ring, so the way out is to send the money back. MUTANT INDEX: keep the old "Complete the sale" sentence for a voided table. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { voidUnpaidSession } from '../../src/pos/sale';
import { listOpenSiteOrders, rejectOrCancelSiteOrder, unconfirmWalletPayment } from '../../src/site/staff';
import { asOrg, closeAll, nowIso } from './_fixtures/t525-pos';
import { accept, at, confirm, order, orderRow, sentenceOf, sessionOf, shop, type Shop } from './_fixtures/site-staff';

const SEND_BACK = 'Send the money back in the wallet app, take the payment back here, then cancel.';
let s: Shop;
beforeAll(async () => {
  s = await shop();
});
afterAll(closeAll);

const voidOffline = (sessionId: string) =>
  asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, reason: 'Wrong table', voidedAtDevice: nowIso(), offline: true }));
const cancel = (orderId: string) => asOrg(s.f.orgId, (tx) => rejectOrCancelSiteOrder(tx, s.f.counter, { ...at(s, orderId), reason: 'Table was voided' }));
const listed = async (orderId: string) =>
  (await asOrg(s.f.orgId, (tx) => listOpenSiteOrders(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId }))).orders.find((o) => o.orderId === orderId)!;

describe('a paid order whose table was voided', () => {
  it('says to send the money back, and cancels once the payment is taken back', async () => {
    const id = await order(s, { payMethod: 'wallet' });
    await confirm(s, id);
    await accept(s, id);
    expect(await listed(id)).toMatchObject({ tableVoided: false, tenderId: s.f.gcash });
    await voidOffline(id);
    expect(await listed(id)).toMatchObject({ tableVoided: true, paid: false, paymentConfirmed: true });
    expect(await sentenceOf(cancel(id))).toBe(SEND_BACK);
    expect((await orderRow(id)).status).toBe('accepted');
    await asOrg(s.f.orgId, (tx) => unconfirmWalletPayment(tx, s.f.counter, { ...at(s, id), reason: 'Money sent back' }));
    expect(await cancel(id)).toEqual({ wrote: true });
    expect((await orderRow(id)).status).toBe('cancelled');
    expect((await sessionOf(id))!.status).toBe('voided');
  });
});
