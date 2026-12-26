/**
 * T-777 S7 - January's salary advances copied from v1, against real Postgres (TEST_DATABASE_URL). docs/tasks/777-wo-26-replay-salary-advances.md.
 * The v1 reader is injected: every v1 document, name and figure here is made up.
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal, type Tx } from '@shareat/db';
import { RefusalError } from '../../src/shared/refusal';
import { compareAdvanceBalances, livePorts, loadMatch, replayRun, wipeReplay, type V1Doc } from '../../src/replay';
import { advanceOwedAndSuggested } from '../../src/payroll/deduction-agreements';
import { listSalaryAdvanceHistory, listStoreSalaryAdvances, recordSalaryAdvance, recordSalaryAdvanceRepayment, setSalaryAdvancePolicy } from '../../src/salary-advance';
import { money } from '@shareat/core/money';
import { reverseEntry } from '../../src/ledger/reverse-entry';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

/** Monday 5 January 2026, and the days after it. */
const D5 = '2026-01-05';
const D7 = '2026-01-07';
const D9 = '2026-01-09';

async function world() {
  const code = uid('t777s7');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2025-12-01', '2025-12-31', 'open'), (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const mkStore = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, ${name}, '2020-01-01') returning id`)[0]!.id;
  const storeId = await mkStore('Lipa');
  const person = async (name: string, role: string, endedOn: string | null = null) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    if (role === 'staff') {
      await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, ended_on, employment_status, created_by)
        values (${orgId}, ${p!.id}, ${storeId}, ${`SE-${Date.now()}${++seq}`}, '2025-01-01', ${endedOn}, ${endedOn ? 'resigned' : 'regular'}, ${p!.id})`;
    }
    return p!.id;
  };
  const adminId = await person('Test Admin', 'admin');
  const annaId = await person('Test Anna', 'staff');
  const benId = await person('Test Ben', 'staff');
  const goneId = await person('Test Gone', 'staff', D7);
  const v1Store = uid('V1');
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by) values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', ${v1Store}, ${adminId})`;
  const acct = async (custodian: string, gl: string) => (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = ${custodian} and gl_account_code = ${gl} and is_foundation`)[0]!.id;
  const tillId = await acct('cashier', '1110');
  const safeId = await acct('office', '1130');
  await journal(orgId, '2025-12-01', [['1110', storeId, '100000.00', '0', null, null], ['3900', storeId, '0', '100000.00', null, null]]);
  await journal(orgId, '2025-12-01', [['1130', storeId, '100000.00', '0', null, null], ['3900', storeId, '0', '100000.00', null, null]]);
  for (const [v1Id, v2Id] of [['V1ANNA', annaId], ['V1BEN', benId], ['V1GONE', goneId]] as const) {
    await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, 'person', '', ${v1Id}, ${v2Id}, ${adminId})`;
  }
  return { orgId, storeId, v1Store, adminId, annaId, benId, goneId, tillId, safeId };
}
type World = Awaited<ReturnType<typeof world>>;

type Line = [code: string, storeId: string, debit: string, credit: string, partyType: string | null, partyId: string | null];
/** A posted entry written straight to the ledger (opening figures). */
async function journal(orgId: string, date: string, lines: Line[]) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} and ${date} between starts_on and ends_on`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${orgId}, ${date}, ${period!.id}, 'opening_balance', ${uid('open')}, 'draft') returning id`;
    for (const [i, [code, storeId, debit, credit, partyType, partyId]] of lines.entries()) {
      const [a] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id) values (${e!.id}, ${i + 1}, ${a!.id}, ${storeId}, ${debit}, ${credit}, ${partyType}, ${partyId})`;
    }
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}
/** The 31 December opening on 1230, the way the cutover posts it. */
const openingBalance = (w: World, personId: string, amount: string) =>
  journal(w.orgId, '2025-12-31', [['1230', w.storeId, amount, '0', 'employee', personId], ['3900', w.storeId, '0', amount, null, null]]);

const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const as = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withOrgPrincipal(w.orgId, fn);
const owed1230 = async (w: World, personId: string) =>
  Number((await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as n from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where e.org_id = ${w.orgId} and e.status <> 'draft' and a.code = '1230' and l.party_id = ${personId}`)[0]!.n);
