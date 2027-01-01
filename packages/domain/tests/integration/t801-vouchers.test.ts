import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-801 - percent, peso and free-item vouchers with terms, on real PostgreSQL. docs/tasks/801-voucher-kinds-and-terms.md section 7. Sales go through the REAL domain (t531 fixture);
 * raw SQL is the oracle.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { AuthorizationError } from '@shareat/auth';
import { RefusalError, withDinerPrincipal } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import {
  addLineDiscount, cancelLine, checkVoucher, getSessionBill, issueVoucherBatch, markSoldOut, openStand, addLines, completeSale, recordRefund, redeemVoucher, removeVoucher, voidUnpaidSession,
} from '../../src';
import { issueDinerJoinCode, joinTableByCode, loadDinerBill } from '../../src/diner';
import { receiptPaperOf, xReading } from '../../src/pos';
import { fillTerms, listVoucherTermsTemplates, retireVoucherTermsTemplate, saveVoucherTermsTemplate, updateVoucherBatchTerms, verifySalesDay } from '../../src';
import { actorOf, asOrg, close, closeAll, D1, D2, iso, journalLines, manila, pinOf, RATES, salesDaysOf, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';

afterAll(closeAll);

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
const inDays = (n: number) => new Date(Date.now() + n * 86400e3);

/** A live world with a default room, 10 kg of the stock item at 100 per kg and "lower stock at each sale" On; pork = 0.2 kg, so a free pork costs 20.00. */
async function stocked() {
  const f = await world('live', TODAY);
  const [t] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, 'STK', 'Stockroom') returning id`;
  const [r] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${f.orgId}, ${f.storeId}, 'MAIN', 'Main room', ${t!.id}, 'operating', true, ${f.personId}) returning id`;
  const [m] = await sql<{ id: string }[]>`
    insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
    values (${f.orgId}, ${f.storeId}, ${r!.id}, ${f.stockItemId}, now() - interval '3 days', 10, 'receipt', 'test', ${uuid()}, ${f.personId}) returning id`;
  await sql`
    insert into stock_layers (org_id, store_id, item_id, received_at, quantity, unit_cost, remaining_quantity, source, source_id, movement_id)
    values (${f.orgId}, ${f.storeId}, ${f.stockItemId}, now() - interval '3 days', 10, 100, 10, 'delivery', ${uuid()}, ${m!.id})`;
  await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
  const [o1] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Olive Owner') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${o1!.id}, ${f.orgId}, 'super_admin')`;
  return { f, owner: actorOf(f.orgId, o1!.id) };
}
type S = Awaited<ReturnType<typeof stocked>>;
type Issue = Parameters<typeof issueVoucherBatch>[2];

const base = { reason: 'promo' as const, name: 'Opening promo', storeIds: null, count: 1 };
const issueOne = async (s: S, o: Partial<Issue> & Pick<Issue, 'gives'>): Promise<{ batchId: string; code: string }> => {
  const { batchId } = await asOrg(s.f.orgId, (tx) => issueVoucherBatch(tx, s.owner, { ...base, expiresAt: inDays(30), ...o }));
  const [c] = await sql<{ code: string }[]>`select code from vouchers where batch_id = ${batchId}`;
  return { batchId, code: c!.code };
};
const percent = (s: S, value: string, o: Partial<Issue> = {}) => issueOne(s, { gives: 'percent', value, ...o });
const fixed = (s: S, value: string, o: Partial<Issue> = {}) => issueOne(s, { gives: 'fixed', value, ...o });

