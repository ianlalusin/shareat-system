import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-729 - one-time promo and complaint vouchers, on real PostgreSQL. docs/tasks/729-promo-and-complaint-vouchers.md "Tests".
 * Sales go through the REAL domain (t531 fixture, `sell` with the `afterLines` hook); raw SQL is the oracle for what was written.
 * Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import {
  cancelLine, cancelVoucher, cancelVoucherBatch, issueVoucherBatch, listVoucherBatches, loadVoucherBatch, markSoldOut, openStand, recordRefund, redeemVoucher,
  voidUnpaidSession, voucherIssueOptions, voucherMonthSummary, VOUCHER_CODE_SHAPE, VOUCHER_SENTENCES,
} from '../../src';
import { actorOf, asOrg, closeAll, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';
import { clearTable } from './_fixtures/t787-clear-table';

afterAll(closeAll);

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
const DAYS = 24 * 3600e3;
const inDays = (n: number) => new Date(Date.now() + n * DAYS);

/** A live world with a default room, 10 kg of the stock item (one FIFO layer at 100 per kg) and "lower stock at each sale" On. Pork = 0.2 kg per sale, so a free pork costs 20.00. */
async function stocked(o: { flag?: boolean } = {}) {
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
  if (o.flag !== false) {
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
  }
  const [o1] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Olive Owner') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${o1!.id}, ${f.orgId}, 'super_admin')`;
  return { f, owner: actorOf(f.orgId, o1!.id) };
}
type S = Awaited<ReturnType<typeof stocked>>;

const free = (menuItemId: string, qty = 1) => ({ gives: 'items' as const, items: [{ menuItemId, qty }] });
const issue = (s: S, o: Partial<Parameters<typeof issueVoucherBatch>[2]> = {}) =>
  asOrg(s.f.orgId, (tx) =>
    issueVoucherBatch(tx, s.owner, { reason: 'promo', name: 'Opening promo', ...free(s.f.menu.pork.itemId), storeIds: null, expiresAt: inDays(30), count: 3, ...o }),
  );
const codesOf = async (batchId: string) => (await sql<{ code: string }[]>`select code from vouchers where batch_id = ${batchId} order by created_at, code`).map((r) => r.code);
const voucherRow = async (code: string) =>
  (await sql<Record<string, unknown>[]>`select status, used_store_id, used_session_id, used_line_id, used_by, used_at, cancelled_at from vouchers where code = ${code}`)[0]!;

async function openTable(s: S, who = s.f.counter): Promise<string> {
  const stand = await s.f.stand();
  const sessionId = uuid();
  await asOrg(s.f.orgId, (tx) =>
    openStand(tx, who, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: new Date().toISOString() }),
  );
  return sessionId;
}
const redeem = (s: S, sessionId: string, code: string, who = s.f.counter) =>
  asOrg(s.f.orgId, (tx) => redeemVoucher(tx, who, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, code }));
async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
async function refused(p: Promise<unknown>): Promise<void> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected the capability to refuse').toBeInstanceOf(AuthorizationError);
}
const auditRows = (f: World, action: string) =>
  sql<{ entity_id: string; before: unknown; after: unknown }[]>`select entity_id, before, after from audit_log where org_id = ${f.orgId} and action = ${action} order by recorded_at, id`;