const linesOf = async (entryId: string) =>
  (await sql<{ code: string; debit: string; credit: string }[]>`select a.code, l.debit::text, l.credit::text from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = ${entryId} order by a.code, l.debit desc`)
    .map((l) => [l.code, Number(l.debit), Number(l.credit)]);
const entryDate = async (entryId: string) => (await sql<{ d: string }[]>`select entry_date::text as d from journal_entries where id = ${entryId}`)[0]!.d;
const recoveries = async (w: World) => Number((await sql<{ n: string }[]>`select count(*)::text as n from staff_deduction_recoveries where org_id = ${w.orgId}`)[0]!.n);

const give = (w: World, o: { person?: string; amount?: string; date?: string; override?: string } = {}) =>
  as(w, (tx) =>
    recordSalaryAdvance(
      tx,
      admin(w),
      { storeId: w.storeId, personId: o.person ?? w.annaId, amount: o.amount ?? '300.00', reason: 'Test medicine', moneyAccountId: w.tillId, requestId: crypto.randomUUID(), overrideReason: o.override ?? null },
      o.date ? { businessDate: o.date } : undefined,
    ),
  );
const payBack = (w: World, amount: string, date: string, person = w.annaId, requestId: string = crypto.randomUUID()) =>
  as(w, (tx) => recordSalaryAdvanceRepayment(tx, admin(w), { storeId: w.storeId, personId: person, amount, moneyAccountId: w.safeId, requestId }, { businessDate: date, coverUnagreed: true }));
const owedSuggested = (w: World, on: string) => as(w, (tx) => advanceOwedAndSuggested(tx, w.orgId, w.annaId, money('100000.00'), on));

describe('T-777 S7: the date option of the two writers', () => {
  it('recordSalaryAdvance uses the given day for the entry, the agreement, the weekday rule, the history and the store list', async () => {
    const w = await world();
    await as(w, (tx) => setSalaryAdvancePolicy(tx, admin(w), { storeId: w.storeId, maxPerAdvance: '', maxOwed: '', allowedWeekdays: [1] }));
    const r = await give(w, { date: D5 }); // a Monday, so no override is needed whatever day the test runs
    expect(r.overridden).toEqual([]);
    expect(await entryDate(r.entryId)).toBe(D5);
    const [agreement] = await sql<{ signed: string; notice: string }[]>`select signed_on::text as signed, notice_given_at::text as notice from staff_deduction_agreements where id = ${r.agreementId}`;
    expect(agreement).toEqual({ signed: D5, notice: D5 });
    const history = await as(w, (tx) => listSalaryAdvanceHistory(tx, admin(w), { personId: w.annaId, storeId: w.storeId }));
    expect(history.rows.map((x) => [x.kind, x.date])).toEqual([['advance', D5]]);
    expect((await as(w, (tx) => listStoreSalaryAdvances(tx, admin(w), w.storeId))).map((x) => x.entryDate)).toEqual([D5]);
    await expect(give(w, { date: D7 })).rejects.toThrow(/only given on Monday|override reason/);
  });

  it('somebody whose employment ended on or after the day is accepted; before it, refused', async () => {
    const w = await world();
    await expect(give(w, { person: w.goneId, date: D7 })).resolves.toBeTruthy();
    await expect(give(w, { person: w.goneId, date: D9 })).rejects.toBeInstanceOf(RefusalError);
    await expect(give(w, { person: w.goneId })).rejects.toBeInstanceOf(RefusalError);
  });

  it('coverUnagreed: the opening balance is paid first (no recovery row), then the advance', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    await give(w, { date: D5 });
    const r = await payBack(w, '600.00', D7);
    expect(await entryDate(r.entryId)).toBe(D7);
    expect(await linesOf(r.entryId)).toEqual([['1130', 600, 0], ['1230', 0, 600]]);
    const rows = await sql<{ amount: string }[]>`select amount::text from staff_deduction_recoveries where org_id = ${w.orgId}`;
    expect(rows.map((x) => Number(x.amount))).toEqual([100]);
    expect(await owed1230(w, w.annaId)).toBe(200);
    expect((await owedSuggested(w, D7)).owed).toBe('200.00');
  });

  it('coverUnagreed: an opening balance alone is repaid; more than what is owed is refused and posts nothing; a re-sent request is answered, other figures refused', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    const id = crypto.randomUUID();
    await expect(payBack(w, '500.01', D7)).rejects.toMatchObject({ userMessage: expect.stringMatching(/^salary advance not replayed yet.*500\.01.*500\.00/) });
    expect(await owed1230(w, w.annaId)).toBe(500);
    const r = await payBack(w, '200.00', D7, w.annaId, id);
    expect(await recoveries(w)).toBe(0);
    expect(await payBack(w, '200.00', D7, w.annaId, id)).toEqual({ entryId: r.entryId, replayed: true });
    await expect(payBack(w, '201.00', D7, w.annaId, id)).rejects.toBeInstanceOf(RefusalError);
    await expect(payBack(w, '200.00', D7, w.benId, id)).rejects.toBeInstanceOf(RefusalError);
    await expect(payBack(w, '200.00', D9, w.annaId, id)).rejects.toBeInstanceOf(RefusalError);
    expect(await owed1230(w, w.annaId)).toBe(300);
  });

  it('without opts the live repayment still only takes what is on advances', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    await expect(
      as(w, (tx) => recordSalaryAdvanceRepayment(tx, admin(w), { storeId: w.storeId, personId: w.annaId, amount: '1.00', moneyAccountId: w.safeId, requestId: crypto.randomUUID() })),
    ).rejects.toThrow(/more than owed/);
  });
});

