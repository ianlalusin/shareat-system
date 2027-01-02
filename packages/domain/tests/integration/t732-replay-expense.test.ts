/**
 * T-732 R1b S2 (BUILDER) - the expense replay kind, the Verify-old-bills switch (Ian's ruling Q1) and the live R1a checks, against real Postgres (TEST_DATABASE_URL).
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 2", "Ian's rulings, 16 Dec 2026"). The v1 reader and the photo reader are injected: nothing here touches Firestore or Storage.
 *
 * Every leg names the mutant it kills:
 *  A drafts .......... mutant: an expense on a PENDING invoice posts, or is refused instead of landing as a draft; the match cell goes green/red instead of amber
 *  B Q1 switch ....... mutant: a bill is verified while the switch is OFF, the replay actor verifies without a photo / when v1 says pending, ticks are claimed, a person path sets the flag,
 *                      a non-admin flips the switch, the change is not audited, the DB lets any other person (or the actor while OFF) carry the flag
 *  C postings ........ mutant: the journal differs from the named POSTING-PATTERNS shape (cash till / office / online / split / credit / reimbursable)
 *  D refusals ........ mutant: a retired method lands, red instead of grey for a system `other`, a no-bill expense lands or is missing from the Gaps list, an early expense is red, a supplier
 *                      or date mismatch lands, an unknown field is dropped, a PERSONAL expense is posted without an owner, an approve refusal leaves a half-made expense
 *  E idempotency / wipe  mutant: a re-run lands twice, a wipe voids what a person made, a draft is left behind
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { AuthorizationError } from '@shareat/auth';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { livePorts, loadGaps, loadMatch, loadPreflight, readVerifyOldBills, replayRun, setVerifyOldBills, wipeReplay, type V1Doc, type V1PhotoReader } from '../../src/replay';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

// A real (tiny) JPEG so the photo copies through the broker.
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
  const code = uid('t732e');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-12-01', '2026-12-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Lipa', '2020-01-01') returning id`;
  const storeId = s!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Alice Admin') returning id`;
  const adminId = p!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${adminId}, ${storeId}, 'manual')`;
  const [m] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Mia Manager') returning id`;
  const managerId = m!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${managerId}, ${orgId}, 'manager')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${managerId}, ${storeId}, 'manual')`;
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`update pos_v1_store_links set v1_erp_store_id = null where v1_erp_store_id = 'V1LIPA'`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by) values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', 'V1LIPA', ${adminId})`;
  // Money: the foundation cashier cash (1110), an office safe (1130), a wallet (1140); all funded.
  const [wallet] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${orgId}, ${storeId}, 'GCash', 'ewallet', '1140', 'cashier') returning id`;
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and gl_account_code = '1110' and is_foundation`;
  const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and gl_account_code = '1130' and is_foundation`;
  await fund(orgId, storeId, '1110', '500000.00', null);
  await fund(orgId, storeId, '1130', '500000.00', null);
  await fund(orgId, storeId, '1140', '500000.00', wallet!.id);
  const link = (entity: string, v1Id: string, v2Id: string) => sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, ${entity}, '', ${v1Id}, ${v2Id}, ${adminId})`;
  const supplier = async (name: string, terms: number | null = null) => {
    const [r] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, status, credit_terms_days, created_by) values (${orgId}, ${name}, 'active', ${terms}, ${adminId}) returning id`;
    return r!.id;
  };
  const supA = await supplier('Meat Co', 30);
  await link('supplier', 'SUP-A', supA);
  const supB = await supplier('Other Co');
  await link('supplier', 'SUP-B', supB);
  await link('money_account', 'WALLET-1', wallet!.id);
  return { orgId, storeId, adminId, managerId, link, supplier, supA, supB, walletId: wallet!.id, tillId: till!.id, safeId: safe!.id };
}
type World = Awaited<ReturnType<typeof world>>;

const receipt = (id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/receipts/${id}`,
  data: { supplierId: 'SUP-A', receiptNo: `INV-${id}`, receiptDate: '2026-12-05', totalAmount: 1000, status: 'pending', ...over },
});
const expense = (id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/expenses/${id}`,
  data: { dayKey: '2026-12-05', totalAmount: 400, receiptId: 'R1', supplierId: 'SUP-A', expenseEntryGroup: 'COGS', category: 'Meat', particulars: 'Pork belly', payments: [{ method: 'cash', amount: 400 }], status: 'posted', ...over },
});
const lister = (docs: V1Doc[]) => ({
  list: async () => [],
  sampleFieldType: async () => 'string' as const,
  listByField: async (path: string, field: string, from: string, to: string) => docs.filter((d) => d.path.startsWith(`${path}/`) && String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const input = (w: World, kinds: string[]) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-12-01', to: '2026-12-31' });
const ports = (docs: V1Doc[], photos?: V1PhotoReader) => livePorts({ lister: lister(docs), lastDay: async () => null, ctx: photos ? { photos } : {} });
const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const both = ['supplier_invoice', 'expense'];
const switchOn = (w: World, on = true) => withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, admin(w), on));
const linkOf = async (w: World, kind: string, folder: string, id: string) =>
  (await sql<{ state: string; reason: string | null; v2_id: string | null; v1_checks: Record<string, unknown> | null }[]>`select state, reason, v2_id, v1_checks from v1_replay_links where org_id = ${w.orgId} and kind = ${kind} and v1_path = ${`stores/V1LIPA/${folder}/${id}`}`)[0];
const expOf = async (id: string) => (await sql<{ status: string; total_amount: string; business_date: string; journal_entry_id: string | null; created_by: string; supplier_invoice_id: string }[]>`select status, total_amount::text, business_date::text, journal_entry_id, created_by, supplier_invoice_id from expenses where id = ${id}`)[0]!;
const invOf = async (id: string) =>
  (await sql<{ status: string; replay_verified: boolean; verified_by: string | null; created_by: string; self_verified: boolean; attested: boolean }[]>`select status, replay_verified, verified_by, created_by, self_verified, (attested_supplier or attested_invoice or attested_items or attested_price) as attested from supplier_invoices where id = ${id}`)[0]!;
const entryOf = async (journalEntryId: string) =>
  (await sql<{ code: string; debit: string; credit: string; party_type: string | null }[]>`select a.code, l.debit::text, l.credit::text, l.party_type from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = ${journalEntryId} order by a.code, l.debit desc`);
const count = async (table: string, w: World) => Number((await sql.unsafe<{ n: string }[]>(`select count(*)::text as n from ${table} where org_id = '${w.orgId}'`))[0]!.n);
const matchOf = (w: World, kinds: string[] = ['expense']) => withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', kinds }));

describe('T-732 S2 A - an expense on a pending invoice lands as a DRAFT (switch OFF is the default)', () => {
  it('lands a draft, posts nothing, and the cell is amber with a drafts chip; the switch is OFF', async () => {
    const w = await world();
    expect(await withOrgPrincipal(w.orgId, (tx) => readVerifyOldBills(tx, admin(w)))).toBe(false);
    const r = await replayRun(input(w, both), ports([receipt('R1', { status: 'verified', verifiedByUid: 'u1', receiptPhotoUrl: 'gs://v1/r1.jpg' }), expense('E1')], photoReader));
    expect(r.counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
    const inv = await invOf((await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.v2_id!);
    expect(inv).toMatchObject({ status: 'pending', replay_verified: false }); // OFF: even a v1-verified bill with its photo stays pending
    const e = await expOf((await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!);
    expect(e).toMatchObject({ status: 'draft', total_amount: '400.00', journal_entry_id: null, business_date: '2026-12-05' });
    const m = await matchOf(w);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ kind: 'expense', state: 'amber', v1Count: 1, v2Count: 1, v1Amount: '400.00', v2Amount: '400.00', waiting: ['invoice_verification'] });
    expect(m[0]!.flags[0]).toMatch(/1 draft waits/);
  });

  it('a person verifying the replayed bill posts the draft (verifyInvoice is unchanged), and replay_verified stays false', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1', { receiptPhotoUrl: 'gs://v1/r1.jpg' }), expense('E1')], photoReader));
    const invId = (await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.v2_id!;
    const { verifyInvoice } = await import('../../src/ap');
    await withOrgPrincipal(w.orgId, (tx) => verifyInvoice(tx, { orgId: w.orgId, personId: w.managerId }, invId, { supplier: true, invoice: true, items: true, price: true }));
    const inv = await invOf(invId);
    expect(inv).toMatchObject({ status: 'verified', replay_verified: false, verified_by: w.managerId, attested: true });
    expect((await expOf((await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!)).status).toBe('posted');
  });
});

describe('T-732 S2 B - the Verify-old-bills switch (Ian, Q1)', () => {
  it('ON: the replay actor verifies a bill v1 shows verified WITH its photo; no ticks, v1 verifier in the log; its expense posts in the same run (cash till pattern)', async () => {
    const w = await world();
    await switchOn(w);
    expect(await withOrgPrincipal(w.orgId, (tx) => readVerifyOldBills(tx, admin(w)))).toBe(true);
    const r = await replayRun(input(w, both), ports([receipt('R1', { status: 'verified', verifiedByName: 'Ana', verifiedAt: 1765000000000, receiptPhotoUrl: 'gs://v1/r1.jpg' }), expense('E1')], photoReader));
    expect(r.counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
    const il = await linkOf(w, 'supplier_invoice', 'receipts', 'R1');
    const inv = await invOf(il!.v2_id!);
    expect(inv).toMatchObject({ status: 'verified', replay_verified: true, self_verified: false, attested: false });
    expect(inv.verified_by).toBe(inv.created_by); // the replay actor, not a person
    expect(inv.verified_by).not.toBe(w.adminId);
    expect(il!.v1_checks).toMatchObject({ replayVerified: true });
    const [audit] = await sql<{ after: { v1VerifiedBy: string; v1VerifiedAt: number; attestations: string } }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'ap_invoice.verified_by_replay'`;
    expect(audit!.after).toMatchObject({ v1VerifiedBy: 'Ana', v1VerifiedAt: 1765000000000, attestations: 'none claimed' });
    const e = await expOf((await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!);
    expect(e.status).toBe('posted');
    // expense.cash.simple: Dr the category account (5110 Meat), Cr 1110 cashier cash
    const lines = await entryOf(e.journal_entry_id!);
    expect(lines.map((l) => [l.code, Number(l.debit), Number(l.credit)])).toEqual([['1110', 0, 400], ['5110', 400, 0]]);
    const m = await matchOf(w);
    expect(m[0]).toMatchObject({ kind: 'expense', state: 'green', flags: [] });
  });

  it('ON still leaves a bill pending when v1 shows it pending, or when its photo did not copy', async () => {
    const w = await world();
    await switchOn(w);
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('P1', { status: 'pending', receiptPhotoUrl: 'gs://v1/p1.jpg' }), receipt('P2', { status: 'verified', receiptNo: 'X2' })], photoReader));
    expect((await invOf((await linkOf(w, 'supplier_invoice', 'receipts', 'P1'))!.v2_id!)).status).toBe('pending'); // v1 pending
    expect((await invOf((await linkOf(w, 'supplier_invoice', 'receipts', 'P2'))!.v2_id!)).status).toBe('pending'); // verified in v1 but no photo
    expect(await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'ap_invoice.verified_by_replay'`).toHaveLength(0);
  });

  it('the switch is gated (a manager is refused), audited with before/after, and turning it OFF stops the path', async () => {
    const w = await world();
    await expect(withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, { orgId: w.orgId, personId: w.managerId }, true))).rejects.toBeInstanceOf(AuthorizationError);
    expect(await withOrgPrincipal(w.orgId, (tx) => readVerifyOldBills(tx, admin(w)))).toBe(false);
    expect((await switchOn(w, true)).changed).toBe(true);
    expect((await switchOn(w, true)).changed).toBe(false); // no change, no second audit row
    const rows = await sql<{ before: { verifyOldBills: boolean }; after: { verifyOldBills: boolean }; actor_person_id: string }[]>`select before, after, actor_person_id from audit_log where org_id = ${w.orgId} and action = 'replay.verify_old_bills_changed'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ before: { verifyOldBills: false }, after: { verifyOldBills: true }, actor_person_id: w.adminId });
    await switchOn(w, false);
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R9', { status: 'verified', receiptPhotoUrl: 'gs://v1/r9.jpg' })], photoReader));
    expect((await invOf((await linkOf(w, 'supplier_invoice', 'receipts', 'R9'))!.v2_id!)).status).toBe('pending');
  });

  it('the database admits the replay-verified pair only for the stored replay actor while the switch is ON (no human or other path)', async () => {
    const w = await world();
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1', { receiptPhotoUrl: 'gs://v1/r1.jpg' })], photoReader));
    const invId = (await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.v2_id!;
    const actor = (await invOf(invId)).created_by;
    // switch OFF: not even the actor
    await expect(sql`update supplier_invoices set status = 'verified', verified_by = created_by, replay_verified = true, verified_at = now() where id = ${invId}`).rejects.toThrow(/replay_verify_requires_actor/);
    await switchOn(w);
    // ON: a person-made invoice cannot carry the flag
    const [own] = await sql<{ id: string }[]>`insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, created_by) values (${w.orgId}, ${w.storeId}, ${w.supA}, '2026-12-02', 10, 'pending', ${w.managerId}) returning id`;
    await expect(sql`update supplier_invoices set status = 'verified', verified_by = created_by, replay_verified = true, verified_at = now() where id = ${own!.id}`).rejects.toThrow(/replay_verify_requires_actor/);
    // ... and the flag does not excuse a different verifier or a ticked attestation
    await expect(sql`update supplier_invoices set status = 'verified', verified_by = ${w.adminId}, replay_verified = true, verified_at = now() where id = ${invId}`).rejects.toThrow();
    await expect(sql`update supplier_invoices set status = 'verified', verified_by = created_by, replay_verified = true, attested_supplier = true, verified_at = now() where id = ${invId}`).rejects.toThrow();
    // the actor itself may (ON), and the flag is history
    await sql`update supplier_invoices set status = 'verified', verified_by = created_by, replay_verified = true, verified_at = now() where id = ${invId}`;
    await expect(sql`update supplier_invoices set replay_verified = false where id = ${invId}`).rejects.toThrow(/replay_verified_immutable|shape_check|two_person/);
    expect(actor).not.toBe(w.adminId);
    // and an unflagged self-verification is still refused by the unchanged rule
    await expect(sql`update supplier_invoices set status = 'verified', verified_by = created_by, attested_supplier = true, attested_invoice = true, attested_items = true, attested_price = true, verified_at = now() where id = ${own!.id}`).rejects.toThrow(/two_person/);
  });
});

describe('T-732 S2 C - postings equal the named POSTING-PATTERNS shapes', () => {
  async function landAll(w: World, docs: V1Doc[]) {
    await switchOn(w);
    const r = await replayRun(input(w, both), ports([receipt('R1', { status: 'verified', totalAmount: 5000, receiptPhotoUrl: 'gs://v1/r1.jpg' }), ...docs], photoReader));
    return r;
  }
  const shape = async (w: World, id: string) => {
    const e = await expOf((await linkOf(w, 'expense', 'expenses', id))!.v2_id!);
    expect(e.status).toBe('posted');
    return (await entryOf(e.journal_entry_id!)).map((l) => [l.code, Number(l.debit), Number(l.credit)]);
  };

  it('office cash, online (wallet linked), split cash+online, credit', async () => {
    const w = await world();
    const r = await landAll(w, [
      expense('OFF', { totalAmount: 100, payments: [{ method: 'cash', amount: 100, accountId: 'office' }] }),
      expense('ONL', { totalAmount: 200, payments: [{ method: 'online', amount: 200, accountId: 'WALLET-1' }] }),
      expense('SPL', { totalAmount: 300, payments: [{ method: 'cash', amount: 100 }, { method: 'online', amount: 200, accountId: 'WALLET-1' }] }),
      expense('CRD', { totalAmount: 400, payments: [{ method: 'credit', amount: 400 }] }),
    ]);
    expect(r.counts).toMatchObject({ landed: 5, refused: 0, errors: 0 });
    expect(await shape(w, 'OFF')).toEqual([['1130', 0, 100], ['5110', 100, 0]]);
    expect(await shape(w, 'ONL')).toEqual([['1140', 0, 200], ['5110', 200, 0]]);
    expect(await shape(w, 'SPL')).toEqual([['1110', 0, 100], ['1140', 0, 200], ['5110', 300, 0]]); // expense.split.cash-online: one entry, several credit lines
    expect(await shape(w, 'CRD')).toEqual([['2110', 0, 400], ['5110', 400, 0]]); // expense.credit.ap
  });

  it('T-808: an expense over a blocking cap still lands and posts (it already happened in v1)', async () => {
    const w = await world();
    await sql`insert into expense_budgets (org_id, store_id, category_id, period_key, amount, block_over)
      select ${w.orgId}, ${w.storeId}, c.id, '202612', '0.00', true from expense_categories c where c.org_id = ${w.orgId}`;
    const r = await landAll(w, [expense('CAP', { totalAmount: 100, payments: [{ method: 'credit', amount: 100 }] })]);
    expect(r.counts).toMatchObject({ refused: 0, errors: 0 });
    const e = await expOf((await linkOf(w, 'expense', 'expenses', 'CAP'))!.v2_id!);
    expect(e.status).toBe('posted');
  });

  it('reimbursable lands against a linked person (Cr 2130)', async () => {
    const w = await world();
    const [staff] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Rey Runner') returning id`;
    await w.link('person', 'STAFF-1', staff!.id);
    const r = await landAll(w, [expense('RMB', { totalAmount: 250, payments: [{ method: 'reimbursable', amount: 250, staffId: 'STAFF-1', staffName: 'Rey' }] })]);
    expect(r.counts).toMatchObject({ landed: 2, errors: 0 });
    expect(await shape(w, 'RMB')).toEqual([['2130', 0, 250], ['5110', 250, 0]]);
  });
});

describe('T-732 S2 D - refusals, waits and the Gaps list', () => {
  it('retired methods: a system `other` is grey, any other `other` is red and on the Gaps tab; ar_collection grey only when settlement-linked', async () => {
    const w = await world();
    const r = await replayRun(input(w, both), ports([
      receipt('R1'),
      expense('SYS', { payments: [{ method: 'other', amount: 400, otherType: 'depreciation' }] }),
      expense('OTH', { totalAmount: 90, payments: [{ method: 'other', amount: 90, otherType: 'gift' }] }),
      expense('ARS', { payments: [{ method: 'ar_collection', amount: 400 }], channelSettlementId: 'CS-1' }),
      expense('ARX', { totalAmount: 70, payments: [{ method: 'ar_collection', amount: 70 }] }),
    ]));
    expect(r.counts).toMatchObject({ landed: 1, refused: 4 });
    expect((await linkOf(w, 'expense', 'expenses', 'SYS'))!.reason).toMatch(/^re-made by a v2 job/);
    expect((await linkOf(w, 'expense', 'expenses', 'OTH'))!.reason).toMatch(/'Other' is no longer a payment method/);
    expect((await linkOf(w, 'expense', 'expenses', 'ARS'))!.reason).toMatch(/^belongs to the channel settlement/);
    expect((await linkOf(w, 'expense', 'expenses', 'ARX'))!.reason).toMatch(/no longer used/);
    const m = (await matchOf(w))[0]!;
    expect(m).toMatchObject({ kind: 'expense', expected: 2, refused: 2, state: 'red' }); // the two grey ones are expected, the two red ones are not
    const gaps = await withOrgPrincipal(w.orgId, (tx) => loadGaps(tx, admin(w), { from: '2026-12-01', to: '2026-12-31' }));
    expect(gaps.map((g) => [g.field, g.amount]).sort()).toEqual([['ar_collection payment (no settlement)', '70.00'], ['other payment (not a v1 system entry)', '90.00']]);
  });

  it('an expense with no bill is refused, listed on the Gaps tab with its amount (counts), never an invented invoice', async () => {
    const w = await world();
    const invoicesBefore = await count('supplier_invoices', w);
    const r = await replayRun(input(w, ['expense']), ports([expense('N1', { receiptId: undefined, totalAmount: 120, payments: [{ method: 'cash', amount: 120 }] }), expense('N2', { receiptId: '', totalAmount: 80, payments: [{ method: 'cash', amount: 80 }] })]));
    expect(r.counts).toMatchObject({ landed: 0, refused: 2, errors: 0 });
    expect((await linkOf(w, 'expense', 'expenses', 'N1'))!.reason).toBe('no supplier invoice: v1 recorded this spend without one');
    expect(await count('supplier_invoices', w)).toBe(invoicesBefore);
    expect(await count('expenses', w)).toBe(0);
    const gaps = await withOrgPrincipal(w.orgId, (tx) => loadGaps(tx, admin(w), { from: '2026-12-01', to: '2026-12-31' }));
    expect(gaps.filter((g) => g.field === 'receiptId (no supplier invoice)').map((g) => g.amount).sort()).toEqual(['120.00', '80.00']);
  });

  it('an expense whose invoice is not replayed yet WAITS (amber, not red); once the invoice lands it lands', async () => {
    const w = await world();
    await replayRun(input(w, ['expense']), ports([expense('E1')]));
    expect((await linkOf(w, 'expense', 'expenses', 'E1'))!.reason).toBe('its invoice is not replayed yet: run the supplier invoices first');
    let m = (await matchOf(w))[0]!;
    expect(m).toMatchObject({ state: 'amber', refused: 0, waiting: ['supplier_invoice'] });
    await replayRun(input(w, both), ports([receipt('R1'), expense('E1')]));
    expect((await linkOf(w, 'expense', 'expenses', 'E1'))!.state).toBe('landed');
    m = (await matchOf(w))[0]!;
    expect(m.refused).toBe(0);
  });

  it('a cash request draw waits for R2 (amber); several requests on one payment are refused', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1'), expense('C1', { payments: [{ method: 'cash', amount: 400, cashRequestId: 'CR-1' }] }), expense('C2', { payments: [{ method: 'cash', amount: 400, cashRequestIds: ['CR-1', 'CR-2'] }] })]));
    expect((await linkOf(w, 'expense', 'expenses', 'C1'))!.reason).toMatch(/^cash request not replayed yet/);
    expect((await linkOf(w, 'expense', 'expenses', 'C2'))!.reason).toMatch(/several cash requests/);
    const m = (await matchOf(w))[0]!;
    expect(m.flags).toContain('waiting on cash request');
    expect(m.waiting).toContain('cash_request');
  });

  it('refuses: supplier differs from its invoice, dayKey differs from the invoice date, payments do not add up, unknown category / OTHERS, unknown field, unlinked wallet, voided', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([
      receipt('R1'),
      expense('S1', { supplierId: 'SUP-B' }),
      expense('D1', { dayKey: '2026-12-06' }),
      expense('T1', { totalAmount: 500 }),
      expense('K1', { category: 'Made Up Category' }),
      expense('K2', { expenseEntryGroup: 'OTHERS', category: 'Meat' }),
      expense('F1', { surpriseField: 7 }),
      expense('W1', { payments: [{ method: 'online', amount: 400, accountId: 'NOPE' }] }),
      expense('V1', { status: 'voided', voidReason: 'typo' }),
    ]));
    const reason = async (id: string) => (await linkOf(w, 'expense', 'expenses', id))!.reason;
    expect(await reason('S1')).toBe("supplier differs from its invoice's supplier");
    expect(await reason('D1')).toBe('v1 dated this 2026-12-06 but its invoice is dated 2026-12-05');
    expect(await reason('T1')).toBe('payments (₱400.00) do not add up to the total (₱500.00)');
    expect(await reason('K1')).toBe('category COGS/Made Up Category is not in v2');
    expect(await reason('K2')).toBe('category OTHERS/Meat is not in v2');
    expect(await reason('F1')).toBe('unknown v1 field surpriseField');
    expect(await reason('W1')).toMatch(/not linked to a v2 money account/);
    expect(await reason('V1')).toMatch(/^voided in v1/);
    expect(await count('expenses', w)).toBe(0);
  });

  it('PERSONAL spending names no owner: lands as a DRAFT even on a verified invoice (Q5), never posted', async () => {
    const w = await world();
    await switchOn(w);
    await replayRun(input(w, both), ports([receipt('R1', { status: 'verified', receiptPhotoUrl: 'gs://v1/r.jpg' }), expense('P1', { expenseEntryGroup: 'PERSONAL', category: "Owner's Personal Expense" })], photoReader));
    const l = await linkOf(w, 'expense', 'expenses', 'P1');
    expect(l!.state).toBe('landed');
    expect((await expOf(l!.v2_id!)).status).toBe('draft');
    expect(l!.v1_checks).toMatchObject({ ownerNeeded: true });
  });

  it('an approve refusal (closed month) rolls the whole record back: no expense, no half state, the refusal is the domain sentence', async () => {
    const w = await world();
    await switchOn(w);
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1', { status: 'verified', receiptPhotoUrl: 'gs://v1/r.jpg' })], photoReader));
    await sql`update fiscal_periods set status = 'closed' where org_id = ${w.orgId}`;
    const r = await replayRun(input(w, ['expense']), ports([expense('E1')]));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    expect(await count('expenses', w)).toBe(0);
    expect((await linkOf(w, 'expense', 'expenses', 'E1'))!.state).toBe('refused');
  });

  it('an office account that would go negative is the domain refusal, rolled back', async () => {
    const w = await world();
    await switchOn(w);
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1', { status: 'verified', totalAmount: 900000, receiptPhotoUrl: 'gs://v1/r.jpg' })], photoReader));
    const r = await replayRun(input(w, ['expense']), ports([expense('BIG', { totalAmount: 600000, payments: [{ method: 'cash', amount: 600000, accountId: 'office' }] })]));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1 });
    expect((await linkOf(w, 'expense', 'expenses', 'BIG'))!.reason).toMatch(/this balance is complete/);
    expect(await count('expenses', w)).toBe(0);
  });
});

describe('T-732 S2 E - idempotency, changed in v1 and the wipe', () => {
  it('a re-run lands nothing twice; a changed v1 expense turns red, never re-lands', async () => {
    const w = await world();
    const docs = [receipt('R1'), expense('E1')];
    await replayRun(input(w, both), ports(docs));
    const again = await replayRun(input(w, both), ports(docs));
    expect(again.counts).toMatchObject({ landed: 0, alreadyLanded: 2 });
    expect(await count('expenses', w)).toBe(1);
    const changed = await replayRun(input(w, both), ports([receipt('R1'), expense('E1', { particulars: 'Edited later' })]));
    expect(changed.counts.changedInV1).toBe(1);
    expect(await count('expenses', w)).toBe(1);
    expect((await matchOf(w))[0]!.state).toBe('red');
  });

  it('a wipe deletes the draft, voids the posted expense, then the invoice; it leaves what a person made alone', async () => {
    const w = await world();
    await switchOn(w);
    await replayRun(input(w, both), ports([
      receipt('R1', { status: 'verified', receiptPhotoUrl: 'gs://v1/r.jpg' }),
      expense('POSTED'),
      receipt('R2', { status: 'pending', receiptNo: 'Q2' }),
      expense('DRAFT', { receiptId: 'R2' }),
    ], photoReader));
    expect((await expOf((await linkOf(w, 'expense', 'expenses', 'POSTED'))!.v2_id!)).status).toBe('posted');
    expect((await expOf((await linkOf(w, 'expense', 'expenses', 'DRAFT'))!.v2_id!)).status).toBe('draft');
    const w2 = await wipeReplay(input(w, both), ports([]));
    expect(w2.counts).toMatchObject({ wiped: 4, errors: 0 });
    expect(await count('expenses', w)).toBe(1); // the draft is gone; the posted one stays as a VOIDED row (both entries stand)
    const [voided] = await sql<{ status: string }[]>`select status from expenses where org_id = ${w.orgId}`;
    expect(voided!.status).toBe('voided');
    const [inv] = await sql<{ n: string }[]>`select count(*)::text as n from supplier_invoices where org_id = ${w.orgId} and status <> 'voided'`;
    expect(inv!.n).toBe('0');
    expect(await count('v1_replay_links', w)).toBe(0);
  });

  it('a wipe leaves an expense a person made alone', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1'), expense('E1')]));
    const id = (await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!;
    await sql`update expenses set created_by = ${w.managerId} where id = ${id}`;
    const r = await wipeReplay(input(w, ['expense']), ports([]));
    expect(r.counts.errors).toBe(1);
    expect(r.counts.errorNotes[0]).toMatch(/was kept: that expense was not created by the replay/);
    expect(await count('expenses', w)).toBe(1);
  });
});

/**
 * F - the 17 Dec audit fixes (BOSS rulings).
 *  mutant: a wipe voids a bill a person verified / that carries a person's expense, or deletes an expense a person approved; a refused invoice leaves stored photo bytes; a download token
 *  lands in the audit row or the link; two photo fields or a VAT amount with no type are silently dropped; a sub-centavo total is not flagged amber; the run goes ahead on a receiptDate
 *  that is a Timestamp (an empty month that looks green).
 */
