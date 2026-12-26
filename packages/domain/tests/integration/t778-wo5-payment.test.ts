/**
 * T-778 WO-5 - confirming and taking back a wallet payment. docs/tasks/778-wo-5.md.
 * MUTANT INDEX: confirm without the flag or the tender check; unconfirm without locking the session first; unconfirm after the sale.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { insertTenderRaw } from '../../../db/tests/integration/_fixtures/t629-tender';
import { addLines, cancelLine } from '../../src/pos/order';
import { unconfirmWalletPayment } from '../../src/site/staff';
import { asOrg, closeAll, sql, uuid } from './_fixtures/t525-pos';
import { accept, at, confirm, eventKinds, order, orderRow, pay, receiptsOf, sentenceOf, sessionLines, sessionOf, shop, siteAudit, type Shop } from './_fixtures/site-staff';

let s: Shop;
beforeAll(async () => {
  s = await shop();
});
afterAll(closeAll);

const unconfirm = (orderId: string, reason = 'Money not in the app') =>
  asOrg(s.f.orgId, (tx) => unconfirmWalletPayment(tx, s.f.counter, { ...at(s, orderId), reason }));
const wallet = (status?: string) => order(s, { payMethod: 'wallet', status });

describe('confirm', () => {
  it('records who, the reference and the tender, and moves the order to placed', async () => {
    const id = await wallet();
    expect(await confirm(s, id, { reference: '  REF-1\t\n' })).toEqual({ wrote: true });
    expect(await orderRow(id)).toMatchObject({ status: 'placed', confirmed: true, wallet_reference: 'REF-1', tender_id: s.f.gcash, payment_confirmed_by: s.f.counterId });
    expect(await eventKinds(id)).toEqual(['payment_confirmed']);
    const [row] = (await siteAudit(s.f)).filter((a) => a.entity_id === id);
    expect(row).toMatchObject({ action: 'site_order.payment_confirmed', actor_person_id: s.f.counterId, after: { status: 'placed', tenderId: s.f.gcash } });
    expect(JSON.stringify(row)).not.toContain('REF-1');
  });

  it('brings an expired order back when the money arrives late', async () => {
    const id = await wallet('expired');
    await confirm(s, id);
    expect(await orderRow(id)).toMatchObject({ status: 'placed', confirmed: true });
  });

  it('the same confirmation again writes nothing; a different one is refused', async () => {
    const id = await wallet();
    await confirm(s, id);
    expect(await confirm(s, id)).toEqual({ wrote: false });
    expect(await eventKinds(id)).toEqual(['payment_confirmed']);
    expect(await sentenceOf(confirm(s, id, { reference: 'OTHER' }))).toMatch(/already confirmed/);
  });

  it('needs the flag, a reference of 4 to 40 characters and an active wallet tender of this store', async () => {
    const id = await wallet();
    const [acct] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${s.f.orgId}, ${s.f.store2Id}, 'Wallet B', 'bank', '1140', 'office') returning id`;
    const elsewhere = await insertTenderRaw(sql, { orgId: s.f.orgId, storeId: s.f.store2Id, name: 'GCash', kind: 'wallet', moneyAccountId: acct!.id, isActive: true });
    for (const checkedApp of [false, undefined, 'true']) expect(await sentenceOf(confirm(s, id, { checkedApp }))).toMatch(/Check in the wallet app/);
    for (const reference of ['', '   ', 'abc', 'x'.repeat(41), 'ab\u0000cd', 7, undefined]) expect(await sentenceOf(confirm(s, id, { reference }))).toMatch(/^The reference number (is required|must be 4 to 40 characters)\.$/);
    for (const tenderId of [s.f.cash, s.f.mayaOff, elsewhere, uuid()]) expect(await sentenceOf(confirm(s, id, { tenderId }))).toMatch(/wallet payment types/);
    expect(await orderRow(id)).toMatchObject({ status: 'awaiting_payment', confirmed: false, wallet_reference: null });
    expect(await eventKinds(id)).toEqual([]);
    expect(await confirm(s, id, { reference: 'x'.repeat(40) })).toEqual({ wrote: true });
  });

  it('refuses a reference another order of the store already holds on that tender', async () => {
    const taken = 'This reference is already on another online order. Check the wallet app again.';
    const first = await wallet();
    await confirm(s, first, { reference: 'Gx-9001' });
    const second = await wallet();
    expect(await sentenceOf(confirm(s, second, { reference: '  gX-9001 ' }))).toBe(taken);
    expect(await orderRow(second)).toMatchObject({ status: 'awaiting_payment', confirmed: false });
    await unconfirm(first);
    expect(await confirm(s, second, { reference: 'Gx-9001' })).toEqual({ wrote: true });
  });

  it.each([
    ['cancelled', 'This order was cancelled.'],
    ['rejected', 'This order was rejected.'],
  ])('refuses a %s order', async (status, sentence) => {
    const id = await wallet(status);
    expect(await sentenceOf(confirm(s, id))).toBe(sentence);
    expect(await orderRow(id)).toMatchObject({ status, confirmed: false });
  });

  it('refuses a cash order', async () => {
    const id = await order(s);
    expect(await sentenceOf(confirm(s, id))).toMatch(/cash order/);
    expect(await orderRow(id)).toMatchObject({ status: 'placed', confirmed: false });
  });
});

describe('take back', () => {
  it('moves a placed order back to waiting for payment and forgets the confirmation', async () => {
    const id = await wallet();
    await confirm(s, id);
    expect(await unconfirm(id)).toEqual({ wrote: true });
    expect(await orderRow(id)).toMatchObject({ status: 'awaiting_payment', confirmed: false, wallet_reference: null, tender_id: null, payment_confirmed_by: null });
    expect(await eventKinds(id)).toEqual(['payment_confirmed', 'payment_unconfirmed']);
    expect(await unconfirm(id)).toEqual({ wrote: false });
  });

  it('needs a reason', async () => {
    const id = await wallet();
    await confirm(s, id);
    expect(await sentenceOf(unconfirm(id, ''))).toMatch(/reason/i);
    expect(await orderRow(id)).toMatchObject({ confirmed: true });
  });

  it('an accepted order keeps its status and its sale stays refused until a payment is confirmed again', async () => {
    const id = await wallet();
    await confirm(s, id);
    await accept(s, id);
    await unconfirm(id);
    expect(await orderRow(id)).toMatchObject({ status: 'accepted', confirmed: false });
    expect(await sentenceOf(pay(s, id))).toBe('Confirm the wallet payment first.');
    expect(await receiptsOf(id)).toBe(0);
    await confirm(s, id);
    expect(await orderRow(id)).toMatchObject({ status: 'accepted', confirmed: true });
    await pay(s, id);
    expect(await receiptsOf(id)).toBe(1);
    expect(await sentenceOf(unconfirm(id))).toBe('This order was already sold. Refund the sale instead.');
    expect(await orderRow(id)).toMatchObject({ confirmed: true });
  });

  it('waits for the session lock a sale holds, before it touches the order', async () => {
    const id = await wallet();
    await confirm(s, id);
    await accept(s, id);
    let pending!: Promise<unknown>;
    await sql.begin(async (tx) => {
      await tx`select 1 from table_sessions where id = ${id} for update`;
      let done = false;
      pending = unconfirm(id).finally(() => {
        done = true;
      });
      pending.catch(() => undefined);
      let waiting = 0;
      for (let i = 0; i < 200 && waiting === 0 && !done; i++) {
        waiting = (await sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)[0]!.n;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(done, 'the take-back finished while a sale held the session').toBe(false);
      expect(waiting).toBeGreaterThan(0);
      // the order row is still free: the take-back is waiting for the session, not holding the order
      await tx`select 1 from site_orders where id = ${id} for update nowait`;
      await tx`update table_sessions set status = 'voided', voided_by = ${s.f.counterId}, voided_at_device = now(), void_reason = 'held' where id = ${id}`;
    });
    await pending;
    expect((await sessionOf(id))!.status).toBe('voided');
    expect(await orderRow(id)).toMatchObject({ confirmed: false });
  });
});

describe('the sale takes in what the diner already sent', () => {
  const diner = 'The diner already paid 360.00 by GCash. Take that amount on it. If the bill is lower now, put it back first, then refund the difference after the sale.';
  const on = (tenderId: string, amount: string) => ({ tenderId, amount, referenceNo: 'SALE-1', toCheck: false });
  const accepted = async () => {
    const id = await wallet();
    await confirm(s, id);
    await accept(s, id);
    return id;
  };
  const ring = (id: string, payments: Parameters<typeof pay>[3]) => pay(s, id, undefined, payments);
  const unsold = async (id: string) => {
    expect(await receiptsOf(id)).toBe(0);
    expect((await sessionOf(id))!.status).toBe('open');
  };

  it('refuses cash, and another wallet tender', async () => {
    const id = await accepted();
    expect(await sentenceOf(ring(id, [{ tenderId: s.f.cash, amount: '360.00', toCheck: false }]))).toBe(diner);
    const [acct] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${s.f.orgId}, ${s.f.storeId}, 'Wallet C', 'bank', '1140', 'office') returning id`;
    const maya = await insertTenderRaw(sql, { orgId: s.f.orgId, storeId: s.f.storeId, name: 'Maya C', kind: 'wallet', moneyAccountId: acct!.id, isActive: true });
    expect(await sentenceOf(ring(id, [on(maya, '360.00')]))).toBe(diner);
    await unsold(id);
  });

  it('refuses a bill that is now lower than what the diner sent', async () => {
    const id = await accepted();
    const juice = (await sessionLines(id))[1]!;
    await asOrg(s.f.orgId, (tx) => cancelLine(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, lineId: juice.id, reason: 'Ran out' }));
    expect(await sentenceOf(ring(id, [on(s.f.gcash, '300.00')]))).toBe(diner);
    await unsold(id);
  });

  it('takes an extra line paid in cash on top of the full wallet amount', async () => {
    const id = await accepted();
    await asOrg(s.f.orgId, (tx) => addLines(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId: id, lines: [{ lineId: uuid(), menuItemId: s.juice.itemId, variantId: s.juice.variantId, qty: 1, optionValueIds: [], addedAtDevice: new Date() }] }));
    await ring(id, [on(s.f.gcash, '360.00'), { tenderId: s.f.cash, amount: '60.00', toCheck: false }]);
    expect(await receiptsOf(id)).toBe(1);
  });

  it('takes the exact amount', async () => {
    const id = await accepted();
    await ring(id, [on(s.f.gcash, '360.00')]);
    expect(await receiptsOf(id)).toBe(1);
  });
});