// ---- the replay ---------------------------------------------------------------------------------------------------------------------

const doc = (w: World, id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/${w.v1Store}/salaryAdvances/${id}`,
  data: { id, storeId: w.v1Store, staffId: 'V1ANNA', staffName: 'Test Anna', txType: 'salary_advance', dayKey: D5, txDate: 1, totalAmount: 300, payments: [{ method: 'cash', amount: 300 }], reason: 'Test medicine', ...over },
});
const advanceDoc = (w: World, id: string, amount = 300, over: Record<string, unknown> = {}) => doc(w, id, { totalAmount: amount, payments: [{ method: 'cash', amount }], ...over });
const repayDoc = (w: World, id: string, amount: number, over: Record<string, unknown> = {}) =>
  doc(w, id, { txType: 'repayment', dayKey: D7, totalAmount: amount, payments: [{ method: 'cash', amount, accountId: 'office' }], reason: null, ...over });
const chargeDoc = (w: World, id: string, amount: number, over: Record<string, unknown> = {}) =>
  doc(w, id, { txType: 'charge', totalAmount: amount, payments: [], reason: 'Food wastage test', chargeCounterAccountId: 'income__charge_recovery', ...over });

const lister = (docs: V1Doc[]) => ({
  list: async () => [],
  sampleFieldType: async () => 'string' as const,
  listByField: async (path: string, field: string, from: string, to: string) => docs.filter((d) => d.path.startsWith(`${path}/`) && String(d.data[field]) >= from && String(d.data[field]) <= to),
  listGroup: async () => [],
});
const BOTH = ['advance', 'advance_repayment'];
const input = (w: World, kinds: string[]) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-01-01', to: '2026-01-31' });
const ports = (docs: V1Doc[]) => livePorts({ lister: lister(docs), lastDay: async () => null });
const replay = (w: World, docs: V1Doc[], kinds = BOTH) => replayRun(input(w, kinds), ports(docs));
const wipe = (w: World, docs: V1Doc[], kinds = BOTH) => wipeReplay(input(w, kinds), ports(docs));
const linkOf = async (w: World, id: string) =>
  (await sql<{ kind: string; state: string; reason: string | null; v2_table: string | null; v2_id: string | null }[]>`select kind, state, reason, v2_table, v2_id from v1_replay_links where org_id = ${w.orgId} and v1_path like ${`%/salaryAdvances/${id}`}`)[0];
const matchOf = (w: World, kinds = BOTH) => as(w, (tx) => loadMatch(tx, admin(w), { from: '2026-01-01', to: '2026-01-31', kinds }));
const count = async (w: World, table: 'salary_advances' | 'journal_entries' | 'v1_replay_links') =>
  Number((await sql.unsafe<{ n: string }[]>(`select count(*)::text as n from ${table} where org_id = '${w.orgId}'`))[0]!.n);
const balanceOfAccount = async (id: string) =>
  Number((await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as n from journal_lines l join money_accounts m on m.id = ${id} join accounts a on a.id = l.account_id and a.code = m.gl_account_code join journal_entries e on e.id = l.entry_id where l.store_id = m.store_id and e.org_id = m.org_id and e.status <> 'draft'`)[0]!.n);