describe('T-729 issue', () => {
  it('issues N unique 8-character codes from the unambiguous alphabet, one audit row with the count and NO code text [kills: a short or ambiguous alphabet, duplicate codes, a code in the audit]', async () => {
    const s = await stocked();
    const { batchId, issued } = await issue(s, { count: 50 });
    expect(issued).toBe(50);
    const codes = await codesOf(batchId);
    expect(codes).toHaveLength(50);
    expect(new Set(codes).size).toBe(50);
    for (const c of codes) expect(c).toMatch(VOUCHER_CODE_SHAPE);
    const [a] = await auditRows(s.f, 'voucher.issued');
    expect(a!.entity_id).toBe(batchId);
    expect(a!.after).toMatchObject({ reason: 'promo', name: 'Opening promo', count: 50 });
    const everything = JSON.stringify(await sql`select before, after from audit_log where org_id = ${s.f.orgId}`);
    for (const c of codes) expect(everything.includes(c), 'a code leaked into the activity log').toBe(false);
  });

  it('a package or a refill cannot be the free item; a past expiry, an empty name, 0 or 501 codes and an unknown store are refused in words [kills: no a-la-carte check, no count bound]', async () => {
    const s = await stocked();
    expect(await sentenceOf(issue(s, free(s.f.menu.unli.itemId)))).toMatch(/package/);
    expect(await sentenceOf(issue(s, free(s.f.menu.refillRice.itemId)))).toMatch(/refill/);
    expect(await sentenceOf(issue(s, { expiresAt: inDays(-1) }))).toMatch(/future/);
    expect(await sentenceOf(issue(s, { name: '   ' }))).toMatch(/name/);
    expect(await sentenceOf(issue(s, { count: 0 }))).toMatch(/1 to 500/);
    expect(await sentenceOf(issue(s, { count: 501 }))).toMatch(/1 to 500/);
    expect(await sentenceOf(issue(s, { storeIds: [uuid()] }))).toMatch(/does not exist/);
    expect(await sentenceOf(issue(s, { storeIds: [] }))).toMatch(/at least one store/);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from voucher_batches where org_id = ${s.f.orgId}`;
    expect(n!.n).toBe(0);
  });

  it('the database itself refuses a package batch (the trigger) and a malformed code [kills: relying on the domain check alone]', async () => {
    const s = await stocked();
    await expect(
      sql`with b as (insert into voucher_batches (org_id, reason, name, expires_at, issued_by) values (${s.f.orgId}, 'promo', 'x', now() + interval '1 day', ${s.owner.personId}) returning id)
        insert into voucher_batch_items (org_id, batch_id, line_no, menu_item_id, qty) select ${s.f.orgId}, b.id, 1, ${s.f.menu.unli.itemId}, 1 from b`,
    ).rejects.toThrow(/a-la-carte/);
    const { batchId } = await issue(s, { count: 1 });
    await expect(sql`insert into vouchers (org_id, batch_id, code) values (${s.f.orgId}, ${batchId}, 'abc0O1Il')`).rejects.toThrow(/vouchers_code_check/);
  });

  it('CAPABILITY: an admin, a manager and a cashier are refused issue, cancel, cancel-batch and every report; only the owner passes [kills: a missing authorize on any function]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1 });
    const [first] = await sql<{ id: string }[]>`select id from vouchers where batch_id = ${batchId}`;
    const voucherId = first!.id;
    for (const who of [s.f.admin, s.f.manager, s.f.counter]) {
      await refused(asOrg(s.f.orgId, (tx) => issueVoucherBatch(tx, who, { reason: 'promo', name: 'x', ...free(s.f.menu.pork.itemId), storeIds: null, expiresAt: inDays(5), count: 1 })));
      await refused(asOrg(s.f.orgId, (tx) => cancelVoucher(tx, who, { voucherId })));
      await refused(asOrg(s.f.orgId, (tx) => cancelVoucherBatch(tx, who, { batchId })));
      await refused(asOrg(s.f.orgId, (tx) => listVoucherBatches(tx, who)));
      await refused(asOrg(s.f.orgId, (tx) => loadVoucherBatch(tx, who, batchId)));
      await refused(asOrg(s.f.orgId, (tx) => voucherMonthSummary(tx, who, '2026-12')));
      await refused(asOrg(s.f.orgId, (tx) => voucherIssueOptions(tx, who)));
    }
    expect((await asOrg(s.f.orgId, (tx) => listVoucherBatches(tx, s.owner))).rows).toHaveLength(1);
  });
});

describe('T-729 redeem', () => {
  it('a cashier redeems a code: a zero-priced line "<item> - Voucher <last 4>" is on the bill, the voucher is used with who, where and when, and the audit has the id, not the code [kills: a priced line, unused fields, a code in the audit]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1 });
    const [code] = await codesOf(batchId);
    const sessionId = await openTable(s);
    const got = await redeem(s, sessionId, ` ${code!.toLowerCase().slice(0, 4)}-${code!.slice(4)} `); // typed lower-case with a dash and spaces
    expect(got.lineName).toContain(`Voucher ${code!.slice(-4)}`);
    const [line] = await sql<{ unit_price: string; qty: number; kind: string; voucher_id: string | null; name: string }[]>`select unit_price::text, qty, kind, voucher_id, name from table_session_lines where id = ${got.lineId}`;
    expect(line).toMatchObject({ unit_price: '0.00', qty: 1, kind: 'item', voucher_id: got.voucherId });
    const v = await voucherRow(code!);
    expect(v).toMatchObject({ status: 'used', used_store_id: s.f.storeId, used_session_id: sessionId, used_line_id: got.lineId, used_by: s.f.counterId });
    expect(v.used_at).toBeInstanceOf(Date);
    const [a] = await auditRows(s.f, 'voucher.redeemed');
    expect(a!.entity_id).toBe(got.voucherId);
    expect(JSON.stringify(await sql`select before, after from audit_log where org_id = ${s.f.orgId}`).includes(code!)).toBe(false);
  });

  it('each refusal is plain words: unknown, used (when and where), cancelled, expired (the date), another store, sold out [kills: a missing judgement, a raw code in a message]', async () => {
    const s = await stocked();
    const sessionId = await openTable(s);
    expect(await sentenceOf(redeem(s, sessionId, 'ZZZZZZZZ'))).toBe(VOUCHER_SENTENCES.UNKNOWN);
    expect(await sentenceOf(redeem(s, sessionId, 'abc'))).toBe(VOUCHER_SENTENCES.UNKNOWN);
    expect(await sentenceOf(redeem(s, sessionId, '  '))).toBe(VOUCHER_SENTENCES.NO_CODE);

    const { batchId } = await issue(s, { count: 5 });
    const [c1, c2, c3, c4, c5] = await codesOf(batchId);
    // used: says when and at which store
    await redeem(s, sessionId, c1!);
    const second = await openTable(s);
    const used = await sentenceOf(redeem(s, second, c1!));
    expect(used).toMatch(/already used on .+ at /);
    expect(used.includes(c1!)).toBe(false);
    // cancelled
    const [v2] = await sql<{ id: string }[]>`select id from vouchers where code = ${c2!}`;
    await asOrg(s.f.orgId, (tx) => cancelVoucher(tx, s.owner, { voucherId: v2!.id }));
    expect(await sentenceOf(redeem(s, second, c2!))).toBe(VOUCHER_SENTENCES.CANCELLED);
    // expired: derived from the batch's own expiry, never stored; the sentence carries the date
    await sql`update voucher_batches set created_at = now() - interval '5 days', expires_at = now() - interval '1 day' where id = ${batchId}`;
    expect(await sentenceOf(redeem(s, second, c3!))).toMatch(/^This voucher expired on [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/);
    expect(await voucherRow(c3!)).toMatchObject({ status: 'active' }); // never stored as "expired"
    await sql`update voucher_batches set created_at = now() - interval '5 days', expires_at = now() + interval '5 days' where id = ${batchId}`;
    // another store
    await sql`update voucher_batches set store_ids = ${[s.f.store2Id]}::uuid[] where id = ${batchId}`;
    expect(await sentenceOf(redeem(s, second, c4!))).toBe(VOUCHER_SENTENCES.NOT_AT_STORE);
    await sql`update voucher_batches set store_ids = ${[s.f.storeId]}::uuid[] where id = ${batchId}`;
    await redeem(s, second, c4!); // the named store works
    expect(await voucherRow(c4!)).toMatchObject({ status: 'used' });
    // sold out today: the item is marked sold out, the voucher is kept for another day
    await asOrg(s.f.orgId, (tx) => markSoldOut(tx, s.f.counter, { storeId: s.f.storeId, menuItemId: s.f.menu.pork.itemId }));
    const third = await openTable(s);
    expect(await sentenceOf(redeem(s, third, c5!))).toMatch(/is sold out today/);
    expect(await voucherRow(c5!)).toMatchObject({ status: 'active' });
  });

  it('DOUBLE REDEEM RACE: the same code on two tables at once - exactly one wins, the other is refused as already used, one line exists [kills: a read-then-write without the row lock or the status guard]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1 });
    const [code] = await codesOf(batchId);
    const [t1, t2] = [await openTable(s), await openTable(s)];
    const results = await Promise.allSettled([redeem(s, t1, code!), redeem(s, t2, code!)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as RefusalError).userMessage).toMatch(/already used/);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from table_session_lines where voucher_id is not null and org_id = ${s.f.orgId}`;
    expect(n!.n).toBe(1);
  });

  it('only a person who may record a sale can redeem (the code is the authority, no other capability) and a closed bill takes no voucher [kills: requiring manage_vouchers at the till; redeeming on a paid table]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 2 });
    const [c1, c2] = await codesOf(batchId);
    const sessionId = await openTable(s);
    const [stranger] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${s.f.orgId}, 'No Rights') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${stranger!.id}, ${s.f.orgId}, 'staff')`;
    await refused(redeem(s, sessionId, c1!, actorOf(s.f.orgId, stranger!.id)));
    await redeem(s, sessionId, c1!); // the cashier, with record_sale only, passes
    await clearTable(sql, sessionId);
    await asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, reason: 'test', voidedAtDevice: new Date().toISOString(), offline: false }));
    expect(await sentenceOf(redeem(s, sessionId, c2!))).toMatch(/voided/i);
  });
});

describe('T-729 giving the voucher back (ruling 5)', () => {
  it('removing the voucher line from an UNPAID bill frees the voucher: active again, used fields cleared, and it redeems on another table [kills: no free; used fields left set]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1 });
    const [code] = await codesOf(batchId);
    const sessionId = await openTable(s);
    const got = await redeem(s, sessionId, code!);
    await asOrg(s.f.orgId, (tx) => cancelLine(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, lineId: got.lineId!, reason: 'Guest changed their mind' }));
    expect(await voucherRow(code!)).toMatchObject({ status: 'active', used_store_id: null, used_session_id: null, used_line_id: null, used_by: null, used_at: null });
    expect((await auditRows(s.f, 'voucher.freed'))[0]!.entity_id).toBe(got.voucherId);
    const other = await openTable(s);
    const again = await redeem(s, other, code!);
    expect(again.lineId).not.toBe(got.lineId);
    expect(await voucherRow(code!)).toMatchObject({ status: 'used', used_session_id: other, used_line_id: again.lineId });
  });

  it('voiding the UNPAID table frees every voucher redeemed on it [kills: the void forgetting vouchers]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 2 });
    const codes = await codesOf(batchId);
    const sessionId = await openTable(s);
    for (const c of codes) await redeem(s, sessionId, c);
    await clearTable(sql, sessionId);
    await asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId, reason: 'Walked out', voidedAtDevice: new Date().toISOString(), offline: false }));
    for (const c of codes) expect(await voucherRow(c)).toMatchObject({ status: 'active', used_session_id: null });
    expect(await auditRows(s.f, 'voucher.freed')).toHaveLength(2);
  });

  it('a PAID bill keeps the voucher used, and it stays used after the bill is refunded (the food was served) [kills: freeing on payment or refund]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1 });
    const [code] = await codesOf(batchId);
    const sale = await sell(s.f, {
      at: new Date(), items: [{ item: s.f.menu.cola, qty: 1 }], pay: [{ tenderId: s.f.cash, amount: '500.00' }],
      afterLines: async (sessionId) => {
        await redeem(s, sessionId, code!);
      },
    });
    expect(await voucherRow(code!)).toMatchObject({ status: 'used', used_session_id: sale.sessionId });
    const lines = await sql<{ id: string; name: string; qty: number }[]>`select id, name, qty from pos_sales_receipt_lines where receipt_id = ${sale.receiptId} order by line_no`;
    const colaLine = lines.find((l) => !l.name.includes('Voucher'))!;
    const pays = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${sale.receiptId}`;
    await asOrg(s.f.orgId, (tx) =>
      recordRefund(tx, s.f.manager, {
        storeId: s.f.storeId, pairingId: s.f.pairingId, requestId: uuid(), receiptId: sale.receiptId,
        lines: [{ receiptLineId: colaLine.id, qty: 1 }], payments: [{ paymentId: pays[0]!.id, amount: '80.00' }], reason: 'Customer returned it',
      }),
    );
    expect(await voucherRow(code!)).toMatchObject({ status: 'used' });
    // a paid table cannot be voided, so nothing can free it by that road either
    await expect(asOrg(s.f.orgId, (tx) => voidUnpaidSession(tx, s.f.counter, { storeId: s.f.storeId, pairingId: s.f.pairingId, sessionId: sale.sessionId, reason: 'x', voidedAtDevice: new Date().toISOString(), offline: false }))).rejects.toBeInstanceOf(RefusalError);
    expect(await voucherRow(code!)).toMatchObject({ status: 'used' });
  });
});

