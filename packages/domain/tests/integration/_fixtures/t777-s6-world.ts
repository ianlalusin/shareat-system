/** T-777 S6 - a made-up Lipa for the cash request replay tests: till and office safe funded, linked askers, an online wallet, v1 documents built by hand. */
import postgres from 'postgres';

import { withOrgPrincipal, type Tx } from '@shareat/db';
import { livePorts, loadMatch, replayRun, setVerifyOldBills, wipeReplay, type V1Doc, type V1PhotoReader } from '../../../src/replay';
import { seedChartOfAccounts } from '../../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../../db/seed/expense-categories';
import { uniqueStamp36 } from '../../../../../tests/helpers/unique-id';

export const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });

let seq = 0;
export const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

/** Monday 5 January 2026 and the days after it. */
export const D5 = '2026-01-05';
export const D6 = '2026-01-06';
export const D7 = '2026-01-07';

export async function world() {
  const code = uid('t777s6');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2025-12-01', '2025-12-31', 'open'), (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Lipa', '2020-01-01') returning id`;
  const storeId = s!.id;
  const person = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    if (role === 'staff') {
      await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
        values (${orgId}, ${p!.id}, ${storeId}, ${`SE-${Date.now()}${++seq}`}, '2025-01-01', 'regular', ${p!.id})`;
    }
    return p!.id;
  };
  const adminId = await person('Test Admin', 'admin');
  const annaId = await person('Test Anna', 'staff');
  const benId = await person('Test Ben', 'staff');
  const v1Store = uid('V1');
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by) values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', ${v1Store}, ${adminId})`;
  const acct = async (custodian: string, gl: string) => (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = ${custodian} and gl_account_code = ${gl} and is_foundation`)[0]!.id;
  const tillId = await acct('cashier', '1110');
  const safeId = await acct('office', '1130');
  await journal(orgId, '2025-12-01', [['1110', storeId, '100000.00', '0'], ['3900', storeId, '0', '100000.00']]);
  await journal(orgId, '2025-12-01', [['1130', storeId, '100000.00', '0'], ['3900', storeId, '0', '100000.00']]);
  for (const [v1Id, v2Id] of [['V1ANNA', annaId], ['V1BEN', benId], ['loginAnna', annaId], ['loginBen', benId]] as const) {
    await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, 'person', '', ${v1Id}, ${v2Id}, ${adminId})`;
  }
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, status, credit_terms_days, created_by) values (${orgId}, 'Test Meat Co', 'active', 30, ${adminId}) returning id`;
  await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, 'supplier', '', 'SUP-A', ${sup!.id}, ${adminId})`;
  return { orgId, storeId, v1Store, adminId, annaId, benId, tillId, safeId };
}
export type World = Awaited<ReturnType<typeof world>>;

export type Line = [code: string, storeId: string, debit: string, credit: string, partyType?: string, partyId?: string];
export async function journal(orgId: string, date: string, lines: Line[]) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} and ${date} between starts_on and ends_on`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${orgId}, ${date}, ${period!.id}, 'opening_balance', ${uid('open')}, 'draft') returning id`;
    for (const [i, [code, storeId, debit, credit, partyType, partyId]] of lines.entries()) {
      const [a] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id) values (${e!.id}, ${i + 1}, ${a!.id}, ${storeId}, ${debit}, ${credit}, ${partyType ?? null}, ${partyId ?? null})`;
    }
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

export const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
export const as = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withOrgPrincipal(w.orgId, fn);

/** A v1 cash request: closed, released from the office, ₱120 returned to the till the same day unless told otherwise. */
export const request = (w: World, id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/${w.v1Store}/cashRequests/${id}`,
  data: {
    id, storeId: w.v1Store, dayKey: D5, requestDate: 1, requestedAmount: 500, releasedAmount: 500, status: 'closed', purpose: 'Market run',
    requesterUid: 'loginAnna', requesterName: 'Test Anna', releaseSource: 'office', returnAmount: 120, returnTarget: 'cashier', returnedDayKey: over['dayKey'] ?? D5,
    varianceAmount: 0, decisionLocked: true, ...over,
  },
});

const indexRows = (docs: V1Doc[], path: string): V1Doc[] =>
  docs.filter((d) => d.path.includes('/payments/')).map((d) => ({ path: `${path}/${d.path.split('/').pop()}`, data: { supplierId: d.path.split('/')[3], dayKey: d.data['dayKey'] } }));