const advanceRow = async (id: string) =>
  (await sql<{ status: string; reason: string; request_id: string; journal_entry_id: string }[]>`select status, reason, request_id, journal_entry_id from salary_advances where id = ${id}`)[0]!;
/** A sales day link carrying v1's "advances paid from the till", for the day's cross-check. */
async function salesDayCheck(w: World, day: string, amount: number) {
  const [run] = await sql<{ id: string }[]>`select id from v1_replay_runs where org_id = ${w.orgId} limit 1`;
  await sql`insert into v1_replay_links (org_id, run_id, kind, v1_path, v1_hash, state, v2_table, v2_id, store_id, business_date, v1_checks)
    values (${w.orgId}, ${run!.id}, 'sales_day', ${`stores/${w.v1Store}/salesDays/${day}`}, 'h', 'landed', 'sales_days', ${crypto.randomUUID()}, ${w.storeId}, ${day}, ${sql.json({ 'less.salaryAdvanceCashier': amount })})`;
  return (await matchOf(w, ['sales_day', 'advance'])).find((r) => r.kind === 'sales_day' && r.businessDate === day)!;
}

describe('T-777 S7: the advance kind', () => {
  it('a till advance on a past day: entry, agreement and history carry that day, the till falls, the sales-day check matches', async () => {
    const w = await world();
    const before = await balanceOfAccount(w.tillId);
    const r = await replay(w, [advanceDoc(w, 'A1', 300, { reason: 'Meds' })], ['advance']);
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const link = (await linkOf(w, 'A1'))!;
    expect(link).toMatchObject({ kind: 'advance', state: 'landed', v2_table: 'salary_advances' });
    const row = await advanceRow(link.v2_id!);
    expect(row.reason).toBe('Old system: Meds');
    expect(await entryDate(row.journal_entry_id)).toBe(D5);
    expect(await linesOf(row.journal_entry_id)).toEqual([['1110', 0, 300], ['1230', 300, 0]]);
    const [agreement] = await sql<{ signed: string }[]>`select signed_on::text as signed from staff_deduction_agreements where org_id = ${w.orgId}`;
    expect(agreement!.signed).toBe(D5);
    const history = await as(w, (tx) => listSalaryAdvanceHistory(tx, admin(w), { personId: w.annaId, storeId: w.storeId }));
    expect(history.rows.map((x) => x.date)).toEqual([D5]);
    expect(await balanceOfAccount(w.tillId)).toBe(before - 300);
    expect((await matchOf(w, ['advance']))[0]).toMatchObject({ state: 'green', v1Count: 1, v2Count: 1, v2Amount: '300.00' });
    expect((await salesDayCheck(w, D5, 300)).mismatches).toEqual([]);
  });

  it('a weekday rule and limits at the store do not stop it, and the override is audited', async () => {
    const w = await world();
    await as(w, (tx) => setSalaryAdvancePolicy(tx, admin(w), { storeId: w.storeId, maxPerAdvance: '10.00', maxOwed: '10.00', allowedWeekdays: [3] }));
    const r = await replay(w, [advanceDoc(w, 'A1')], ['advance']);
    expect(r.counts).toMatchObject({ landed: 1, refused: 0 });
    const audits = await sql<{ after: { reason: string } }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'salary_advance.override'`;
    expect(audits.map((a) => a.after.reason)).toEqual(['Already paid in the old system']);
  });

  it('a charge is one entry Dr 1230 / Cr 7310 with no agreement', async () => {
    const w = await world();
    await replay(w, [chargeDoc(w, 'C1', 120)], ['advance']);
    const link = (await linkOf(w, 'C1'))!;
    expect(link).toMatchObject({ state: 'landed', v2_table: 'journal_entries' });
    expect(await linesOf(link.v2_id!)).toEqual([['1230', 120, 0], ['7310', 0, 120]]);
    expect(await entryDate(link.v2_id!)).toBe(D5);
    expect((await sql`select source_type from journal_entries where id = ${link.v2_id!}`)[0]).toEqual({ source_type: 'salary_advance_charge' });
    expect(await count(w, 'salary_advances')).toBe(0);
    expect((await sql`select 1 from staff_deduction_agreements where org_id = ${w.orgId}`).length).toBe(0);
    expect((await matchOf(w, ['advance']))[0]).toMatchObject({ state: 'green', v2Amount: '120.00' });
  });

  it('voided, float-funded, unknown field, unlinked person, two payments, other charge account, initial balance, unknown type: the right state, nothing posted', async () => {
    const w = await world();
    const entries = await count(w, 'journal_entries');
    const docs = [
      advanceDoc(w, 'VOID', 300, { voided: true }),
      advanceDoc(w, 'FLOAT', 300, { cashRequestId: 'CR-1', payments: [{ method: 'cash', amount: 300, accountId: 'staff', cashRequestId: 'CR-1' }] }),
      advanceDoc(w, 'ODD', 300, { mystery: 'x' }),
      advanceDoc(w, 'WHO', 300, { staffId: 'V1NOBODY' }),
      advanceDoc(w, 'TWO', 300, { payments: [{ method: 'cash', amount: 100 }, { method: 'cash', amount: 200 }] }),
      chargeDoc(w, 'OTHER', 50, { chargeCounterAccountId: 'equity__opening_balance' }),
      chargeDoc(w, 'INIT', 50, { reason: 'Initial balance of the old sheet' }),
      advanceDoc(w, 'LOAN', 300, { txType: 'loan' }),
    ];
    const r = await replay(w, docs, ['advance']);
    expect(r.counts).toMatchObject({ landed: 0, refused: 8, errors: 0 });
    const reason = async (id: string) => (await linkOf(w, id))!.reason;
    expect(await reason('VOID')).toMatch(/^voided in v1/);
    expect(await reason('FLOAT')).toMatch(/^cash request not replayed yet/);
    expect(await reason('ODD')).toBe('unknown v1 field mystery');
    expect(await reason('WHO')).toBe('staff not linked: v1 staff V1NOBODY has no v2 person');
    expect(await reason('TWO')).toMatch(/2 payments/);
    expect(await reason('OTHER')).toContain('equity__opening_balance');
    expect(await reason('INIT')).toMatch(/^the opening balance already holds it/);
    expect(await reason('LOAN')).toBe('unknown v1 transaction type "loan"');
    expect(await count(w, 'journal_entries')).toBe(entries);
    expect((await matchOf(w, ['advance']))[0]).toMatchObject({ state: 'red', refused: 5, expected: 2, waiting: ['cash_request'] });
  });

  it('run twice nothing doubles; a wipe and a run again give the same totals under new ids', async () => {
    const w = await world();
    const docs = [advanceDoc(w, 'A1'), chargeDoc(w, 'C1', 120)];
    await replay(w, docs, ['advance']);
    const first = [(await linkOf(w, 'A1'))!.v2_id!, (await linkOf(w, 'C1'))!.v2_id!];
    const totals = await matchOf(w, ['advance']);
    expect((await replay(w, docs, ['advance'])).counts).toMatchObject({ landed: 0, alreadyLanded: 2 });
    expect(await count(w, 'salary_advances')).toBe(1);
    expect(await owed1230(w, w.annaId)).toBe(420);

    expect((await wipe(w, docs, ['advance'])).counts).toMatchObject({ wiped: 2, errors: 0 });
    expect(await owed1230(w, w.annaId)).toBe(0);
    expect((await replay(w, docs, ['advance'])).counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
    const second = [(await linkOf(w, 'A1'))!.v2_id!, (await linkOf(w, 'C1'))!.v2_id!];
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(await matchOf(w, ['advance'])).toEqual(totals);
    expect(await owed1230(w, w.annaId)).toBe(420);
  });

  it('a changed v1 figure whose link was lost is refused "changed in v1", never paid twice', async () => {
    const w = await world();
    await replay(w, [advanceDoc(w, 'A1'), chargeDoc(w, 'C1', 120)], ['advance']);
    await sql`delete from v1_replay_links where org_id = ${w.orgId}`;
    await replay(w, [advanceDoc(w, 'A1', 301), chargeDoc(w, 'C1', 121)], ['advance']);
    expect((await linkOf(w, 'A1'))!.reason).toMatch(/^changed in v1/);
    expect((await linkOf(w, 'C1'))!.reason).toMatch(/^changed in v1/);
    expect(await owed1230(w, w.annaId)).toBe(420);
  });
});

describe('T-777 S7: the advance_repayment kind', () => {
  it('a person who only has an opening balance repays: lands, no recovery row, the balance falls and the safe rises', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    const before = await balanceOfAccount(w.safeId);
    const r = await replay(w, [repayDoc(w, 'R1', 200)]);
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const link = (await linkOf(w, 'R1'))!;
    expect(link).toMatchObject({ kind: 'advance_repayment', v2_table: 'journal_entries' });
    expect(await entryDate(link.v2_id!)).toBe(D7);
    expect(await linesOf(link.v2_id!)).toEqual([['1130', 200, 0], ['1230', 0, 200]]);
    expect(await recoveries(w)).toBe(0);
    expect(await owed1230(w, w.annaId)).toBe(300);
    expect(await balanceOfAccount(w.safeId)).toBe(before + 200);
    expect((await matchOf(w, ['advance_repayment']))[0]).toMatchObject({ state: 'green', v2Count: 1, v2Amount: '200.00' });
  });

  it('opening 500, advance 300, repayment 600: 500 from the opening, 100 on the advance, 200 left and suggested', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    await replay(w, [repayDoc(w, 'R1', 600), advanceDoc(w, 'A1')]);
    const rows = await sql<{ amount: string }[]>`select amount::text from staff_deduction_recoveries where org_id = ${w.orgId}`;
    expect(rows.map((x) => Number(x.amount))).toEqual([100]);
    expect(await owed1230(w, w.annaId)).toBe(200);
    expect((await owedSuggested(w, D7)).owed).toBe('200.00');
  });

  it('a charge, then a repayment that clears both: 1230 is exactly zero', async () => {
    const w = await world();
    const r = await replay(w, [advanceDoc(w, 'A1'), chargeDoc(w, 'C1', 120.5), repayDoc(w, 'R1', 420.5)]);
    expect(r.counts).toMatchObject({ landed: 3, refused: 0, errors: 0 });
    expect(await owed1230(w, w.annaId)).toBe(0);
  });

  it('a repayment above what is owed waits (amber), posts nothing, and lands once the advance is there', async () => {
    const w = await world();
    const docs = [advanceDoc(w, 'A1'), repayDoc(w, 'R1', 300)];
    const early = await replay(w, docs, ['advance_repayment']);
    expect(early.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    expect((await linkOf(w, 'R1'))!.reason).toBe('salary advance not replayed yet: v1 took ₱300.00 back, but v2 shows only ₱0.00 owed');
    expect(await count(w, 'salary_advances')).toBe(0);
    expect(await owed1230(w, w.annaId)).toBe(0);
    expect((await matchOf(w, ['advance_repayment']))[0]).toMatchObject({ state: 'amber', waiting: ['advance'], refused: 0, v1Count: 0 });
    expect((await replay(w, docs)).counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
    expect(await owed1230(w, w.annaId)).toBe(0);
  });

  it('an advance and its repayment on the same day', async () => {
    const w = await world();
    const r = await replay(w, [advanceDoc(w, 'A1'), repayDoc(w, 'R1', 300, { dayKey: D5 })]);
    expect(r.counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
    expect(await owed1230(w, w.annaId)).toBe(0);
  });

  it('voided, float, unknown field, unlinked person, two payments: the right state, nothing posted', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '900.00');
    const entries = await count(w, 'journal_entries');
    const r = await replay(
      w,
      [
        repayDoc(w, 'VOID', 100, { voided: true }),
        repayDoc(w, 'FLOAT', 100, { cashRequestId: 'CR-1' }),
        repayDoc(w, 'ODD', 100, { mystery: 'x' }),
        repayDoc(w, 'WHO', 100, { staffId: 'V1NOBODY' }),
        repayDoc(w, 'TWO', 100, { payments: [{ method: 'cash', amount: 50 }, { method: 'cash', amount: 50 }] }),
      ],
      ['advance_repayment'],
    );
    expect(r.counts).toMatchObject({ landed: 0, refused: 5, errors: 0 });
    expect((await linkOf(w, 'VOID'))!.reason).toMatch(/^voided in v1/);
    expect((await linkOf(w, 'FLOAT'))!.reason).toMatch(/^cash request not replayed yet/);
    expect((await linkOf(w, 'ODD'))!.reason).toBe('unknown v1 field mystery');
    expect((await linkOf(w, 'WHO'))!.reason).toMatch(/V1NOBODY/);
    expect((await linkOf(w, 'TWO'))!.reason).toMatch(/2 payments/);
    expect(await count(w, 'journal_entries')).toBe(entries);
  });

  it('run twice nothing doubles; wiping both and running again gives the same totals under new ids', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    const docs = [advanceDoc(w, 'A1'), repayDoc(w, 'R1', 600)];
    await replay(w, docs);
    const ids = async () => [(await linkOf(w, 'A1'))!.v2_id!, (await linkOf(w, 'R1'))!.v2_id!];
    const first = await ids();
    const totals = await matchOf(w);
    expect((await replay(w, docs)).counts).toMatchObject({ landed: 0, alreadyLanded: 2 });
    expect(await owed1230(w, w.annaId)).toBe(200);

    expect((await wipe(w, docs)).counts).toMatchObject({ wiped: 2, errors: 0 });
    expect(await owed1230(w, w.annaId)).toBe(500);
    expect((await owedSuggested(w, D7)).owed).toBe('0.00');
    expect((await replay(w, docs)).counts).toMatchObject({ landed: 2, refused: 0, errors: 0 });
    const second = await ids();
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(await matchOf(w)).toEqual(totals);
    expect(await owed1230(w, w.annaId)).toBe(200);
  });

  it('wiping advances alone while a repayment stands is blocked, for the advance and for the charge', async () => {
    const w = await world();
    const docs = [advanceDoc(w, 'A1'), chargeDoc(w, 'C1', 120), repayDoc(w, 'R1', 420)];
    await replay(w, docs);
    const r = await wipe(w, docs, ['advance']);
    expect(r.counts).toMatchObject({ wiped: 0, errors: 2 });
    expect(r.counts.errorNotes.join(' | ')).toMatch(/already been taken back/);
    expect(r.counts.errorNotes.join(' | ')).toMatch(/charge has already been paid back/);
    expect(await count(w, 'v1_replay_links')).toBe(3);
  });

  it('a repayment a person reversed is left alone', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    const docs = [repayDoc(w, 'R1', 200)];
    await replay(w, docs);
    const id = (await linkOf(w, 'R1'))!.v2_id!;
    await as(w, (tx) => reverseEntry(tx, { entryId: id, reason: 'Entered by mistake', reversedBy: w.adminId }));
    const r = await wipe(w, docs, ['advance_repayment']);
    expect(r.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(r.counts.errorNotes[0]).toMatch(/already reversed/);
  });
});

describe('T-777 S7: the balance check', () => {
  const check = (w: World, docs: V1Doc[], on = '2026-01-31') => as(w, (tx) => compareAdvanceBalances(tx, w.orgId, { storeId: w.storeId, name: 'Lipa', v1StoreId: w.v1Store }, on, lister(docs)));

  it('agrees after a replay, counting the opening balance on both sides; a record still waiting shows the person and its count', async () => {
    const w = await world();
    await openingBalance(w, w.annaId, '500.00');
    const opened = advanceDoc(w, 'DEC', 500, { dayKey: '2025-12-15' });
    const docs = [opened, advanceDoc(w, 'A1'), chargeDoc(w, 'C1', 120), repayDoc(w, 'R1', 600), advanceDoc(w, 'B1', 50, { staffId: 'V1BEN', staffName: 'Test Ben' })];
    await replay(w, docs);
    expect(await check(w, docs)).toEqual({ agree: 2, differ: [] });

    const more = [...docs, advanceDoc(w, 'F1', 40, { cashRequestId: 'CR-1', payments: [{ method: 'cash', amount: 40, accountId: 'staff' }] })];
    await replay(w, more);
    expect(await check(w, more)).toEqual({ agree: 1, differ: [{ name: 'Test Anna', v1: '360.00', v2: '320.00', difference: '-40.00', open: 1 }] });
  });

  it('counts only up to the day, and names a v1 person who is not linked', async () => {
    const w = await world();
    const docs = [advanceDoc(w, 'N1', 70, { staffId: 'V1NOBODY', staffName: 'Test Nobody', dayKey: D7 })];
    expect(await check(w, docs, D5)).toEqual({ agree: 0, differ: [] });
    expect(await check(w, docs, D7)).toEqual({ agree: 0, differ: [{ name: 'Test Nobody', v1: '70.00', v2: '0.00', difference: '-70.00', open: 0 }] });
  });
});