describe('T-729 cancel', () => {
  it('cancels one unused code, or every unused code of a batch (used ones stay used); a used or cancelled code cannot be cancelled again [kills: cancelling a used code]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 4 });
    const codes = await codesOf(batchId);
    const sessionId = await openTable(s);
    await redeem(s, sessionId, codes[0]!);
    const [v0] = await sql<{ id: string }[]>`select id from vouchers where code = ${codes[0]!}`;
    expect(await sentenceOf(asOrg(s.f.orgId, (tx) => cancelVoucher(tx, s.owner, { voucherId: v0!.id })))).toMatch(/already used/);
    const [v1] = await sql<{ id: string }[]>`select id from vouchers where code = ${codes[1]!}`;
    await asOrg(s.f.orgId, (tx) => cancelVoucher(tx, s.owner, { voucherId: v1!.id }));
    expect(await sentenceOf(asOrg(s.f.orgId, (tx) => cancelVoucher(tx, s.owner, { voucherId: v1!.id })))).toMatch(/already cancelled/);
    const { cancelled } = await asOrg(s.f.orgId, (tx) => cancelVoucherBatch(tx, s.owner, { batchId }));
    expect(cancelled).toBe(2);
    expect((await voucherRow(codes[0]!)).status).toBe('used');
    expect((await voucherRow(codes[3]!)).status).toBe('cancelled');
  });
});

