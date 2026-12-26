/**
 * T-777 S7 - January's salary advances copied from v1, against real Postgres (TEST_DATABASE_URL). docs/tasks/777-wo-26-replay-salary-advances.md.
 * The v1 reader is injected: every v1 document, name and figure here is made up.
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal, type Tx } from '@shareat/db';
import { RefusalError } from '../../src/shared/refusal';
import { advanceOwedAndSuggested } from '../../src/payroll/deduction-agreements';
import { listSalaryAdvanceHistory, listStoreSalaryAdvances, recordSalaryAdvance, recordSalaryAdvanceRepayment, setSalaryAdvancePolicy } from '../../src/salary-advance';
import { money } from '@shareat/core/money';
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