/** A table with `qty` pork at 250.00 each on it. */
async function table(s: S, qty = 2): Promise<{ sessionId: string; lineId: string }> {
  const stand = await s.f.stand();
  const sessionId = uuid();
  const lineId = uuid();
  const at = iso(new Date());
  await asOrg(s.f.orgId, (tx) => openStand(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: at }));
  await asOrg(s.f.orgId, (tx) => addLines(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, lines: [{ lineId, menuItemId: s.f.menu.pork.itemId, variantId: s.f.menu.pork.variantId, qty, addedAtDevice: at }] }));
  return { sessionId, lineId };
}
const input = (s: S, sessionId: string, code: string) => ({ storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, code });
const use = (s: S, sessionId: string, code: string, who = s.f.counter) => asOrg(s.f.orgId, (tx) => redeemVoucher(tx, who, input(s, sessionId, code), RATES));
const check = (s: S, sessionId: string, code: string, who = s.f.counter) => asOrg(s.f.orgId, (tx) => checkVoucher(tx, who, input(s, sessionId, code), RATES));
const remove = (s: S, sessionId: string, who = s.f.counter) => asOrg(s.f.orgId, (tx) => removeVoucher(tx, who, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId }));
const bill = (s: S, sessionId: string) => asOrg(s.f.orgId, (tx) => getSessionBill(tx, s.f.counter, { storeId: s.f.storeId, sessionId }, RATES));
const senior = (s: S, lineId: string) =>
  asOrg(s.f.orgId, (tx) => addLineDiscount(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, discountId: uuid(), lineId, kind: 'senior', qty: 1, dinerNo: 1, appliedAtDevice: iso(new Date()) }, RATES));

async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
const voucher = async (code: string) => (await sql<Record<string, unknown>[]>`select status, used_session_id, used_line_id from vouchers where code = ${code}`)[0]!;
const audits = (f: World, action: string) => sql<{ entity_id: string; after: Record<string, unknown> }[]>`select entity_id, after from audit_log where org_id = ${f.orgId} and action = ${action} order by recorded_at, id`;
const receiptOf = async (sessionId: string) =>
  (await sql<{ subtotal: string; voucher_discount: string; loyalty_discount: string; total: string; device_total: string }[]>`
    select subtotal::text, voucher_discount::text, loyalty_discount::text, total::text, device_total::text from pos_sales_receipts where table_session_id = ${sessionId}`)[0]!;
const snapshot = async (f: World) =>
  JSON.stringify([await sql`select code, status, used_session_id from vouchers where org_id = ${f.orgId} order by code`, await sql`select count(*) from table_session_lines where org_id = ${f.orgId}`, await sql`select count(*) from audit_log where org_id = ${f.orgId} and action like 'voucher.%'`]);

/** Pays an already open table with the server's own figure, as the tablet would. */
async function pay(s: S, sessionId: string, o: { offline?: boolean; minutesAgo?: number; device?: { total: string }; pay?: boolean } = {}) {
  const b = await bill(s, sessionId);
  const p = b.pricing;
  const at = new Date(Date.now() - (o.minutesAgo ?? 0) * 60_000);
  const receiptId = uuid();
  await asOrg(s.f.orgId, (tx) =>
    completeSale(tx, s.f.counter, {
      storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, receiptId, terminalNo: 1, terminalSeq: Math.floor(Math.random() * 1_000_000) + 1, issuedAtDevice: iso(at), offline: o.offline === true,
      device: { subtotal: p.subtotal, discountTotal: p.discountTotal, total: o.device?.total ?? p.total, lines: p.lines.map((l) => ({ lineId: l.lineId, gross: l.gross, discountTotal: l.discountTotal, net: l.net })) },
      payments: o.pay === false ? [] : [{ tenderId: s.f.cash, amount: p.amountDue, toCheck: false }],
      seniors: [],
    }, RATES));
  return receiptId;
}