describe('T-729 accounting (S2)', () => {
  it('a PAID voucher line posts Dr 6650 / Cr 1310 at the FIFO cost (0.2 kg x 100 = 20.00) and nothing to revenue, 4900, 4950 or COGS; the paid cola keeps its own COGS entry [kills: routing to COGS or 4950; a revenue line]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1 });
    const [code] = await codesOf(batchId);
    const sale = await sell(s.f, {
      at: new Date(), items: [{ item: s.f.menu.cola, qty: 1 }], pay: [{ tenderId: s.f.cash, amount: '500.00' }],
      afterLines: async (sessionId) => {
        await redeem(s, sessionId, code!);
      },
    });
    expect(sale.total).toBe('80.00'); // the free line adds nothing to the bill
    const entries = await sql<{ id: string; source_id: string; memo: string }[]>`select id, source_id, memo from journal_entries where org_id = ${s.f.orgId} and source_type = 'pos_voucher_usage'`;
    expect(entries).toHaveLength(1);
    const [voucher] = await sql<{ id: string }[]>`select id from vouchers where code = ${code!}`;
    expect(entries[0]!.source_id.startsWith(`${voucher!.id}:`)).toBe(true);
    const legs = await sql<{ code: string; debit: string; credit: string }[]>`
      select a.code, jl.debit::text, jl.credit::text from journal_lines jl join accounts a on a.id = jl.account_id where jl.entry_id = ${entries[0]!.id} order by jl.debit desc`;
    expect(legs).toEqual([{ code: '6650', debit: '20.00', credit: '0.00' }, { code: '1310', debit: '0.00', credit: '20.00' }]);
    // The fixture's paid cola takes the same 0.2 kg, so it has its OWN ordinary COGS entry (Dr 5100 20.00); the voucher line has none. Two lines, two movements, two entries.
    const mvs = await sql<{ quantity: string }[]>`select quantity::text from stock_movements where org_id = ${s.f.orgId} and source_type = 'pos_sale_line' order by quantity`;
    expect(mvs.map((m) => m.quantity)).toEqual(['-0.200', '-0.200']);
    const cogs = await sql<{ code: string; debit: string }[]>`
      select a.code, jl.debit::text from journal_entries je join journal_lines jl on jl.entry_id = je.id join accounts a on a.id = jl.account_id
       where je.org_id = ${s.f.orgId} and je.source_type = 'pos_sale_usage' and jl.debit > 0`;
    expect(cogs).toEqual([{ code: '5100', debit: '20.00' }]); // the paid cola only; had the voucher line gone to COGS this would be two rows or 40.00
    const forbidden = await sql<{ n: number }[]>`
      select count(*)::int n from journal_lines jl join accounts a on a.id = jl.account_id join journal_entries je on je.id = jl.entry_id
       where je.org_id = ${s.f.orgId} and je.source_type = 'pos_voucher_usage' and (a.code like '4%' or a.code like '5%')`;
    expect(forbidden[0]!.n).toBe(0);
    // the books tie to the stock: layer relieved by exactly 0.2
    const [layer] = await sql<{ r: string }[]>`select remaining_quantity::text r from stock_layers where org_id = ${s.f.orgId} and item_id = ${s.f.stockItemId}`;
    expect(layer!.r).toBe('9.600');
  });

  it('the Vouchers page reads the batch: 1 used and 20.00 food cost, the month summary splits promo from complaint by store [kills: a wrong cost join, a month window off by one]', async () => {
    const s = await stocked();
    const promo = await issue(s, { count: 2, name: 'Promo A' });
    const complaint = await issue(s, { count: 1, reason: 'complaint', name: 'Table 4 was cold' });
    const [pc] = await codesOf(promo.batchId);
    const [cc] = await codesOf(complaint.batchId);
    await sell(s.f, { at: new Date(), items: [{ item: s.f.menu.cola, qty: 1 }], pay: [{ tenderId: s.f.cash, amount: '500.00' }], afterLines: async (sid) => { await redeem(s, sid, pc!); } });
    await asOrg(s.f.orgId, (tx) => markSoldOut(tx, s.f.counter, { storeId: s.f.storeId, menuItemId: s.f.menu.pork.itemId }).then(() => undefined));
    const batches = await asOrg(s.f.orgId, (tx) => listVoucherBatches(tx, s.owner)).then((p) => p.rows);
    const a = batches.find((b) => b.id === promo.batchId)!;
    expect(a).toMatchObject({ issued: 2, used: 1, active: 1, expired: 0, cancelled: 0, foodCost: '20.00', takenOff: '0', items: [{ name: expect.any(String), qty: 1 }] });
    expect(batches.find((b) => b.id === complaint.batchId)).toMatchObject({ issued: 1, used: 0, foodCost: '0' });
    const detail = await asOrg(s.f.orgId, (tx) => loadVoucherBatch(tx, s.owner, promo.batchId));
    expect(detail.codes.map((c) => c.status).sort()).toEqual(['active', 'used']);
    expect(detail.codes.find((c) => c.status === 'used')!.usedStoreName).toBe(s.f.storeName);
    const [sold] = await sql<{ m: string }[]>`select to_char(entry_date, 'YYYY-MM') m from journal_entries where org_id = ${s.f.orgId} and source_type = 'pos_voucher_usage'`;
    const month = await asOrg(s.f.orgId, (tx) => voucherMonthSummary(tx, s.owner, sold!.m));
    expect(month).toEqual([{ reason: 'promo', storeId: s.f.storeId, storeName: s.f.storeName, used: 1, foodCost: '20.00', takenOff: '0' }]);
    void cc;
  });

  it('DEF-1120: a voucher used after midnight on the last business day of a month counts in that month, beside its food cost [kills: the use counted by the clock, the cost by the business day]', async () => {
    const s = await stocked();
    const { batchId } = await issue(s, { count: 1, name: 'Promo late night' });
    const [code] = await codesOf(batchId);
    await sell(s.f, { at: new Date(), items: [{ item: s.f.menu.cola, qty: 1 }], pay: [{ tenderId: s.f.cash, amount: '500.00' }], afterLines: async (sid) => { await redeem(s, sid, code!); } });
    const [sold] = await sql<{ m: string }[]>`select to_char(entry_date, 'YYYY-MM') m from journal_entries where org_id = ${s.f.orgId} and source_type = 'pos_voucher_usage'`;
    // The clock at the moment of use reads a later month than the business day.
    const [later] = await sql<{ m: string }[]>`update vouchers set used_at = used_at + interval '40 days' where batch_id = ${batchId} returning to_char(used_at at time zone 'Asia/Manila', 'YYYY-MM') m`;
    expect(later!.m).not.toBe(sold!.m);
    const row = { reason: 'promo', storeId: s.f.storeId, storeName: s.f.storeName, used: 1, foodCost: '20.00', takenOff: '0' };
    expect(await asOrg(s.f.orgId, (tx) => voucherMonthSummary(tx, s.owner, sold!.m))).toEqual([row]);
    expect(await asOrg(s.f.orgId, (tx) => voucherMonthSummary(tx, s.owner, later!.m))).toEqual([]);
  });

  it('with "lower stock at each sale" OFF the voucher line posts no cost at all and the sale stands (the recorded shortcut) [kills: a cost invented without stock movements]', async () => {
    const s = await stocked({ flag: false });
    const { batchId } = await issue(s, { count: 1 });
    const [code] = await codesOf(batchId);
    const sale = await sell(s.f, { at: new Date(), items: [{ item: s.f.menu.cola, qty: 1 }], pay: [{ tenderId: s.f.cash, amount: '500.00' }], afterLines: async (sid) => { await redeem(s, sid, code!); } });
    expect(sale.total).toBe('80.00');
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from journal_entries where org_id = ${s.f.orgId} and source_type = 'pos_voucher_usage'`;
    expect(n!.n).toBe(0);
    expect((await voucherRow(code!)).status).toBe('used');
  });
});