export const lister = (docs: V1Doc[]) => ({
  list: async () => [],
  sampleFieldType: async () => 'string' as const,
  listByField: async (path: string, field: string, from: string, to: string) => (path.endsWith('/paymentsIndex') ? indexRows(docs, path) : docs).filter((d) => d.path.startsWith(`${path}/`) && String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'));
const photos: V1PhotoReader = { read: async () => ({ ok: true, bytes: JPEG }) };
export const ports = (docs: V1Doc[]) => livePorts({ lister: lister(docs), lastDay: async () => null, ctx: { photos } });
export const verifyOldBills = (w: World) => as(w, (tx) => setVerifyOldBills(tx, admin(w), true));

export const receipt = (w: World, id: string, day: string, total: number): V1Doc => ({
  path: `stores/${w.v1Store}/receipts/${id}`,
  data: { supplierId: 'SUP-A', receiptNo: `INV-${id}`, receiptDate: day, totalAmount: total, status: 'verified', receiptPhotoUrl: 'gs://v1/r.jpg' },
});
export const expense = (w: World, id: string, day: string, receiptId: string, amount: number, payments: Record<string, unknown>[]): V1Doc => ({
  path: `stores/${w.v1Store}/expenses/${id}`,
  data: { dayKey: day, totalAmount: amount, receiptId, supplierId: 'SUP-A', expenseEntryGroup: 'COGS', category: 'Meat', particulars: 'Pork belly', payments, status: 'posted' },
});
export const supplierPayment = (w: World, id: string, day: string, amount: number, apId: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/${w.v1Store}/suppliers/SUP-A/payments/${id}`,
  data: { dayKey: day, amount, allocations: [{ apId, amountApplied: amount }], method: 'cash', ...over },
});
export const advance = (w: World, id: string, day: string, amount: number, requestId: string): V1Doc => ({
  path: `stores/${w.v1Store}/salaryAdvances/${id}`,
  data: { id, staffId: 'V1BEN', staffName: 'Test Ben', txType: 'salary_advance', dayKey: day, totalAmount: amount, payments: [{ method: 'cash', amount, accountId: 'staff', cashRequestId: requestId }], reason: 'Test medicine' },
});
export const input = (w: World, kinds: string[], to = '2026-01-31') => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-01-01', to });
export const replay = (w: World, docs: V1Doc[], kinds: string[], to?: string) => replayRun(input(w, kinds, to), ports(docs));
export const wipe = (w: World, docs: V1Doc[], kinds: string[], to?: string) => wipeReplay(input(w, kinds, to), ports(docs));
export const match = (w: World, kinds: string[], to = '2026-01-31') => as(w, (tx) => loadMatch(tx, admin(w), { from: '2026-01-01', to, kinds }));

export const linkOf = async (w: World, id: string) =>
  (await sql<{ kind: string; state: string; reason: string | null; v2_id: string | null }[]>`select kind, state, reason, v2_id from v1_replay_links where org_id = ${w.orgId} and v1_path like ${`%/${id}`}`)[0];

export const balanceOfAccount = async (id: string) =>
  Number((await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as n from journal_lines l join money_accounts m on m.id = ${id} join accounts a on a.id = l.account_id and a.code = m.gl_account_code join journal_entries e on e.id = l.entry_id where l.store_id = m.store_id and e.org_id = m.org_id and e.status <> 'draft'`)[0]!.n);
/** What a request's float still holds on 1120. */
export const floatOf = async (w: World, requestId: string) =>
  Number((await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as n from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.org_id = ${w.orgId} and e.status <> 'draft' and a.code = '1120' and l.party_id = ${requestId}`)[0]!.n);
export const total1120 = async (w: World) =>
  Number((await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as n from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.org_id = ${w.orgId} and e.status <> 'draft' and a.code = '1120'`)[0]!.n);
export const entriesOf = async (requestId: string) =>
  (await sql<{ source_type: string; d: string; debit: string; code: string }[]>`select e.source_type, e.entry_date::text as d, l.debit::text, a.code from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
    where e.source_id = ${requestId} and e.status = 'posted' and e.reversal_of_entry_id is null and l.debit > 0 order by e.source_type`).map((r) => [r.source_type, r.d, r.code, Number(r.debit)]);
export const countRequests = async (w: World) => Number((await sql<{ n: string }[]>`select count(*)::text as n from cash_requests where org_id = ${w.orgId}`)[0]!.n);
export const requestRow = async (id: string) =>
  (await sql<{ status: string; requested_for: string; requested_amount: string; approved_amount: string | null; requested_on: string; decided_on: string | null; released_on: string | null }[]>`
    select status, requested_for, requested_amount::text, approved_amount::text, requested_on::text, decided_on::text, released_on::text from cash_requests where id = ${id}`)[0]!;
/** A sales day link carrying v1's cash request figures, for the day's cross-check. */
export async function salesDayCheck(w: World, day: string, checks: Record<string, number>, kinds: string[] = ['cash_request']) {
  const [run] = await sql<{ id: string }[]>`select id from v1_replay_runs where org_id = ${w.orgId} limit 1`;
  await sql`delete from v1_replay_links where org_id = ${w.orgId} and kind = 'sales_day' and business_date = ${day}`;
  await sql`insert into v1_replay_links (org_id, run_id, kind, v1_path, v1_hash, state, v2_table, v2_id, store_id, business_date, v1_checks)
    values (${w.orgId}, ${run!.id}, 'sales_day', ${`stores/${w.v1Store}/salesDays/${day}`}, 'h', 'landed', 'sales_days', ${crypto.randomUUID()}, ${w.storeId}, ${day}, ${sql.json(checks)})`;
  return (await match(w, ['sales_day', ...kinds])).find((r) => r.kind === 'sales_day' && r.businessDate === day)!;
}