describe('T-732 audit fixes F1 - a wipe never undoes what a person did after the replay', () => {
  it('a bill a person VERIFIED after the replay is blocked: nothing is reversed, the link is kept', async () => {
    const w = await world();
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1')]));
    const id = (await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.v2_id!;
    await sql`update supplier_invoices set status = 'verified', verified_by = ${w.managerId}, verified_at = now(), attested_supplier = true, attested_invoice = true, attested_items = true, attested_price = true where id = ${id}`;
    const r = await wipeReplay(input(w, ['supplier_invoice']), ports([]));
    expect(r.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(r.counts.errorNotes[0]).toMatch(/verified \(a person acted on it after the replay\)/);
    expect((await invOf(id)).status).toBe('verified');
    expect(await linkOf(w, 'supplier_invoice', 'receipts', 'R1')).toBeDefined();
  });

  it('a pending bill that carries an expense a PERSON recorded is blocked, and the expense is untouched', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1'), expense('E1')]));
    const invId = (await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.v2_id!;
    const expId = (await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!;
    await sql`update expenses set created_by = ${w.managerId} where id = ${expId}`;
    const r = await wipeReplay(input(w, ['supplier_invoice']), ports([]));
    expect(r.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(r.counts.errorNotes[0]).toMatch(/an expense a person recorded on that supplier invoice is still live/);
    expect((await invOf(invId)).status).toBe('pending');
    expect((await expOf(expId)).status).toBe('draft');
  });

  it('an expense a person APPROVED after the replay is blocked; nothing is reversed', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1'), expense('E1')]));
    const expId = (await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!;
    await sql`update expenses set approved_by = ${w.managerId} where id = ${expId}`;
    const r = await wipeReplay(input(w, ['expense']), ports([]));
    expect(r.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(r.counts.errorNotes[0]).toMatch(/a person approved that expense after the replay/);
    expect((await expOf(expId)).status).toBe('draft');
    expect(await linkOf(w, 'expense', 'expenses', 'E1')).toBeDefined();
  });
});

describe('T-732 audit fixes F2/F3 - the photo is stored only after the record is accepted, and only its PATH is kept', () => {
  it('an inactive supplier is refused and NO file bytes were written', async () => {
    const w = await world();
    const inactive = await w.supplier('Closed Co');
    await sql`update suppliers set status = 'inactive' where id = ${inactive}`;
    await w.link('supplier', 'SUP-X', inactive);
    const filesBefore = await count('stored_files', w);
    const r = await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1', { supplierId: 'SUP-X', receiptPhotoUrl: 'receipts/r1.jpg' })], photoReader));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    expect(await count('stored_files', w)).toBe(filesBefore);
  });

  it('a download token never reaches the audit after-image or the link; the reader still got the full reference', async () => {
    const w = await world();
    const asked: string[] = [];
    const reader: V1PhotoReader = { read: async (ref) => (asked.push(ref), { ok: true, bytes: JPEG }) };
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1', { receiptPhotoUrl: 'receipts/r1.jpg?alt=media&token=SECRET-123' })], reader));
    expect(asked).toEqual(['receipts/r1.jpg?alt=media&token=SECRET-123']);
    const l = await linkOf(w, 'supplier_invoice', 'receipts', 'R1');
    expect((l!.v1_checks!['photo'] as { ref: string; state: string }).state).toBe('stored');
    expect((l!.v1_checks!['photo'] as { ref: string }).ref).toBe('receipts/r1.jpg');
    const rows = await sql<{ after: unknown }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'replay.supplier_invoice_landed'`;
    expect(JSON.stringify(rows)).not.toMatch(/SECRET|token/);
    expect(JSON.stringify(l!.v1_checks)).not.toMatch(/SECRET|token/);
    const [inv] = await sql<{ receipt_file_id: string | null }[]>`select receipt_file_id from supplier_invoices where id = ${l!.v2_id}`;
    expect(inv!.receipt_file_id).not.toBeNull();
  });
});

describe('T-732 audit fixes F4 - the receipt classifier refuses what it used to drop, and flags a sub-centavo total', () => {
  it('two photo fields refuse; a VAT amount with no VAT type refuses; both leave no invoice', async () => {
    const w = await world();
    const r = await replayRun(input(w, ['supplier_invoice']), ports([
      receipt('R1', { receiptPhotoUrl: 'a.jpg', photoUrl: 'b.jpg' }),
      receipt('R2', { receiptNo: 'N2', vatAmount: 120 }),
    ]));
    expect(r.counts).toMatchObject({ landed: 0, refused: 2 });
    expect((await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.reason).toMatch(/^two photo fields/);
    expect((await linkOf(w, 'supplier_invoice', 'receipts', 'R2'))!.reason).toMatch(/VAT amount with no VAT type/);
    expect(await count('supplier_invoices', w)).toBe(0);
  });

  it('a total with a fraction of a centavo lands, carries the flag, and turns its cell amber with the note', async () => {
    const w = await world();
    await replayRun(input(w, ['supplier_invoice']), ports([receipt('R1', { totalAmount: 1000.005 })]));
    const l = await linkOf(w, 'supplier_invoice', 'receipts', 'R1');
    expect(l!.state).toBe('landed');
    expect(l!.v1_checks).toMatchObject({ 'flag.sub-centavo total in v1': true });
    const m = await matchOf(w, ['supplier_invoice']);
    expect(m[0]).toMatchObject({ state: 'amber' });
    expect(m[0]!.flags).toContain('sub-centavo total in v1');
    const clean = await world();
    await replayRun(input(clean, ['supplier_invoice']), ports([receipt('R1', { totalAmount: 1000.5 })]));
    expect((await matchOf(clean, ['supplier_invoice']))[0]).toMatchObject({ state: 'green' });
  });
});

describe('T-732 audit fixes F6 - a receiptDate the reader cannot range refuses the run and turns the preflight red', () => {
  it('refuses with a plain sentence instead of reporting an empty month; text dates run as before', async () => {
    const w = await world();
    // T-777 WO-28: a timestamp is listed by time (`listByTime`); this reader has none, so it still refuses. A number or a mix is refused by any reader.
    const withType = (t: 'string' | 'timestamp' | 'number') => ({ ...lister([receipt('R1')]), sampleFieldType: async () => t });
    const bad = await replayRun(input(w, ['supplier_invoice']), livePorts({ lister: withType('timestamp'), lastDay: async () => null, ctx: {} }));
    expect(bad.status).toBe('failed');
    expect(bad.counts).toMatchObject({ landed: 0, seen: 0, errors: 1 });
    expect(bad.counts.errorNotes[0]).toMatch(/cannot list supplier invoices by time/);
    expect(await count('supplier_invoices', w)).toBe(0);
    const pre = (t: 'string' | 'timestamp' | 'number') => withOrgPrincipal(w.orgId, (tx) => loadPreflight(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', photosReadable: true, lister: withType(t) }));
    expect((await pre('timestamp')).find((i) => i.key === 'receiptDate')).toMatchObject({ state: 'red' });
    expect((await pre('number')).find((i) => i.key === 'receiptDate')).toMatchObject({ state: 'red', detail: expect.stringMatching(/as a number, not as text/) });
    expect((await pre('string')).find((i) => i.key === 'receiptDate')).toMatchObject({ state: 'green' });
    const ok = await replayRun(input(w, ['supplier_invoice']), livePorts({ lister: withType('string'), lastDay: async () => null, ctx: {} }));
    expect(ok.counts.landed).toBe(1);
  });
});

describe('T-732 audit fixes S3b', () => {
  it('a document-level cash request that no payment names, with 2+ payments, REFUSES, never falls back to the till', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1'), expense('D1', { totalAmount: 400, cashRequestId: 'CR-9', payments: [{ method: 'cash', amount: 100 }, { method: 'cash', amount: 300 }] }), expense('D2', { totalAmount: 400, cashRequestIds: ['CR-9'], payments: [{ method: 'cash', amount: 100 }, { method: 'credit', amount: 300 }] })]));
    for (const id of ['D1', 'D2']) {
      const l = await linkOf(w, 'expense', 'expenses', id);
      expect(l!.state).not.toBe('landed');
      expect(l!.reason).toBe('v1 names a cash request on this expense but not which payment used it');
    }
    expect(await count('expenses', w)).toBe(0);
  });

  it('a person-approved replay-made expense blocks the INVOICE wipe too (kinds = supplier_invoice only)', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([receipt('R1'), expense('E1')]));
    const invId = (await linkOf(w, 'supplier_invoice', 'receipts', 'R1'))!.v2_id!;
    const expId = (await linkOf(w, 'expense', 'expenses', 'E1'))!.v2_id!;
    await sql`update expenses set approved_by = ${w.managerId} where id = ${expId}`;
    const r = await wipeReplay(input(w, ['supplier_invoice']), ports([]));
    expect(r.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(r.counts.errorNotes[0]).toMatch(/a person approved an expense on that supplier invoice/);
    expect((await invOf(invId)).status).toBe('pending');
    expect((await expOf(expId)).status).toBe('draft');
  });

  it('a lister that cannot sample the field type refuses the supplier-invoice run (no silent pass)', async () => {
    const w = await world();
    const noSample = { list: async () => [], listByField: lister([receipt('R1')]).listByField };
    const r = await replayRun(input(w, ['supplier_invoice']), livePorts({ lister: noSample, lastDay: async () => null, ctx: {} }));
    expect(r.status).toBe('failed');
    expect(await count('supplier_invoices', w)).toBe(0);
  });

  it("'other' (mixed types at the two ends) refuses the run", async () => {
    const w = await world();
    const mixed = { ...lister([receipt('R1')]), sampleFieldType: async () => 'other' as const };
    const r = await replayRun(input(w, ['supplier_invoice']), livePorts({ lister: mixed, lastDay: async () => null, ctx: {} }));
    expect(r.status).toBe('failed');
    expect(await count('supplier_invoices', w)).toBe(0);
  });

  it('the preflight photos item is green only after a real read; 403 / missing / no key are amber with the plain cause', async () => {
    const w = await world();
    const pre = async (probe?: () => Promise<{ state: 'ok' | 'no_key' | 'bad_key' | 'forbidden' | 'missing' | 'unavailable' }>) =>
      (await withOrgPrincipal(w.orgId, (tx) => loadPreflight(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', photosReadable: true, ...(probe ? { photoProbe: probe } : {}) }))).find((i) => i.key === 'photos')!;
    expect(await pre()).toMatchObject({ state: 'amber' }); // env var presence alone is never green
    expect(await pre(async () => ({ state: 'ok' }))).toMatchObject({ state: 'green' });
    expect((await pre(async () => ({ state: 'forbidden' }))).detail).toMatch(/no permission.*403/);
    expect((await pre(async () => ({ state: 'bad_key' }))).detail).toMatch(/key.*not valid/);
    expect((await pre(async () => ({ state: 'missing' }))).state).toBe('amber');
  });

  it('probePhotoRead reads one object: ok, 403, 404', async () => {
    const { probePhotoRead } = await import('../../src/replay/photo-live');
    const bucket = (files: unknown[] | Error) => ({ getFiles: async () => { if (files instanceof Error) throw files; return [files] as never; } });
    const obj = { getMetadata: async () => [{ size: 10 }] as never };
    expect(await probePhotoRead(bucket([obj]))).toEqual({ state: 'ok' });
    expect(await probePhotoRead(bucket(Object.assign(new Error('x'), { code: 403 })))).toEqual({ state: 'forbidden' });
    expect(await probePhotoRead(bucket(Object.assign(new Error('x'), { code: 404 })))).toEqual({ state: 'missing' });
    expect(await probePhotoRead(bucket([]))).toEqual({ state: 'missing' });
  });

  it('probePhotoRead gives up on a storage that never answers: state timeout, and the preflight photos item is amber saying so', async () => {
    const { probePhotoRead } = await import('../../src/replay/photo-live');
    const hung = { getFiles: () => new Promise<never>(() => undefined) };
    const t0 = Date.now();
    expect(await probePhotoRead(hung, 50)).toEqual({ state: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(2000);
    const w = await world();
    const item = (await withOrgPrincipal(w.orgId, (tx) => loadPreflight(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', photosReadable: true, photoProbe: async () => ({ state: 'timeout' }) }))).find((i) => i.key === 'photos')!;
    expect(item.state).toBe('amber');
    expect(item.detail).toMatch(/did not answer in time/);
  });

  it('a sub-centavo fee, VAT or expense amount carries the flag; payment-level reference / note / accountName are kept on the record, not dropped', async () => {
    const w = await world();
    await replayRun(input(w, both), ports([
      receipt('R1', { deliveryFee: 10.005 }),
      expense('E1', { totalAmount: 400.005, payments: [{ method: 'cash', amount: 400.005, reference: 'REF-7', note: 'paid at gate', accountName: 'Till A' }] }),
    ]));
    const inv = await linkOf(w, 'supplier_invoice', 'receipts', 'R1');
    expect(inv!.v1_checks).toMatchObject({ 'flag.sub-centavo total in v1': true });
    const e = await linkOf(w, 'expense', 'expenses', 'E1');
    expect(e!.state).toBe('landed');
    expect(e!.v1_checks).toMatchObject({ 'flag.sub-centavo total in v1': true, v1PaymentNotes: [{ i: 0, reference: 'REF-7', note: 'paid at gate', accountName: 'Till A' }] });
  });
});
