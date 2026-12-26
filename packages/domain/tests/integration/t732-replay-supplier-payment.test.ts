/**
 * T-732 R1b S3 (BUILDER) - the supplier_payment replay kind against real Postgres (TEST_DATABASE_URL). docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 3").
 * The v1 reader and the photo reader are injected: nothing here touches Firestore or Storage.
 *
 * Every leg names the mutant it kills:
 *  A postings ........ mutant: the journal differs from ap_payment.simple / from_float / overpayment; a cross-store payment draws the wrong store's account; the id is not the deterministic one
 *  B idempotency ..... mutant: a re-run pays twice; changed figures re-land or silently pass; the match is not green
 *  C refusals ........ mutant: an early payment is red not amber; a draft expense is paid; unallocated mismatch lands; a voided v1 payment lands or shows red; an unknown field is dropped
 *  D wipe ............ mutant: a wipe voids a person's payment / a payment a person touched / one settling a person's expense; the replay's own payment is left behind; the order is not payment first
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { auditLogRepo, closeDb, withOrgPrincipal } from '@shareat/db';
import {
  createCashRequest,
  decideCashRequest,
  releaseCashRequest,
} from '../../src/cash-requests';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { livePorts, loadGaps, loadMatch, replayPaymentId, replayRun, setVerifyOldBills, wipeReplay, type V1Doc, type V1PhotoReader } from '../../src/replay';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

const JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'));
const photoReader: V1PhotoReader = { read: async () => ({ ok: true, bytes: JPEG }) };

async function fund(orgId: string, storeId: string, code: string, amount: string, moneyAccountId: string | null) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} limit 1`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${orgId}, '2026-12-01', ${period!.id}, 'opening_balance', ${uid('open')}, 'draft') returning id`;
    const [target] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
    const [equity] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '3900'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id) values (${e!.id}, 1, ${target!.id}, ${storeId}, ${amount}, '0', ${moneyAccountId ? 'money_account' : null}, ${moneyAccountId})`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${equity!.id}, ${storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

async function world() {
  const code = uid('t732p');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-12-01', '2026-12-31', 'open')`;
  const mkStore = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, ${name}, '2020-01-01') returning id`)[0]!.id;
  const storeId = await mkStore('Lipa');
  const otherStoreId = await mkStore('Tanauan');
  const person = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of [storeId, otherStoreId]) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${s}, 'manual')`;
    return p!.id;
  };
  const adminId = await person('Alice Admin', 'admin');
  const managerId = await person('Mia Manager', 'manager');
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`update pos_v1_store_links set v1_erp_store_id = null where v1_erp_store_id = 'V1LIPA'`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by) values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', 'V1LIPA', ${adminId})`;
  const acct = async (sid: string, custodian: string, gl: string) => (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${sid} and instrument = 'cash' and custodian = ${custodian} and gl_account_code = ${gl} and is_foundation`)[0]!.id;
  const tillId = await acct(storeId, 'cashier', '1110');
  const safeId = await acct(storeId, 'office', '1130');
  const staffFloatId = await acct(storeId, 'staff', '1120');
  const otherSafeId = await acct(otherStoreId, 'office', '1130');
  await fund(orgId, storeId, '1110', '500000.00', null);
  await fund(orgId, storeId, '1130', '500000.00', null);
  await fund(orgId, otherStoreId, '1130', '500000.00', null);
  const link = (entity: string, v1Id: string, v2Id: string) => sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, ${entity}, '', ${v1Id}, ${v2Id}, ${adminId})`;
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, status, credit_terms_days, created_by) values (${orgId}, 'Meat Co', 'active', 30, ${adminId}) returning id`;
  await link('supplier', 'SUP-A', sup!.id);
  await link('money_account', 'SAFE-B', otherSafeId);
  return { orgId, storeId, otherStoreId, adminId, managerId, supA: sup!.id, tillId, safeId, staffFloatId, otherSafeId };
}
type World = Awaited<ReturnType<typeof world>>;

const receipt = (id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/receipts/${id}`,
  data: { supplierId: 'SUP-A', receiptNo: `INV-${id}`, receiptDate: '2026-12-05', totalAmount: 20000, status: 'verified', receiptPhotoUrl: 'gs://v1/r.jpg', ...over },
});
/** A credit (supplier-owed) expense on invoice R1. */
const expense = (id: string, amount: number, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/expenses/${id}`,
  data: { dayKey: '2026-12-05', totalAmount: amount, receiptId: 'R1', supplierId: 'SUP-A', expenseEntryGroup: 'COGS', category: 'Meat', particulars: 'Pork belly', payments: [{ method: 'credit', amount }], status: 'posted', ...over },
});
const payment = (id: string, amount: number, allocations: { apId: string; amountApplied: number }[], over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/suppliers/SUP-A/payments/${id}`,
  data: { dayKey: '2026-12-06', amount, allocations, paymentSource: 'cashier', paymentMethodCode: 'cash', allocatedAmount: allocations.reduce((a, x) => a + x.amountApplied, 0), ...over },
});
const indexRows = (docs: V1Doc[], path: string): V1Doc[] =>
  docs.filter((d) => d.path.includes('/payments/')).map((d) => ({ path: `${path}/${d.path.split('/').pop()}`, data: { supplierId: d.path.split('/')[3], dayKey: d.data['dayKey'] } }));