describe('T-801 a percent or peso voucher on the bill', () => {
  it('using it changes no line: the voucher is used with no line and the bill prices it; the till reads label and tail [kills: a free line, no amount]', async () => {
    const s = await stocked();
    const { code } = await percent(s, '10');
    const { sessionId } = await table(s);
    const got = await use(s, sessionId, code);
    expect(got).toMatchObject({ gives: 'percent', lineId: null, lineName: 'Voucher: 10% off' });
    expect(await voucher(code)).toMatchObject({ status: 'used', used_session_id: sessionId, used_line_id: null });
    const b = await bill(s, sessionId);
    expect([b.pricing.voucherDiscount, b.pricing.total, b.lines.length]).toEqual(['50.00', '450.00', 1]);
    expect(b.voucher).toMatchObject({ label: 'Voucher: 10% off', codeTail: code.slice(-4), kind: 'percent' });
    const everything = JSON.stringify(await sql`select before, after from audit_log where org_id = ${s.f.orgId}`);
    expect(everything.includes(code)).toBe(false);
  });

  it('check answers what it gives and its terms, writes nothing and never logs the code', async () => {
    const s = await stocked();
    const { code } = await percent(s, '15', { maxOff: '300', minBill: '100', terms: 'Until {last day}.\nMinimum bill: {minimum}.' });
    const { sessionId } = await table(s);
    const before = await snapshot(s.f);
    const got = await check(s, sessionId, code);
    expect(got).toMatchObject({ gives: 'percent', words: '15% off, up to ₱300' });
    expect(got.terms).toMatch(/^Until .+\.\nMinimum bill: ₱100\.00\.$/);
    expect(await snapshot(s.f)).toBe(before);
    expect(JSON.stringify(await sql`select before, after from audit_log where org_id = ${s.f.orgId}`).includes(code)).toBe(false);
  });

  it('refusals say why and change nothing: below the minimum, senior bill, a second voucher, a bad or used code', async () => {
    const s = await stocked();
    const min = await fixed(s, '50', { minBill: '600' });
    const { sessionId, lineId } = await table(s);
    const before = await snapshot(s.f);
    expect(await sentenceOf(use(s, sessionId, min.code))).toBe('This voucher needs a bill of at least ₱600.00. This bill is ₱500.00.');
    expect(await sentenceOf(check(s, sessionId, min.code))).toMatch(/at least ₱600.00/);
    expect(await snapshot(s.f)).toBe(before);

    const a = await fixed(s, '50');
    const b = await percent(s, '10');
    await senior(s, lineId);
    expect(await sentenceOf(use(s, sessionId, a.code))).toBe("A voucher can't be used on a senior or PWD bill.");

    const other = await table(s);
    await use(s, other.sessionId, a.code);
    expect(await sentenceOf(use(s, other.sessionId, b.code))).toBe('This bill already has a voucher. Remove it first.');
    expect(await voucher(b.code)).toMatchObject({ status: 'active' });
    expect(await sentenceOf(senior(s, other.lineId))).toBe("This bill has a voucher on it, and a voucher can't be used with a senior or PWD discount. Remove the voucher first.");
    expect(await sentenceOf(use(s, (await table(s)).sessionId, a.code))).toMatch(/already used/);
  });

  // What each case proves: one code at two tables is held by the voucher row lock and the status='active' guard of the update; two codes at one bill by the table lock and the
  // one-money-voucher-per-bill unique index; only the senior + voucher race is held by the table lock alone.
  it('two cashiers, one code; two vouchers, one bill; a senior discount and a voucher at once: one wins each time [third case kills: no table lock]', async () => {
    const s = await stocked();
    const a = await fixed(s, '50');
    const t1 = await table(s);
    const t2 = await table(s);
    const same = await Promise.allSettled([use(s, t1.sessionId, a.code), use(s, t2.sessionId, a.code)]);
    expect(same.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    const t3 = await table(s);
    const [b, c] = [await fixed(s, '50'), await fixed(s, '60')];
    const two = await Promise.allSettled([use(s, t3.sessionId, b.code), use(s, t3.sessionId, c.code)]);
    expect(two.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from vouchers where used_session_id = ${t3.sessionId}`;
    expect(n!.n).toBe(1);

    const t4 = await table(s);
    const d = await fixed(s, '50');
    const mixed = await Promise.allSettled([use(s, t4.sessionId, d.code), senior(s, t4.lineId)]);
    expect(mixed.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('CAPABILITY: without record_sale, Check, Use and Remove are refused', async () => {
    const s = await stocked();
    const { code } = await fixed(s, '50');
    const { sessionId } = await table(s);
    for (const p of [() => check(s, sessionId, code, s.f.kitchen), () => use(s, sessionId, code, s.f.kitchen), () => remove(s, sessionId, s.f.kitchen)]) {
      await expect(p()).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await voucher(code)).toMatchObject({ status: 'active' });
  });

  it('Remove and an unpaid void give it back; Remove on a paid bill is refused and it stays used', async () => {
    const s = await stocked();
    const { code } = await fixed(s, '50');
    const one = await table(s);
    await use(s, one.sessionId, code);
    expect(await remove(s, one.sessionId)).toEqual({ wrote: true });
    expect(await voucher(code)).toMatchObject({ status: 'active', used_session_id: null });
    expect((await audits(s.f, 'voucher.freed'))[0]!.after).toMatchObject({ why: 'removed' });
    expect(await remove(s, one.sessionId)).toEqual({ wrote: false });

    await use(s, one.sessionId, code);
    await asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId: one.sessionId, reason: 'Guest left early', voidedAtDevice: iso(new Date()), offline: true }));
    expect(await voucher(code)).toMatchObject({ status: 'active' });

    const two = await table(s);
    await use(s, two.sessionId, code);
    await pay(s, two.sessionId);
    expect(await sentenceOf(remove(s, two.sessionId))).toMatch(/paid/);
    expect(await voucher(code)).toMatchObject({ status: 'used', used_session_id: two.sessionId });
  });
});

describe('T-801 paying a bill with a money voucher', () => {
  it('the receipt carries the voucher and its identity holds; a tablet without the voucher is recorded at the server price and audited', async () => {
    const s = await stocked();
    const { code } = await percent(s, '10');
    const { sessionId } = await table(s);
    await use(s, sessionId, code);
    await pay(s, sessionId, { device: { total: '500.00' } });
    expect(await receiptOf(sessionId)).toEqual({ subtotal: '500.00', voucher_discount: '50.00', loyalty_discount: '0.00', total: '450.00', device_total: '500.00' });
    expect((await audits(s.f, 'pos.sale_recompute_mismatch'))[0]!.after).toMatchObject({ total: '450.00', voucherDiscount: '50.00' });
  });

  it('a voucher covering the whole bill closes it with no payment and no change', async () => {
    const s = await stocked();
    const { code } = await fixed(s, '900');
    const { sessionId } = await table(s);
    await use(s, sessionId, code);
    await pay(s, sessionId, { pay: false });
    expect(await receiptOf(sessionId)).toMatchObject({ voucher_discount: '500.00', total: '0.00' });
  });

  it('below the minimum: paying is refused and nothing changes; a sale that sat in the offline queue is recorded and the voucher given back', async () => {
    const s = await stocked();
    const { code } = await fixed(s, '50', { minBill: '400' });
    const { sessionId, lineId } = await table(s);
    await use(s, sessionId, code);
    await asOrg(s.f.orgId, (tx) => cancelLine(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, lineId, reason: 'Guest changed their mind' }));
    await asOrg(s.f.orgId, (tx) => addLines(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, lines: [{ lineId: uuid(), menuItemId: s.f.menu.pork.itemId, variantId: s.f.menu.pork.variantId, qty: 1, addedAtDevice: iso(new Date()) }] }));
    const b = await bill(s, sessionId);
    expect([b.pricing.voucherDiscount, b.pricing.voucherBelowMinimum]).toEqual(['0.00', true]);
    expect(await sentenceOf(pay(s, sessionId))).toBe('This bill is below the ₱400.00 minimum for its voucher. Add to the bill or remove the voucher.');
    expect(await voucher(code)).toMatchObject({ status: 'used' });
    await pay(s, sessionId, { offline: true, minutesAgo: 10 });
    expect(await receiptOf(sessionId)).toMatchObject({ voucher_discount: '0.00', total: '250.00' });
    expect(await voucher(code)).toMatchObject({ status: 'active', used_session_id: null });
    expect((await audits(s.f, 'voucher.freed')).at(-1)!.after).toMatchObject({ why: 'below_minimum' });
  });
});

describe('T-801 a covered bill that another tablet cut below the minimum', () => {
  /** A fixed 900 voucher with a 400 minimum covers the 500.00 bill; then the bill drops to 250.00. The tablet, which saw 0.00, sends no payment. */
  async function cut(s: S) {
    const { code } = await fixed(s, '900', { minBill: '400' });
    const { sessionId, lineId } = await table(s);
    await use(s, sessionId, code);
    await asOrg(s.f.orgId, (tx) => cancelLine(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, lineId, reason: 'Guest changed their mind' }));
    await asOrg(s.f.orgId, (tx) => addLines(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, lines: [{ lineId: uuid(), menuItemId: s.f.menu.pork.itemId, variantId: s.f.menu.pork.variantId, qty: 1, addedAtDevice: iso(new Date()) }] }));
    return { code, sessionId };
  }

  it('really queued: recorded with no payment, the voucher given back and the gap recorded [kills: the payment count refusal]', async () => {
    const s = await stocked();
    const { code, sessionId } = await cut(s);
    await pay(s, sessionId, { offline: true, minutesAgo: 10, device: { total: '0.00' }, pay: false });
    expect(await receiptOf(sessionId)).toMatchObject({ voucher_discount: '0.00', total: '250.00', device_total: '0.00' });
    expect(await voucher(code)).toMatchObject({ status: 'active', used_session_id: null });
    expect((await audits(s.f, 'voucher.freed')).at(-1)!.after).toMatchObject({ why: 'below_minimum' });
    const gaps = [...(await audits(s.f, 'pos.sale_payment_shortfall')), ...(await audits(s.f, 'pos.sale_payment_variance'))];
    expect(gaps.map((g) => g.after.gap)).toEqual(['250.00']);
  });

  it('nothing else pays with no payment: not a sale that did not sit in the queue, nor a queued one whose tablet still had money to take', async () => {
    const s = await stocked();
    const { code, sessionId } = await cut(s);
    const below = /below the ₱400\.00 minimum/;
    expect(await sentenceOf(pay(s, sessionId, { device: { total: '0.00' }, pay: false }))).toMatch(below);
    expect(await sentenceOf(pay(s, sessionId, { offline: true, minutesAgo: 0, device: { total: '0.00' }, pay: false }))).toMatch(below);
    expect(await sentenceOf(pay(s, sessionId, { offline: true, minutesAgo: 10, device: { total: '250.00' }, pay: false }))).toMatch(/^Take between 1 and \d+ payments\.$/);
    expect(await voucher(code)).toMatchObject({ status: 'used' });
  });
});

describe('T-801 a website order', () => {
  it('Check and Use are refused on its bill and write nothing', async () => {
    const s = await stocked();
    const { code } = await fixed(s, '50');
    const sessionId = uuid();
    await sql`insert into table_sessions (id, org_id, store_id, stand_id, mode, price_channel, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id)
              values (${sessionId}, ${s.f.orgId}, ${s.f.storeId}, ${null}, 'take_out', 'online', 0, ${s.f.counterId}, now(), ${s.f.pairingId})`;
    const before = await snapshot(s.f);
    expect(await sentenceOf(check(s, sessionId, code))).toBe('This item is not sold online.');
    expect(await sentenceOf(use(s, sessionId, code))).toBe('This item is not sold online.');
    expect(await snapshot(s.f)).toBe(before);
  });
});

describe('T-801 free items', () => {
  const two = (s: S) => issueOne(s, { gives: 'items', items: [{ menuItemId: s.f.menu.pork.itemId, qty: 2 }, { menuItemId: s.f.menu.cola.itemId, qty: 1 }] });

  it('one 0.00 line per item with its quantity; one sold out refuses the whole voucher and names it', async () => {
    const s = await stocked();
    const { code } = await two(s);
    const { sessionId } = await table(s);
    await asOrg(s.f.orgId, (tx) => markSoldOut(tx, s.f.counter, { storeId: s.f.storeId, menuItemId: s.f.menu.cola.itemId }));
    const before = await snapshot(s.f);
    expect(await sentenceOf(use(s, sessionId, code))).toMatch(/Cola.*sold out/);
    expect(await snapshot(s.f)).toBe(before);
    await sql`delete from menu_sold_out where org_id = ${s.f.orgId}`;
    const got = await use(s, sessionId, code);
    expect(got.lineIds).toHaveLength(2);
    const lines = await sql<{ qty: number; unit_price: string }[]>`select qty, unit_price::text from table_session_lines where session_id = ${sessionId} and voucher_id is not null order by qty`;
    expect(lines).toEqual([{ qty: 1, unit_price: '0.00' }, { qty: 2, unit_price: '0.00' }]);
  });

  it('removing one line keeps it used (the pointer moves); removing the last gives it back', async () => {
    const s = await stocked();
    const { code } = await two(s);
    const { sessionId } = await table(s);
    const got = await use(s, sessionId, code);
    const cancel = (lineId: string) => asOrg(s.f.orgId, (tx) => cancelLine(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, lineId, reason: 'Guest changed their mind' }));
    await cancel(got.lineIds[0]!);
    expect(await voucher(code)).toMatchObject({ status: 'used', used_line_id: got.lineIds[1] });
    await cancel(got.lineIds[1]!);
    expect(await voucher(code)).toMatchObject({ status: 'active', used_line_id: null });
  });

  it('the cost of the free items goes to 6650 in one entry per voucher', async () => {
    const s = await stocked();
    const { code } = await two(s);
    await sell(s.f, {
      at: new Date(), items: [{ item: s.f.menu.pork, qty: 1 }], pay: [{ tenderId: s.f.cash, amount: '250.00' }],
      afterLines: async (sessionId) => {
        await use(s, sessionId, code);
      },
    });
    const rows = await sql<{ n: number; debit: string }[]>`
      select count(distinct je.id)::int n, sum(jl.debit)::text debit from journal_entries je join journal_lines jl on jl.entry_id = je.id join accounts a on a.id = jl.account_id
       where je.org_id = ${s.f.orgId} and je.source_type = 'pos_voucher_usage' and a.code = '6650'`;
    expect(rows[0]).toEqual({ n: 1, debit: '60.00' });
  });
});

describe('T-801 issue and terms', () => {
  it('a wrong shape or an unknown fill-in is refused in words and issues nothing', async () => {
    const s = await stocked();
    const bad: (Partial<Issue> & Pick<Issue, 'gives'>)[] = [
      { gives: 'percent', value: '0' }, { gives: 'percent', value: '100.01' }, { gives: 'percent', value: '10.123' }, { gives: 'fixed', value: '0' }, { gives: 'fixed', value: '50', maxOff: '10' },
      { gives: 'items', items: [] }, { gives: 'items', items: [{ menuItemId: s.f.menu.pork.itemId, qty: 11 }] },
      { gives: 'items', items: [{ menuItemId: s.f.menu.pork.itemId, qty: 1 }, { menuItemId: s.f.menu.pork.itemId, qty: 1 }] },
      { gives: 'items', items: [{ menuItemId: s.f.menu.pork.itemId, qty: 1 }], minBill: '10' }, { gives: 'fixed', value: '50', terms: 'Use at {store}.' }, { gives: 'fixed', value: '50', terms: 'x'.repeat(2001) },
    ];
    for (const o of bad) await expect(issueOne(s, o)).rejects.toHaveProperty('userMessage');
    expect(await sentenceOf(issueOne(s, { gives: 'fixed', value: '50', terms: 'Use at {store}.' }))).toMatch(/\{store\}/);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from voucher_batches where org_id = ${s.f.orgId}`;
    expect(n!.n).toBe(0);
  });
});

describe('T-801 a whole day with a percent voucher', () => {
  it('sale, X, Z, sales day, journal (Dr 4920, balanced), reprint, a partial then the full refund, the frozen figure [kills: 4910 or 4900; a refund of 1,000.00; a Z without the figure]', async () => {
    const s = await stocked();
    await sql`update pos_stores set live_from = ${D1} where store_id = ${s.f.storeId}`;
    const { code } = await percent(s, '10', { expiresAt: inDays(60) });
    const at = manila(D1, '12:00');
    const sale = await sell(s.f, {
      at, items: [{ item: s.f.menu.pork, qty: 4 }], pay: [{ tenderId: s.f.cash, amount: '900.00' }], expectTotal: '900.00',
      afterLines: async (sessionId) => {
        await use(s, sessionId, code);
      },
    });
    const paper = await asOrg(s.f.orgId, (tx) => receiptPaperOf(tx, s.f.counter, { storeId: s.f.storeId, receiptId: sale.receiptId }, RATES));
    expect(paper.voucher).toEqual({ label: 'Voucher: 10% off', amount: '100.00' });
    expect(paper.vat).not.toBeNull();

    const x = await asOrg(s.f.orgId, (tx) => xReading(tx, s.f.counter, { storeId: s.f.storeId, terminalId: s.f.terminalId }, { ...RATES, now: () => manila(D1, '13:00') }));
    expect([x.voucherDiscount, x.loyaltyDiscount, x.discountTotal, x.grossTotal]).toEqual(['100.00', '0.00', '0.00', '900.00']);

    await close(s.f, manila(D1, '22:30'), await pinOf(s.f, s.f.managerId));
    const [day] = await salesDaysOf(s.f);
    const [row] = await sql<{ voucher_discount: string; loyalty_discount: string; other_discount: string; z: string }[]>`
      select d.voucher_discount::text, d.loyalty_discount::text, d.other_discount::text, c.voucher_discount::text z from sales_days d join pos_day_closes c on c.id = d.pos_day_close_id where d.id = ${day!.id}`;
    expect(row).toEqual({ voucher_discount: '100.00', loyalty_discount: '0.00', other_discount: '0.00', z: '100.00' });
    await expect(sql`update sales_days set voucher_discount = 0 where id = ${day!.id}`).rejects.toThrow(/POS/);
    const res = await asOrg(s.f.orgId, (tx) => verifySalesDay(tx, s.f.manager, day!.id));
    expect((await journalLines(res.journalEntryId)).map((l) => [l.code, l.debit, l.credit])).toEqual([
      ['1110', '900.00', '0.00'],
      ['4150', '0.00', '1000.00'],
      ['4920', '100.00', '0.00'],
    ]);

    const [line] = await sql<{ id: string }[]>`select id from pos_sales_receipt_lines where receipt_id = ${sale.receiptId}`;
    const [payment] = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${sale.receiptId}`;
    const refund = (qty: number, amount: string) =>
      asOrg(s.f.orgId, (tx) => recordRefund(tx, s.f.manager, { storeId: s.f.storeId, pairingId: s.f.pairingId, requestId: uuid(), receiptId: sale.receiptId, lines: [{ receiptLineId: line!.id, qty }], payments: [{ paymentId: payment!.id, amount }], reason: 'Customer returned it' }));
    expect((await refund(1, '225.00')).total).toBe('225.00');
    expect((await refund(3, '675.00')).total).toBe('675.00');
    expect(await voucher(code)).toMatchObject({ status: 'used', used_session_id: sale.sessionId });

    // The full refund is in the next Z: the entries balance and take nothing out of 4920, which keeps the sale's 100.00.
    await close(s.f, manila(D2, '22:30'), await pinOf(s.f, s.f.managerId));
    for (const d of await salesDaysOf(s.f)) if (d.id !== day!.id) await asOrg(s.f.orgId, (tx) => verifySalesDay(tx, s.f.manager, d.id));
    const books = await sql<{ entry_id: string; code: string; debit: string; credit: string }[]>`
      select jl.entry_id, a.code, jl.debit::text, jl.credit::text from journal_lines jl join journal_entries je on je.id = jl.entry_id join accounts a on a.id = jl.account_id
       where je.org_id = ${s.f.orgId}`;
    const net = (ls: readonly { debit: string; credit: string }[]) => ls.reduce((a, l) => a + BigInt(l.debit.replace('.', '')) - BigInt(l.credit.replace('.', '')), 0n);
    for (const id of new Set(books.map((l) => l.entry_id))) expect(net(books.filter((l) => l.entry_id === id))).toBe(0n);
    expect(books.filter((l) => l.code === '4920').map((l) => [l.debit, l.credit])).toEqual([['100.00', '0.00']]);
    expect(net(books.filter((l) => l.code === '4950'))).toBe(90000n);
  });

  it('the diner sees the same figure as the till, with the voucher on its own line and never the code', async () => {
    const s = await stocked();
    await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${s.f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'test')`;
    await sql`update pos_stores set diner_app_enabled = true where org_id = ${s.f.orgId} and store_id = ${s.f.storeId}`;
    const { code } = await percent(s, '10', { maxOff: '33' });
    const { sessionId } = await table(s);
    const issued = await asOrg(s.f.orgId, (tx) => issueDinerJoinCode(tx, s.f.counter, { storeId: s.f.storeId, sessionId, pairingId: null }, { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' }));
    const seat = await withDinerPrincipal(s.f.orgId, (tx) => joinTableByCode(tx, { orgId: s.f.orgId, deviceHash: 'phone-a', ipHash: 'ip' }, issued.code));
    const phone = () => withDinerPrincipal(s.f.orgId, (tx) => loadDinerBill(tx, { orgId: s.f.orgId, sessionId, participantId: seat.participantId, version: seat.version }));
    expect((await phone()).voucher).toBeNull();
    await use(s, sessionId, code);
    const got = await phone();
    const till = await bill(s, sessionId);
    expect(got.voucher).toEqual({ label: 'Voucher: 10% off', amount: '33.00' });
    expect([got.total, got.amountDue]).toEqual([till.pricing.total, till.pricing.amountDue]);
    expect(JSON.stringify(got).includes(code)).toBe(false);
  });
});

describe('T-801 terms and templates', () => {
  it('fill-ins are filled when shown and a minimum line is left out without a minimum', () => {
    const terms = 'Until {last day}.\nMinimum bill: {minimum}.\nNo cash.';
    const at = new Date('2030-05-04T12:00:00+08:00');
    expect(fillTerms(terms, { expiresAt: at, minBill: null })).toMatch(/^Until [^\n]*2030\.\nNo cash\.$/);
    expect(fillTerms(terms, { expiresAt: at, minBill: '500' })).toContain('Minimum bill: ₱500.00.');
  });

  it('add, save over the same name, rename, retire; a template edit after issue leaves the batch alone; terms of a batch can be changed and are audited', async () => {
    const s = await stocked();
    const run = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(s.f.orgId, fn);
    const first = await run((tx) => saveVoucherTermsTemplate(tx, s.owner, { name: 'Promo', body: 'One per bill.' }));
    expect(first.updated).toBe(false);
    const { batchId } = await fixed(s, '50', { terms: 'One per bill.' });
    expect(await run((tx) => saveVoucherTermsTemplate(tx, s.owner, { name: ' promo ', body: 'Changed.' }))).toEqual({ id: first.id, updated: true });
    const [kept] = await sql<{ terms: string }[]>`select terms from voucher_batches where id = ${batchId}`;
    expect(kept!.terms).toBe('One per bill.');
    const second = await run((tx) => saveVoucherTermsTemplate(tx, s.owner, { name: 'Other', body: 'x' }));
    expect(await sentenceOf(run((tx) => saveVoucherTermsTemplate(tx, s.owner, { id: second.id, name: 'PROMO', body: 'x' })))).toMatch(/already a template/);
    expect(await sentenceOf(run((tx) => saveVoucherTermsTemplate(tx, s.owner, { name: 'Bad', body: '{price}' })))).toMatch(/\{price\}/);
    await run((tx) => retireVoucherTermsTemplate(tx, s.owner, { id: first.id }));
    expect((await run((tx) => listVoucherTermsTemplates(tx, s.owner))).map((t) => t.name)).toEqual(['Other']);
    await run((tx) => saveVoucherTermsTemplate(tx, s.owner, { name: 'Promo', body: 'Again.' }));

    await run((tx) => updateVoucherBatchTerms(tx, s.owner, { batchId, terms: 'New words. Until {last day}.' }));
    expect(await sentenceOf(run((tx) => updateVoucherBatchTerms(tx, s.owner, { batchId, terms: '{what}' })))).toMatch(/\{what\}/);
    const [a] = await audits(s.f, 'voucher.terms_changed');
    expect(a!.after).toEqual({ terms: 'New words. Until {last day}.' });
  });

  it('CAPABILITY and RLS: without manage_vouchers every new call is refused; another organisation sees no template', async () => {
    const s = await stocked();
    const other = await stocked();
    const { batchId } = await fixed(s, '50');
    const { id } = await asOrg(s.f.orgId, (tx) => saveVoucherTermsTemplate(tx, s.owner, { name: 'Mine', body: 'x' }));
    for (const who of [s.f.admin, s.f.manager, s.f.counter]) {
      for (const call of [
        () => asOrg(s.f.orgId, (tx) => listVoucherTermsTemplates(tx, who)),
        () => asOrg(s.f.orgId, (tx) => saveVoucherTermsTemplate(tx, who, { name: 'x', body: 'x' })),
        () => asOrg(s.f.orgId, (tx) => retireVoucherTermsTemplate(tx, who, { id })),
        () => asOrg(s.f.orgId, (tx) => updateVoucherBatchTerms(tx, who, { batchId, terms: 'x' })),
      ]) {
        await expect(call()).rejects.toBeInstanceOf(AuthorizationError);
      }
    }
    expect(await asOrg(other.f.orgId, (tx) => listVoucherTermsTemplates(tx, other.owner))).toEqual([]);
    expect(await sentenceOf(asOrg(other.f.orgId, (tx) => retireVoucherTermsTemplate(tx, other.owner, { id })))).toMatch(/does not exist/);
  });
});