const lister = (docs: V1Doc[]) => ({
  list: async () => [],
  sampleFieldType: async () => 'string' as const,
  listByField: async (path: string, field: string, from: string, to: string) => (path.endsWith('/paymentsIndex') ? indexRows(docs, path) : docs).filter((d) => d.path.startsWith(`${path}/`) && String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const all = ['supplier_invoice', 'expense', 'supplier_payment'];
const input = (w: World, kinds: string[] = all) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-12-01', to: '2026-12-31' });
const ports = (docs: V1Doc[]) => livePorts({ lister: lister(docs), lastDay: async () => null, ctx: { photos: photoReader } });
const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const switchOn = (w: World) => withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, admin(w), true));
const linkOf = async (w: World, kind: string, folder: string, id: string) =>
  (await sql<{ state: string; reason: string | null; v2_id: string | null; v1_checks: Record<string, unknown> | null }[]>`select state, reason, v2_id, v1_checks from v1_replay_links where org_id = ${w.orgId} and kind = ${kind} and v1_path like ${`%/${folder}/${id}`}`)[0];
const payLink = (w: World, id: string) => linkOf(w, 'supplier_payment', 'payments', id);
const payRow = async (id: string) => (await sql<{ status: string; amount: string; created_by: string; journal_entry_id: string | null; money_account_id: string; cash_request_id: string | null; business_date: string }[]>`select status, amount::text, created_by, journal_entry_id, money_account_id, cash_request_id, business_date::text from ap_payments where id = ${id}`)[0]!;
const entryOf = (journalEntryId: string) => sql<{ code: string; debit: string; credit: string; party_type: string | null }[]>`select a.code, l.debit::text, l.credit::text, l.party_type from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = ${journalEntryId} order by a.code, l.debit desc`;
const shape = async (id: string) => (await entryOf((await payRow(id)).journal_entry_id!)).map((l) => [l.code, Number(l.debit), Number(l.credit), l.party_type]);
const count = async (table: string, w: World) => Number((await sql.unsafe<{ n: string }[]>(`select count(*)::text as n from ${table} where org_id = '${w.orgId}'`))[0]!.n);
const matchOf = (w: World) => withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', kinds: ['supplier_payment'] }));

/** Lands R1 (verified, ON), the credit expenses and the payments. */
async function landWith(w: World, docs: V1Doc[]) {
  await switchOn(w);
  return replayRun(input(w), ports([receipt('R1'), ...docs]));
}

describe('T-732 S3 A - postings equal the named ap_payment patterns', () => {
  it('simple: a payment that clears exactly what is owed -> Dr 2110 (supplier), Cr 1110; the v2 id is the deterministic one', async () => {
    const w = await world();
    const r = await landWith(w, [expense('E1', 1200), payment('P1', 1200, [{ apId: 'E1', amountApplied: 1200 }])]);
    expect(r.counts).toMatchObject({ landed: 3, refused: 0, errors: 0 });
    const l = await payLink(w, 'P1');
    expect(l!.state).toBe('landed');
    expect(l!.v2_id).toBe(replayPaymentId(w.orgId, 'stores/V1LIPA/suppliers/SUP-A/payments/P1'));
    expect(await shape(l!.v2_id!)).toEqual([['1110', 0, 1200, null], ['2110', 1200, 0, 'supplier']]);
    const p = await payRow(l!.v2_id!);
    expect(p).toMatchObject({ status: 'posted', amount: '1200.00', business_date: '2026-12-06', created_by: expect.not.stringMatching(w.adminId) });
    const m = await matchOf(w);
    expect(m[0]).toMatchObject({ kind: 'supplier_payment', state: 'green', v1Count: 1, v2Count: 1, v1Amount: '1200.00', v2Amount: '1200.00' });
  });

  it('overpayment: paying more than owed books the rest to 1240 Advances to suppliers', async () => {
    const w = await world();
    await landWith(w, [expense('E1', 800), payment('P1', 1240, [{ apId: 'E1', amountApplied: 800 }], { unallocated: 440 })]);
    const l = await payLink(w, 'P1');
    expect(l!.state).toBe('landed');
    expect(await shape(l!.v2_id!)).toEqual([['1110', 0, 1240, null], ['1240', 440, 0, 'supplier'], ['2110', 800, 0, 'supplier']]);
  });

  it('from a float: the staff-cash leg (1120) names the cash request; a request not yet replayed waits (amber)', async () => {
    const w = await world();
    const manager = { orgId: w.orgId, personId: w.managerId };
    await switchOn(w);
    const req = await withOrgPrincipal(w.orgId, async (tx) => {
      const { id } = await createCashRequest(tx, manager, { storeId: w.storeId, requestedFor: w.managerId, purpose: 'Market run', amount: '1000.00', on: '2026-12-02' });
      await decideCashRequest(tx, manager, { requestId: id, decision: 'approve', amount: '1000.00', on: '2026-12-02' });
      await releaseCashRequest(tx, manager, { requestId: id, amount: '1000.00', fromMoneyAccountId: w.safeId, on: '2026-12-02' });
      return id;
    });
    const docs = [receipt('R1'), expense('E1', 600), payment('P1', 600, [{ apId: 'E1', amountApplied: 600 }], { cashRequestId: 'CR-1', paymentSource: 'staff' })];
    const early = await replayRun(input(w), ports(docs));
    expect((await payLink(w, 'P1'))!.reason).toMatch(/^cash request not replayed yet/);
    expect(early.counts).toMatchObject({ refused: 1 });
    expect((await matchOf(w))[0]).toMatchObject({ state: 'amber', waiting: ['cash_request'] });
    const [run] = await sql<{ id: string }[]>`select id from v1_replay_runs where org_id = ${w.orgId} limit 1`;
    await sql`insert into v1_replay_links (org_id, run_id, kind, v1_path, v1_hash, state, v2_table, v2_id, store_id, business_date) values (${w.orgId}, ${run!.id}, 'cash_request', 'stores/V1LIPA/cashRequests/CR-1', 'h', 'landed', 'cash_requests', ${req}, ${w.storeId}, '2026-12-02')`;
    const r = await replayRun(input(w), ports(docs));
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const l = await payLink(w, 'P1');
    expect(await shape(l!.v2_id!)).toEqual([['1120', 0, 600, 'cash_request'], ['2110', 600, 0, 'supplier']]);
    expect((await payRow(l!.v2_id!)).cash_request_id).toBe(req);
  });

  it("cross-store: paid from another store's office safe (linked account) lands through transfer_funds and draws THAT account", async () => {
    const w = await world();
    await landWith(w, [expense('E1', 500), payment('P1', 500, [{ apId: 'E1', amountApplied: 500 }], { paymentSource: '', method: 'cash', accountId: 'SAFE-B' })]);
    const l = await payLink(w, 'P1');
    expect(l!.state).toBe('landed');
    expect((await payRow(l!.v2_id!)).money_account_id).toBe(w.otherSafeId);
    // the cross-store shape (reimbursement.payout-cross-store): the paying store's books carry a due-from leg (1250) against the other store's due-to (2150)
    expect(await shape(l!.v2_id!)).toEqual([['1130', 0, 500, null], ['1250', 500, 0, 'store'], ['2110', 500, 0, 'supplier'], ['2150', 0, 500, 'store']]);
  });
});

describe('T-732 S3 B - idempotency and changed figures', () => {
  it('a re-run returns the first result (one payment, one entry, alreadyLanded); a changed v1 figure is flagged "changed in v1" and never re-lands', async () => {
    const w = await world();
    const docs = [expense('E1', 1200), payment('P1', 1200, [{ apId: 'E1', amountApplied: 1200 }])];
    await landWith(w, docs);
    const before = { payments: await count('ap_payments', w), entries: Number((await sql<{ n: string }[]>`select count(*)::text as n from journal_entries where org_id = ${w.orgId} and source_type = 'ap_payment'`)[0]!.n) };
    const again = await replayRun(input(w), ports([receipt('R1'), ...docs]));
    expect(again.counts).toMatchObject({ landed: 0, alreadyLanded: 3, changedInV1: 0 });
    expect(await count('ap_payments', w)).toBe(before.payments);
    const changed = payment('P1', 1100, [{ apId: 'E1', amountApplied: 1100 }]);
    const third = await replayRun(input(w), ports([receipt('R1'), docs[0]!, changed]));
    expect(third.counts.changedInV1).toBe(1);
    expect((await payLink(w, 'P1'))!.reason).toBe('changed in v1');
    expect(await count('ap_payments', w)).toBe(before.payments);
    expect((await matchOf(w))[0]).toMatchObject({ state: 'red', changed: 1 });
  });

  it('even with its link lost, the same request id refuses other figures ("changed in v1") and returns the first result for the same ones', async () => {
    const w = await world();
    const docs = [expense('E1', 1200), payment('P1', 1200, [{ apId: 'E1', amountApplied: 1200 }])];
    await landWith(w, docs);
    const id = (await payLink(w, 'P1'))!.v2_id!;
    await sql`delete from v1_replay_links where org_id = ${w.orgId} and kind = 'supplier_payment'`;
    const changed = payment('P1', 1100, [{ apId: 'E1', amountApplied: 1100 }]);
    await replayRun(input(w), ports([receipt('R1'), docs[0]!, changed]));
    expect((await payLink(w, 'P1'))).toMatchObject({ state: 'refused', reason: expect.stringMatching(/^changed in v1/) });
    expect(await count('ap_payments', w)).toBe(1);
    await replayRun(input(w), ports([receipt('R1'), ...docs]));
    expect((await payLink(w, 'P1'))).toMatchObject({ state: 'landed', v2_id: id });
    expect(await count('ap_payments', w)).toBe(1);
  });
});

describe('T-732 S3 C - refusals and waits', () => {
  it('an allocation to an expense not replayed yet waits; to a DRAFT expense (invoice pending) waits; both amber, neither red; both resolve once the invoice is verified', async () => {
    const w = await world();
    // Switch OFF: the invoice stays pending, so the expense is a draft.
    const docs = [receipt('R1', { status: 'pending' }), expense('E1', 700), payment('PD', 700, [{ apId: 'E1', amountApplied: 700 }]), payment('PN', 300, [{ apId: 'NOPE', amountApplied: 300 }], { dayKey: '2026-12-07' })];
    const r = await replayRun(input(w), ports(docs));
    expect(r.counts).toMatchObject({ refused: 2, errors: 0 });
    expect((await payLink(w, 'PD'))!.reason).toMatch(/^expense\(s\) not yet posted/);
    expect((await payLink(w, 'PN'))!.reason).toMatch(/^expense\(s\) not replayed yet/);
    const m = await matchOf(w);
    expect(m.find((x) => x.businessDate === '2026-12-06')).toMatchObject({ state: 'amber', waiting: ['invoice_verification'], refused: 0, v1Count: 0 });
    expect(m.find((x) => x.businessDate === '2026-12-07')).toMatchObject({ state: 'amber', waiting: ['expense'] });
    expect(await count('ap_payments', w)).toBe(0);
  });

  it('an unallocated figure that differs from amount - allocated is refused naming both; a payment with no allocation is refused', async () => {
    const w = await world();
    await landWith(w, [expense('E1', 800), payment('PU', 1240, [{ apId: 'E1', amountApplied: 800 }], { unallocated: 100 }), payment('P0', 50, [], { dayKey: '2026-12-07' })]);
    expect((await payLink(w, 'PU'))!.reason).toBe('unallocated differs: v1 ₱100.00, v2 ₱440.00');
    expect((await payLink(w, 'P0'))!.reason).toMatch(/allocated this payment to no expense/);
    expect(await count('ap_payments', w)).toBe(0);
    expect((await matchOf(w))[0]).toMatchObject({ state: 'red', refused: 1 });
  });

  it('voided in v1 is GREY (expected): counted, listed, never red; unknown fields, unlinked suppliers and accounts refuse in plain words; the domain figure refusal passes through', async () => {
    const w = await world();
    await landWith(w, [
      expense('E1', 500),
      payment('PV', 500, [{ apId: 'E1', amountApplied: 500 }], { status: 'voided', voidReason: 'typo' }),
      payment('PX', 500, [{ apId: 'E1', amountApplied: 500 }], { dayKey: '2026-12-07', mystery: 'x' }),
      payment('PA', 500, [{ apId: 'E1', amountApplied: 500 }], { dayKey: '2026-12-08', paymentSource: '', method: 'cash', accountId: 'GHOST' }),
      payment('PO', 900, [{ apId: 'E1', amountApplied: 900 }], { dayKey: '2026-12-09' }),
    ]);
    expect((await payLink(w, 'PV'))!.reason).toMatch(/^voided in v1/);
    expect((await payLink(w, 'PX'))!.reason).toBe('unknown v1 field mystery');
    expect((await payLink(w, 'PA'))!.reason).toMatch(/^money account not linked/);
    expect((await payLink(w, 'PO'))!.reason).toMatch(/has only ₱500\.00 still owed/);
    const m = await matchOf(w);
    expect(m.find((x) => x.businessDate === '2026-12-06')).toMatchObject({ state: 'green', expected: 1, v1Count: 0, refused: 0 });
    expect(m.find((x) => x.businessDate === '2026-12-07')!.state).toBe('red');
    expect(await withOrgPrincipal(w.orgId, (tx) => loadGaps(tx, admin(w), { from: '2026-12-01', to: '2026-12-31' }))).toEqual([]);
  });
});

describe('T-732 S3 audit fixes - method, dates, sub-centavo, duplicate allocation', () => {
  it('a non-cash v1 method without a linked account is refused (never the till); cash and a linked account land; a missing or empty method with no account is refused (never cash)', async () => {
    const w = await world();
    const alloc = (id: string) => [{ apId: id, amountApplied: 100 }];
    await landWith(w, [
      expense('E1', 100), expense('E2', 100), expense('E3', 100), expense('E4', 100), expense('E5', 100), expense('E6', 100),
      payment('PO', 100, alloc('E1'), { paymentSource: '', method: 'online', dayKey: '2026-12-06' }),
      payment('PB', 100, alloc('E2'), { paymentSource: '', method: 'Bank', dayKey: '2026-12-07' }),
      payment('PC', 100, alloc('E3'), { paymentSource: '', method: 'cash', dayKey: '2026-12-08' }),
      payment('PL', 100, alloc('E4'), { paymentSource: '', method: 'online', accountId: 'SAFE-B', dayKey: '2026-12-09' }),
      payment('PN', 100, alloc('E5'), { paymentSource: '', dayKey: '2026-12-10', method: undefined }),
      payment('PE', 100, alloc('E6'), { paymentSource: '', dayKey: '2026-12-11', method: '  ' }),
    ]);
    expect((await payLink(w, 'PO'))).toMatchObject({ state: 'refused', reason: 'payment method online has no linked v2 account' });
    expect((await payLink(w, 'PB'))).toMatchObject({ state: 'refused', reason: 'payment method Bank has no linked v2 account' });
    for (const id of ['PC', 'PL']) expect((await payLink(w, id))!.state, id).toBe('landed');
    for (const id of ['PN', 'PE']) expect(await payLink(w, id), id).toMatchObject({ state: 'refused', reason: 'the v1 payment has no method and no account' });
    expect(await count('ap_payments', w)).toBe(2);
  });

  it('a date type that is not text (expense dayKey, or either payment read) refuses the run; a reader that cannot sample refuses too', async () => {
    const w = await world();
    const docs = [receipt('R1'), expense('E1', 100), payment('P1', 100, [{ apId: 'E1', amountApplied: 100 }])];
    const base = lister(docs);
    await switchOn(w);
    const run = (l: unknown, kinds: string[]) => replayRun(input(w, kinds), livePorts({ lister: l as never, lastDay: async () => null, ctx: { photos: photoReader } }));
    const badExpense = await run({ ...base, sampleFieldType: async (p: string) => (p.endsWith('/expenses') ? 'timestamp' : 'string') }, ['supplier_invoice', 'expense']);
    expect(badExpense.status).toBe('failed');
    expect(badExpense.counts.errorNotes.join('|')).toMatch(/expense date as a timestamp, not as text/);
    expect(await count('expenses', w)).toBe(0);
    for (const bad of ['/paymentsIndex', '/payments']) {
      const sampled: string[] = [];
      const badRead = await run({ ...base, sampleFieldType: async (p: string) => (p.endsWith(bad) ? (sampled.push(p), 'other') : 'string') }, ['supplier_payment']);
      expect(badRead.status, bad).toBe('failed');
      expect(sampled, bad).toHaveLength(1);
      expect(badRead.counts.errorNotes.join('|')).toMatch(/payment date as a value that is not text/);
    }
    const { sampleFieldType: _drop, ...noSample } = base;
    void _drop;
    for (const kinds of [['expense'], ['supplier_payment']]) expect((await run(noSample, kinds)).status, kinds[0]).toBe('failed');
    expect(await count('ap_payments', w)).toBe(0);
  });

  it('a sub-centavo payment amount is flagged amber on the match; two allocations to one expense refuse plainly', async () => {
    const w = await world();
    await landWith(w, [
      expense('E1', 1000.01), expense('E2', 500),
      payment('PS', 1000.005, [{ apId: 'E1', amountApplied: 1000.005 }]),
      payment('PD', 400, [{ apId: 'E2', amountApplied: 200 }, { apId: 'E2', amountApplied: 200 }], { dayKey: '2026-12-07' }),
    ]);
    expect((await payLink(w, 'PS'))).toMatchObject({ state: 'landed' });
    expect((await payLink(w, 'PS'))!.v1_checks).toMatchObject({ 'flag.sub-centavo total in v1': true });
    const m = await matchOf(w);
    expect(m.find((x) => x.businessDate === '2026-12-06')).toMatchObject({ state: 'amber' });
    expect((await payLink(w, 'PD'))).toMatchObject({ state: 'refused', reason: expect.stringMatching(/^two allocations name the same expense \(E2\)/) });
    expect(await count('ap_payments', w)).toBe(1);
  });
});

describe('T-732 S3 D - wipe', () => {
  it('wipeReplay voids the replay payment (a reversal), payment first, then the expense and the invoice; every link is cleared', async () => {
    const w = await world();
    await landWith(w, [expense('E1', 1200), payment('P1', 1200, [{ apId: 'E1', amountApplied: 1200 }])]);
    const id = (await payLink(w, 'P1'))!.v2_id!;
    const r = await wipeReplay(input(w), ports([]));
    expect(r.counts).toMatchObject({ wiped: 3, errors: 0 });
    expect((await payRow(id)).status).toBe('voided');
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from journal_entries where org_id = ${w.orgId} and source_type = 'ap_payment' and source_id <> ${id}::text`).toHaveLength(0);
  });

  it('wipe then re-run lands a FRESH payment (the voided row keeps the first id); a re-run after that is idempotent', async () => {
    const w = await world();
    const docs = [expense('E1', 1200), payment('P1', 1200, [{ apId: 'E1', amountApplied: 1200 }])];
    await landWith(w, docs);
    const first = (await payLink(w, 'P1'))!.v2_id!;
    expect(first).toBe(replayPaymentId(w.orgId, 'stores/V1LIPA/suppliers/SUP-A/payments/P1'));
    await wipeReplay(input(w), ports([]));
    expect((await payRow(first)).status).toBe('voided');
    const again = await replayRun(input(w), ports([receipt('R1'), ...docs]));
    expect(again.counts).toMatchObject({ landed: 3, refused: 0, errors: 0 });
    const second = (await payLink(w, 'P1'))!.v2_id!;
    expect(second).toBe(replayPaymentId(w.orgId, 'stores/V1LIPA/suppliers/SUP-A/payments/P1', 1));
    expect(second).not.toBe(first);
    expect((await payRow(second)).status).toBe('posted');
    expect((await payRow(first)).status).toBe('voided');
    expect(await count('ap_payments', w)).toBe(2);
    const third = await replayRun(input(w), ports([receipt('R1'), ...docs]));
    expect(third.counts).toMatchObject({ landed: 0, alreadyLanded: 3 });
    expect(await count('ap_payments', w)).toBe(2);
    // a second wipe and re-run steps to generation 2
    await wipeReplay(input(w), ports([]));
    await replayRun(input(w), ports([receipt('R1'), ...docs]));
    expect((await payLink(w, 'P1'))!.v2_id).toBe(replayPaymentId(w.orgId, 'stores/V1LIPA/suppliers/SUP-A/payments/P1', 2));
  });

  it('is blocked for a payment a person made, for one a person touched, and for one settling a person-made expense; the replay keeps those links', async () => {
    const w = await world();
    await landWith(w, [expense('E1', 500), expense('E2', 500), payment('PM', 500, [{ apId: 'E1', amountApplied: 500 }]), payment('PT', 500, [{ apId: 'E2', amountApplied: 500 }], { dayKey: '2026-12-07' })]);
    const pm = (await payLink(w, 'PM'))!.v2_id!;
    const pt = (await payLink(w, 'PT'))!.v2_id!;
    // PM: a person re-owns it. (created_by is not a mutable column in normal use; the guard reads it as the first rule.)
    await sql`alter table ap_payments disable trigger user`;
    await sql`update ap_payments set created_by = ${w.managerId} where id = ${pm}`;
    await sql`alter table ap_payments enable trigger user`;
    // PT: a person wrote an audit row about it.
    await withOrgPrincipal(w.orgId, (tx) => auditLogRepo.append(tx, w.orgId, { actorPersonId: w.managerId, action: 'ap_payment.recorded', storeId: w.storeId, entityId: pt, before: null, after: { by: 'a person' }, source: 'web' }));
    const r = await wipeReplay(input(w, ['supplier_payment']), ports([]));
    expect(r.counts.wiped).toBe(0);
    expect(r.counts.errors).toBe(2);
    expect(r.counts.errorNotes.join('|')).toMatch(/not created by the replay/);
    expect(r.counts.errorNotes.join('|')).toMatch(/a person acted on that payment/);
    expect((await payRow(pm)).status).toBe('posted');
    expect((await payRow(pt)).status).toBe('posted');
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId} and kind = 'supplier_payment'`).toHaveLength(2);
  });

  it("is blocked for a payment a person voided in v2: the link is kept and a re-run does not land a fresh one", async () => {
    const w = await world();
    const docs = [expense('E1', 500), payment('P1', 500, [{ apId: 'E1', amountApplied: 500 }])];
    await landWith(w, docs);
    const id = (await payLink(w, 'P1'))!.v2_id!;
    await sql`alter table ap_payments disable trigger user`;
    await sql`update ap_payments set status = 'voided', voided_by = ${w.managerId}, voided_at = now(), void_reason = 'wrong supplier' where id = ${id}`;
    await sql`alter table ap_payments enable trigger user`;
    const r = await wipeReplay(input(w, ['supplier_payment']), ports([]));
    expect(r.counts.wiped).toBe(0);
    expect(r.counts.errorNotes.join('|')).toMatch(/a person voided this payment in v2; the replay will not re-land it/);
    expect(await payLink(w, 'P1')).toMatchObject({ state: 'landed', v2_id: id });
    await replayRun(input(w), ports([receipt('R1'), ...docs]));
    expect(await count('ap_payments', w)).toBe(1);
    expect((await payLink(w, 'P1'))!.v2_id).toBe(id);
  });

  it('is blocked when the payment settles an expense a person approved', async () => {
    const w = await world();
    await landWith(w, [expense('E1', 500), payment('P1', 500, [{ apId: 'E1', amountApplied: 500 }])]);
    const id = (await payLink(w, 'P1'))!.v2_id!;
    const eid = (await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!;
    await sql`alter table expenses disable trigger user`;
    await sql`update expenses set approved_by = ${w.managerId} where id = ${eid}`;
    await sql`alter table expenses enable trigger user`;
    const r = await wipeReplay(input(w, ['supplier_payment']), ports([]));
    expect(r.counts.errors).toBe(1);
    expect(r.counts.errorNotes[0]).toMatch(/expense that payment settles/);
    expect((await payRow(id)).status).toBe('posted');
  });
});

describe('T-732 S3 E - registry', () => {
  it('supplier_payment runs after expense (order 50) and is a registered, non-default kind', async () => {
    const { REPLAY_KINDS, DEFAULT_REPLAY_KINDS } = await import('../../src/replay');
    expect(REPLAY_KINDS['supplier_payment']!.order).toBe(50);
    expect(REPLAY_KINDS['supplier_payment']!.order).toBeGreaterThan(REPLAY_KINDS['expense']!.order);
    expect(DEFAULT_REPLAY_KINDS).toEqual(['sales_day']);
  });
});
