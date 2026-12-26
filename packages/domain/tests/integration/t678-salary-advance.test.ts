import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-678 - salary advance: cashier or manager pays cash to a colleague and records it in one go; payroll takes it back by the amount the manager types (R7).
 * Spec: C:\shareat\678-spec.md "Ian's answers, 5 Dec - FINAL RULINGS" R1-R7. Real Postgres on a scratch "_test" database.
 *
 * World: a store with a funded cashier till (1110), a Cashier (staff, `record_salary_advance` by position grant), a manager and an admin, and a worker on 540.00/day with two
 * verified days in the CURRENT month (an advance is signed today, and payroll recovers only agreements signed on or before the run's last day).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { randomUUID } from 'node:crypto';
import { seedStatutoryRates } from './_fixtures/statutory-rates';
import { agree, asOrgT519, chargeEntry } from './_fixtures/t519-agreements';
import { fundAccount } from './_fixtures/fund-account';
import { grantEverydayPositionAccess } from './_fixtures/staff-everyday-access';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, moneyAccountsRepo, remittanceRepo } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import {
  advanceBalanceOf,
  listSalaryAdvanceHistory,
  postPayRun,
  previewPayRun,
  recordSalaryAdvance,
  recordSalaryAdvanceRepayment,
  setPayRate,
  setSalaryAdvancePolicy,
  voidSalaryAdvance,
} from '@shareat/domain';
import { RefusalError } from '../../src/shared/refusal';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 8 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });
const TODAY = toBusinessDate();
const MONTH_START = `${TODAY.slice(0, 8)}01`;
const MONTH_END = (() => {
  const [y, m] = [Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7))];
  return `${TODAY.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
})();
const PERIOD = { periodStart: MONTH_START, periodEnd: MONTH_END };

async function fixture(hint: string) {
  const code = uid(`t678-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const storeId = s!.id;
  const [s2] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}2`)}, ${`Store ${hint} 2`}) returning id`;
  const store2Id = s2!.id;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, ${MONTH_START}, ${MONTH_END}, 'open')`;
  const [config] = await sql<{ id: string }[]>`
    insert into store_attendance_config (org_id, store_id, effective_from, required_hours_per_shift, overtime_multiplier, night_diff_multiplier, overtime_mode)
    values (${orgId}, ${storeId}, '2026-01-01', '9', '1.25', '1.10', 'multiplier') returning id`;
  const mk = async (name: string, role: string, stores: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const st of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${st})`;
    return p!.id;
  };
  const adminId = await mk('Admin', 'admin', [storeId, store2Id]);
  const managerId = await mk('Manager', 'manager', [storeId]);
  const cashierId = await mk('Cashier', 'staff', [storeId]);
  const workerId = await mk('Worker', 'staff', [storeId]);
  const plainId = await mk('Plain Staff', 'staff', [storeId]);
  const employ = async (personId: string) => {
    const [e] = await sql<{ id: string }[]>`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
      values (${orgId}, ${personId}, ${storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, '2026-01-01', 'regular', ${adminId}) returning id`;
    return e!.id;
  };
  const cashierEmp = await employ(cashierId);
  const workerEmp = await employ(workerId);
  const plainEmp = await employ(plainId);
  await grantEverydayPositionAccess(sql, { orgId, storeId, employmentId: cashierEmp, personId: cashierId, setBy: adminId, capabilities: ['record_salary_advance'] });
  await grantEverydayPositionAccess(sql, { orgId, storeId, employmentId: plainEmp, personId: plainId, setBy: adminId, capabilities: [] });
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  const [office] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and is_foundation`;
  await fundAccount(sql, { orgId, storeId, code: '1110', amount: '50000.00' });
  await fundAccount(sql, { orgId, storeId, code: '1130', amount: '10000000.00' });
  await seedStatutoryRates(orgId, actor(orgId, adminId), [storeId]);
  const f = {
    orgId, storeId, store2Id, configId: config!.id, adminId, managerId, cashierId, workerId, plainId, workerEmp,
    admin: actor(orgId, adminId), manager: actor(orgId, managerId), cashier: actor(orgId, cashierId), plain: actor(orgId, plainId),
    tillId: till!.id, officeId: office!.id,
  };
  await asOrgT519(orgId, (tx) => setPayRate(tx, f.admin, { employmentId: workerEmp, storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
  for (const d of [MONTH_START, `${MONTH_START.slice(0, 8)}02`]) {
    await sql`
      insert into attendance_days (org_id, store_id, person_id, employment_id, shift_day, attendance_config_id, anchor_mode, status, computed_minutes, is_half_day,
                                   pending_ot_minutes, night_diff_minutes, holiday_minutes, is_holiday, holiday_type)
      values (${orgId}, ${storeId}, ${workerId}, ${workerEmp}, ${d}, ${f.configId}, 'exact', 'verified', 540, false, 0, 0, 0, false, null)`;
  }
  return f;
}
type F = Awaited<ReturnType<typeof fixture>>;

const advance = (f: F, who: Actor, o: { amount?: string; person?: string; account?: string; requestId?: string; reason?: string; override?: string | null } = {}) =>
  asOrgT519(f.orgId, (tx) =>
    recordSalaryAdvance(tx, who, {
      storeId: f.storeId,
      personId: o.person ?? f.workerId,
      amount: o.amount ?? '1000.00',
      reason: o.reason ?? 'Medicine for a child',
      moneyAccountId: o.account ?? f.tillId,
      requestId: o.requestId ?? randomUUID(),
      overrideReason: o.override ?? null,
    }),
  );
const policy = (f: F, who: Actor, p: { max?: string; owed?: string; days?: number[] | null }) =>
  asOrgT519(f.orgId, (tx) => setSalaryAdvancePolicy(tx, who, { storeId: f.storeId, maxPerAdvance: p.max ?? '', maxOwed: p.owed ?? '', allowedWeekdays: p.days ?? null }));
const preview = (f: F, adv?: Record<string, string>) => asOrgT519(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...PERIOD, ...(adv ? { advanceAmounts: adv } : {}) }));
const post = (f: F, adv?: Record<string, string>) =>
  asOrgT519(f.orgId, (tx) => postPayRun(tx, f.admin, { storeId: f.storeId, ...PERIOD, moneyAccountId: f.officeId, ...(adv ? { advanceAmounts: adv } : {}) }));
const owed1230 = async (f: F, personId = f.workerId) =>
  (await sql<{ bal: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::text as bal from journal_lines l join journal_entries e on e.id = l.entry_id
    join accounts a on a.id = l.account_id where e.org_id = ${f.orgId} and a.code = '1230' and l.party_id = ${personId} and e.status <> 'draft'`)[0]!.bal;
const audit = (f: F, action: string) =>
  sql<{ store_id: string | null; before: unknown; after: Record<string, unknown> }[]>`select store_id, before, after from audit_log where org_id = ${f.orgId} and action = ${action} order by recorded_at`;
const userMessage = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as { userMessage?: string } | null)?.userMessage;
async function expectAuthRefusal(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected an authorization refusal, got success').not.toBeNull();
  expect(err, `expected AuthorizationError, got ${String((err as Error)?.message)}`).toBeInstanceOf(AuthorizationError);
}

afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-678 R1 - the payout posts exactly salary_advance.disbursement, in one go, with the agreement', () => {
  it('Dr 1230 (party = the colleague) / Cr 1110 the till, one advance row, one salary_advance agreement signed today, audited', async () => {
    const f = await fixture('post');
    const r = await advance(f, f.cashier, { amount: '1500.00' });
    expect(r.replayed).toBe(false);
    const lines = await sql<{ code: string; debit: string; credit: string; party_type: string | null; party_id: string | null; store_id: string }[]>`
      select a.code, l.debit::text, l.credit::text, l.party_type, l.party_id, l.store_id from journal_lines l join accounts a on a.id = l.account_id
      where l.entry_id = ${r.entryId} order by a.code`;
    expect(lines).toEqual([
      { code: '1110', debit: '0.00', credit: '1500.00', party_type: null, party_id: null, store_id: f.storeId },
      { code: '1230', debit: '1500.00', credit: '0.00', party_type: 'employee', party_id: f.workerId, store_id: f.storeId },
    ]);
    const [entry] = await sql<{ source_type: string; entry_date: string; status: string }[]>`select source_type, entry_date::text, status from journal_entries where id = ${r.entryId}`;
    expect(entry).toEqual({ source_type: 'salary_advance', entry_date: TODAY, status: 'posted' }); // server date, no backdating
    const [adv] = await sql<{ amount: string; reason: string; status: string; recorded_by: string; money_account_id: string }[]>`select amount::text, reason, status, recorded_by, money_account_id from salary_advances where id = ${r.advanceId}`;
    expect(adv).toEqual({ amount: '1500.00', reason: 'Medicine for a child', status: 'paid', recorded_by: f.cashierId, money_account_id: f.tillId });
    const ag = await sql<{ source_type: string; amount: string; per_payroll_limit: string; signed_on: string; status: string; source_entry_id: string }[]>`
      select source_type, amount::text, per_payroll_limit::text, signed_on::text, status, source_entry_id from staff_deduction_agreements where person_id = ${f.workerId}`;
    expect(ag).toEqual([{ source_type: 'salary_advance', amount: '1500.00', per_payroll_limit: '1500.00', signed_on: TODAY, status: 'active', source_entry_id: r.entryId }]);
    expect((await audit(f, 'salary_advance.recorded'))[0]!.after).toMatchObject({ personId: f.workerId, amount: '1500.00', entryId: r.entryId });
  });

  it('a double submit (same request id) pays once and answers the first advance', async () => {
    const f = await fixture('replay');
    const requestId = randomUUID();
    const a = await advance(f, f.cashier, { requestId, amount: '700.00' });
    const b = await advance(f, f.cashier, { requestId, amount: '700.00' });
    expect(b.replayed).toBe(true);
    expect(b.advanceId).toBe(a.advanceId);
    expect(await owed1230(f)).toBe('700.00');
    expect(Number((await sql<{ n: string }[]>`select count(*)::text as n from salary_advances where org_id = ${f.orgId}`)[0]!.n)).toBe(1);
  });

  it('the till payout lowers what the day expects the cashier to remit (row 145): the till balance and the day net movement both drop by exactly the payout', async () => {
    const f = await fixture('remit');
    const bal = (id: string) => asOrgT519(f.orgId, async (tx) => Number((await moneyAccountsRepo.balanceOf(tx, f.orgId, (await moneyAccountsRepo.getById(tx, f.orgId, id))!))));
    const before = await bal(f.tillId);
    await advance(f, f.cashier, { amount: '1234.00' });
    expect(before - (await bal(f.tillId))).toBe(1234);
    const moved = await asOrgT519(f.orgId, (tx) => remittanceRepo.cashierMovementByAccount(tx, f.orgId, f.storeId, [TODAY]));
    // WO-32: the drawer ended below zero, so it took in nothing to hand over; the day's net still shows the payout.
    expect(Number(moved.get(f.tillId))).toBe(0);
    const day = (await asOrgT519(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: TODAY }))).find((r) => r.businessDate === TODAY);
    expect(day).toMatchObject({ movement: '-1234.00', shortfall: '1234.00', owed: '0.00' });
  });
});

describe('T-678 R2 - who may, for whom, from which account', () => {
  it('without record_salary_advance a staff member is refused (authorization), and nothing posts', async () => {
    const f = await fixture('noauth');
    await expectAuthRefusal(advance(f, f.plain));
    expect(await owed1230(f)).toBe('0');
  });

  it('a cashier cannot record an advance for themself; an admin can (v1 rule), and the admin one still posts', async () => {
    const f = await fixture('self');
    expect(await userMessage(advance(f, f.cashier, { person: f.cashierId }))).toBe('You cannot record a salary advance for yourself. Ask a manager to do it.');
    expect(await owed1230(f, f.cashierId)).toBe('0');
    // the admin is not a staff of the store here: give them an employment, then they may pay themself
    await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
              values (${f.orgId}, ${f.adminId}, ${f.storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}`}, '2026-01-01', 'regular', ${f.adminId})`;
    await advance(f, f.admin, { person: f.adminId, amount: '300.00' });
    expect(await owed1230(f, f.adminId)).toBe('300.00');
  });

  it('a person who does not work at the store is refused', async () => {
    const f = await fixture('notstaff');
    expect(await userMessage(advance(f, f.admin, { person: f.managerId }))).toBe('That person does not work at this store, so a salary advance cannot be recorded for them here.');
  });

  it('a cashier may pay only from the cashier till; the office account needs manager rights (a manager may)', async () => {
    const f = await fixture('acct');
    expect(await userMessage(advance(f, f.cashier, { account: f.officeId }))).toBe('Only a manager can pay an advance from the office or a bank account. Pay it from the cashier till.');
    await advance(f, f.manager, { account: f.officeId, amount: '400.00' });
    expect(await owed1230(f)).toBe('400.00');
  });
});

describe('T-678 R3 - the store policy: limits, a manager may override with a reason, audited', () => {
  it('no policy saved = no limit (a large advance goes through)', async () => {
    const f = await fixture('nolimit');
    await advance(f, f.cashier, { amount: '30000.00' });
    expect(await owed1230(f)).toBe('30000.00');
  });

  it('over the per-advance limit: the cashier is refused with the limit named; a manager is refused without a reason, allowed WITH one, and it is audited as salary_advance.override', async () => {
    const f = await fixture('over');
    await policy(f, f.admin, { max: '500.00' });
    expect(await userMessage(advance(f, f.cashier, { amount: '600.00' }))).toMatch(/This advance is not allowed: one advance is limited to .*500\.00 at this store\. Ask a manager\./);
    expect(await owed1230(f)).toBe('0');
    expect(await userMessage(advance(f, f.manager, { amount: '600.00' }))).toMatch(/To go ahead anyway, write why/);
    const ok = await advance(f, f.manager, { amount: '600.00', override: 'Emergency hospital bill' });
    expect(ok.overridden).toHaveLength(1);
    expect(await owed1230(f)).toBe('600.00');
    const rows = await audit(f, 'salary_advance.override');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toMatchObject({ amount: '600.00', reason: 'Emergency hospital bill', asAdmin: false });
    // an admin passes too, and it is audited too (v1 let an admin through in silence)
    await advance(f, f.admin, { amount: '700.00', override: 'Owner decision, family emergency' });
    const rows2 = await audit(f, 'salary_advance.override');
    expect(rows2).toHaveLength(2);
    expect(rows2[1]!.after).toMatchObject({ asAdmin: true });
  });

  it('the owed limit counts ALL of the person\'s 1230, not only advances', async () => {
    const f = await fixture('owedall');
    // a till shortage already on 1230 (not an advance)
    const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${f.orgId}`;
    const [adv1230] = await sql<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = '1230'`;
    const [cash] = await sql<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = '1130'`;
    await sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${f.orgId}, ${TODAY}, ${period!.id}, 'tillcountshortage', ${uid('c')}, 'draft') returning id`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id) values (${e!.id}, 1, ${adv1230!.id}, ${f.storeId}, '800.00', '0', 'employee', ${f.workerId})`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${cash!.id}, ${f.storeId}, '0', '800.00')`;
      await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
    });
    await policy(f, f.admin, { owed: '1000.00' });
    expect(await userMessage(advance(f, f.cashier, { amount: '300.00' }))).toMatch(/a person may owe the store at most .*1,000\.00 in total \(what they already owe counts\)/);
    await advance(f, f.cashier, { amount: '200.00' }); // 800 + 200 = 1000 is at the limit, allowed
  });

  it('a weekday outside the allowed days is refused; today allowed is fine', async () => {
    const f = await fixture('days');
    const today = new Date(`${TODAY}T00:00:00Z`).getUTCDay();
    await policy(f, f.admin, { days: [(today + 1) % 7] });
    expect(await userMessage(advance(f, f.cashier))).toMatch(/advances are only given on /);
    await policy(f, f.admin, { days: [today] });
    await advance(f, f.cashier);
    expect(await owed1230(f)).toBe('1000.00');
  });

  it('concurrent advances cannot both pass the owed cap (the person row lock): of two 600 advances under a 1,000 cap exactly one posts', async () => {
    const f = await fixture('race');
    await policy(f, f.admin, { owed: '1000.00' });
    const results = await Promise.allSettled([advance(f, f.cashier, { amount: '600.00' }), advance(f, f.cashier, { amount: '600.00' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await owed1230(f)).toBe('600.00');
  });

  it('a policy change is audited with before and after; only manage_store_settings may set it', async () => {
    const f = await fixture('policy');
    await policy(f, f.admin, { max: '500.00', owed: '2000.00', days: [1, 2] });
    await policy(f, f.admin, { max: '800.00' });
    const rows = await audit(f, 'salary_advance_policy.set');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.before).toBeNull();
    expect(rows[0]!.after).toMatchObject({ maxPerAdvance: '500.00', maxOwed: '2000.00', allowedWeekdays: [1, 2] });
    expect(rows[1]!.before).toMatchObject({ maxPerAdvance: '500.00', maxOwed: '2000.00', allowedWeekdays: [1, 2] });
    expect(rows[1]!.after).toMatchObject({ maxPerAdvance: '800.00', maxOwed: null, allowedWeekdays: null });
    await expectAuthRefusal(policy(f, f.cashier, { max: '99999.00' }));
    expect(await userMessage(policy(f, f.admin, { max: '-5' }))).toBeTruthy();
  });
});

describe('T-678 R4 - void: only before anything was recovered, posts the reversal, closes the agreement', () => {
  it('a manager voids a fresh advance: reversal entry, advance voided, agreement cancelled, 1230 back to zero, nothing taken at payroll', async () => {
    const f = await fixture('void');
    const r = await advance(f, f.cashier, { amount: '900.00' });
    expect(await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.cashier, { advanceId: r.advanceId, reason: 'Entered by mistake' })))).toBe('That advance could not be found.'); // L9: no right answers like a missing id
    const v = await asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: r.advanceId, reason: 'Entered by mistake' }));
    expect(v.reversalEntryId).toBeTruthy();
    expect(await owed1230(f)).toBe('0.00');
    const [row] = await sql<{ status: string; void_reason: string }[]>`select status, void_reason from salary_advances where id = ${r.advanceId}`;
    expect(row).toEqual({ status: 'voided', void_reason: 'Entered by mistake' });
    expect((await sql<{ status: string }[]>`select status from staff_deduction_agreements where person_id = ${f.workerId}`)[0]!.status).toBe('cancelled');
    expect(await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: r.advanceId, reason: 'Again please' })))).toBe('That advance has already been voided.');
    expect((await audit(f, 'salary_advance.voided'))).toHaveLength(1);
    await post(f);
    expect((await sql<{ advance_recovered: string }[]>`select advance_recovered::text from payslips where org_id = ${f.orgId}`)[0]!.advance_recovered).toBe('0.00');
  });

  it('after payroll recovered some of it the void is refused and nothing is reversed', async () => {
    const f = await fixture('voidafter');
    const r = await advance(f, f.cashier, { amount: '900.00' });
    await post(f); // suggestion min(900, 20% of 1,080 = 216) = 216
    expect(await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: r.advanceId, reason: 'Too late really' })))).toMatch(/Part of this advance has already been taken back/);
    const [row] = await sql<{ status: string }[]>`select status from salary_advances where id = ${r.advanceId}`;
    expect(row!.status).toBe('paid');
  });
});

describe('T-678 R5 - cash repayment: Dr the receiving account / Cr 1230, never above what is owed, no zero-balance button', () => {
  it('a manager records a cash repayment: posts the pair, lowers the balance, the agreement completes at zero', async () => {
    const f = await fixture('repay');
    await advance(f, f.cashier, { amount: '1000.00' });
    const rep = (amount: string, who = f.manager) =>
      asOrgT519(f.orgId, (tx) => recordSalaryAdvanceRepayment(tx, who, { storeId: f.storeId, personId: f.workerId, amount, moneyAccountId: f.tillId, requestId: randomUUID() }));
    await expectAuthRefusal(rep('100.00', f.cashier));
    const r1 = await rep('400.00');
    const lines = await sql<{ code: string; debit: string; credit: string }[]>`select a.code, l.debit::text, l.credit::text from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = ${r1.entryId} order by a.code`;
    expect(lines).toEqual([{ code: '1110', debit: '400.00', credit: '0.00' }, { code: '1230', debit: '0.00', credit: '400.00' }]);
    expect(await owed1230(f)).toBe('600.00');
    expect(await userMessage(rep('700.00'))).toMatch(/That is more than the .*600\.00 this person still owes on salary advances\./);
    await rep('600.00');
    expect(await owed1230(f)).toBe('0.00');
    expect((await sql<{ status: string }[]>`select status from staff_deduction_agreements where person_id = ${f.workerId}`)[0]!.status).toBe('completed');
    expect((await audit(f, 'salary_advance.repaid_cash'))).toHaveLength(2);
    // a repaid advance can no longer be voided
    const [advRow] = await sql<{ id: string }[]>`select id from salary_advances where org_id = ${f.orgId}`;
    expect(await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: advRow!.id, reason: 'Trying to undo' })))).toMatch(/already been taken back/);
  });
});

describe('T-678 R7 - payroll: the amount box (typed per person, saved per run, audited), never negative', () => {
  it('the preview lists the person with what is owed and the suggestion min(owed, 20% of gross = 216.00); with nothing typed the suggestion applies', async () => {
    const f = await fixture('box');
    await advance(f, f.cashier, { amount: '1000.00' });
    const pv = await preview(f);
    expect(pv.advanceBoxes).toHaveLength(1);
    expect(pv.advanceBoxes[0]).toMatchObject({ personId: f.workerId, owed: '1000.00', suggested: '216.00', typed: null });
    expect(pv.slips[0]!.advanceRecovered).toBe('216.00');
  });

  it('a small balance is suggested in full: min(owed 100, 216) = 100.00', async () => {
    const f = await fixture('boxsmall');
    await advance(f, f.cashier, { amount: '100.00' });
    expect((await preview(f)).advanceBoxes[0]).toMatchObject({ owed: '100.00', suggested: '100.00' });
  });

  it('the typed amount REPLACES the 20% rule: typing 700 takes 700 (above the 216 suggestion), typing 0 takes nothing', async () => {
    const f = await fixture('typed');
    await advance(f, f.cashier, { amount: '1000.00' });
    const hi = await preview(f, { [f.workerId]: '700.00' });
    expect(hi.advanceBoxes[0]).toMatchObject({ typed: '700.00', taken: '700.00' });
    expect(hi.slips[0]!.advanceRecovered).toBe('700.00');
    const zero = await preview(f, { [f.workerId]: '0' });
    expect(zero.slips[0]!.advanceRecovered).toBe('0.00');
    expect(zero.advanceBoxes[0]).toMatchObject({ typed: '0.00', taken: '0.00' });
  });

  it('a typed amount above what is owed (or below zero) is refused in words', async () => {
    const f = await fixture('typedbad');
    await advance(f, f.cashier, { amount: '1000.00' });
    await expect(preview(f, { [f.workerId]: '1000.01' })).rejects.toBeInstanceOf(RefusalError);
    expect(await userMessage(preview(f, { [f.workerId]: '1000.01' }))).toMatch(/has to be between 0 and .*1,000\.00, which is what they still owe\./);
    await expect(preview(f, { [f.workerId]: '-1' })).rejects.toBeTruthy();
  });

  it('a payslip is never negative: typing the whole 5,000 owed against a small pay takes only what the pay allows and the rest stays owed', async () => {
    const f = await fixture('neg');
    await advance(f, f.cashier, { amount: '5000.00' });
    const pv = await preview(f, { [f.workerId]: '5000.00' });
    const slip = pv.slips[0]!;
    expect(Number(slip.netPay)).toBeGreaterThanOrEqual(0);
    expect(Number(slip.advanceRecovered)).toBeLessThanOrEqual(Number(slip.grossPay));
    await post(f, { [f.workerId]: '5000.00' });
    const [row] = await sql<{ net_pay: string; advance_recovered: string }[]>`select net_pay::text, advance_recovered::text from payslips where org_id = ${f.orgId}`;
    expect(Number(row!.net_pay)).toBeGreaterThanOrEqual(0);
    expect(Number(await owed1230(f))).toBe(5000 - Number(row!.advance_recovered));
  });

  it('posting saves the typed amount on the run (run + person), audits it, and recovers Dr 6100 ... Cr 1230 by exactly that amount', async () => {
    const f = await fixture('save');
    await advance(f, f.cashier, { amount: '1000.00' });
    const out = await post(f, { [f.workerId]: '450.00' });
    const saved = await sql<{ run_id: string; person_id: string; amount: string; suggested: string; set_by: string }[]>`select run_id, person_id, amount::text, suggested::text, set_by from payroll_advance_deductions where org_id = ${f.orgId}`;
    expect(saved).toEqual([{ run_id: out.runId, person_id: f.workerId, amount: '450.00', suggested: '216.00', set_by: f.adminId }]);
    const rows = await audit(f, 'payroll.advance_amount_set');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toMatchObject({ amount: '450.00', typed: true, personId: f.workerId, runId: out.runId });
    expect(await owed1230(f)).toBe('550.00');
    const cr = await sql<{ credit: string }[]>`
      select l.credit::text from journal_lines l join accounts a on a.id = l.account_id join journal_entries e on e.id = l.entry_id
      where e.org_id = ${f.orgId} and e.source_type = 'payrollpayslip' and a.code = '1230' and l.party_id = ${f.workerId}`;
    expect(cr).toEqual([{ credit: '450.00' }]);
    expect(Number((await advanceBalanceOf2(f)))).toBe(550);
  });

  it('with nothing typed the suggestion is what is saved (typed: false) and recovered', async () => {
    const f = await fixture('suggest');
    await advance(f, f.cashier, { amount: '1000.00' });
    await post(f);
    expect(await owed1230(f)).toBe('784.00');
    const rows = await audit(f, 'payroll.advance_amount_set');
    expect(rows[0]!.after).toMatchObject({ amount: '216.00', typed: false });
  });
});

async function advanceBalanceOf2(f: F) {
  return asOrgT519(f.orgId, (tx) => advanceBalanceOf(tx, f.orgId, f.workerId));
}

describe('T-678 R6 - one history per person: advances, cash repayments AND payroll recoveries; staff see only their own', () => {
  it('lists the advance, the cash repayment and the payroll recovery in one list with plain statuses', async () => {
    const f = await fixture('hist');
    await advance(f, f.cashier, { amount: '1000.00' });
    await asOrgT519(f.orgId, (tx) => recordSalaryAdvanceRepayment(tx, f.manager, { storeId: f.storeId, personId: f.workerId, amount: '100.00', moneyAccountId: f.tillId, requestId: randomUUID() }));
    await post(f, { [f.workerId]: '300.00' });
    const h = await asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.manager, { personId: f.workerId, storeId: f.storeId }));
    expect(h.rows.map((r) => [r.kind, String(r.amount)]).sort()).toEqual([['advance', '1000.00'], ['cash_repayment', '100.00'], ['taken_from_pay', '300.00']]);
    expect(h.rows.find((r) => r.kind === 'advance')).toMatchObject({ status: 'Being repaid', reason: 'Medicine for a child' });
    expect(String(h.owed)).toBe('600.00');
  });

  it('a colleague cannot read someone else\'s history (cashier or plain staff), but the person can read their own', async () => {
    const f = await fixture('privacy');
    await advance(f, f.cashier, { amount: '500.00' });
    await expectAuthRefusal(asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.cashier, { personId: f.workerId, storeId: f.storeId })));
    await expectAuthRefusal(asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.plain, { personId: f.workerId, storeId: f.storeId })));
    const own = await asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, actor(f.orgId, f.workerId), { personId: f.workerId, storeId: f.storeId }));
    expect(own.rows).toHaveLength(1);
  });
});

// ======================================================================================================================================
// FIX PASS (audit findings H1-H3, M4, M5, L8, L9). Each test below goes red without its fix.
// ======================================================================================================================================

/** A person with an OLDER shortage agreement (1,000.00, signed Jan) AND a salary advance: the mix the first build never tried. */
async function mixedPerson(hint: string, advanceAmount = '1000.00') {
  const f = await fixture(hint);
  if (MONTH_START !== '2026-01-01') {
    await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${f.orgId}, '2026-01-01', '2026-01-31', 'open')`;
  }
  const charge = await chargeEntry(sql, f, f.workerId, '1000.00');
  const ag = await agree(sql, f, f.admin, f.workerId, charge, { amount: '1000.00', perPayrollLimit: '1000.00' });
  const adv = await advance(f, f.cashier, { amount: advanceAmount });
  return { f, shortageAgreementId: ag.id, adv };
}
const recoveredOn = async (agreementId: string) =>
  (await sql<{ s: string }[]>`select coalesce(sum(amount), 0)::numeric(14,2)::text as s from staff_deduction_recoveries where agreement_id = ${agreementId}`)[0]!.s;
const advanceAgreementOf = async (f: F) =>
  (await sql<{ id: string }[]>`select id from staff_deduction_agreements where org_id = ${f.orgId} and person_id = ${f.workerId} and source_type = 'salary_advance'`)[0]!.id;
const staffCode = () => `SE-${Date.now()}${Math.floor(Math.random() * 1e9)}`;

describe('T-678 fix H2 - the manager\'s typed advance money goes ONLY to salary_advance agreements', () => {
  it('older shortage agreement + advance: typing 500 recovers 216 (20% rule) from the shortage and 500 from the advance, never 716 from the shortage', async () => {
    const { f, shortageAgreementId } = await mixedPerson('h2mix');
    await post(f, { [f.workerId]: '500.00' });
    expect(await recoveredOn(shortageAgreementId)).toBe('216.00');
    expect(await recoveredOn(await advanceAgreementOf(f))).toBe('500.00');
    const [row] = await sql<{ amount: string }[]>`select amount::text from payroll_advance_deductions where org_id = ${f.orgId}`;
    expect(row!.amount).toBe('500.00');
  });

  it('typed 0 recovers NOTHING from the advance agreement (the shortage keeps its own 20% rule) and the saved row says 0.00, typed', async () => {
    const { f, shortageAgreementId } = await mixedPerson('h2zero');
    await post(f, { [f.workerId]: '0' });
    expect(await recoveredOn(await advanceAgreementOf(f))).toBe('0.00');
    expect(await recoveredOn(shortageAgreementId)).toBe('216.00');
    const [row] = await sql<{ amount: string }[]>`select amount::text from payroll_advance_deductions where org_id = ${f.orgId}`;
    expect(row!.amount).toBe('0.00');
    expect((await audit(f, 'payroll.advance_amount_set'))[0]!.after).toMatchObject({ amount: '0.00', typed: true });
  });

  it('the saved per-run row equals what was posted, not what was typed: typing 5,000 against a small pay saves the amount the payslip really took', async () => {
    const f = await fixture('h2saved');
    await advance(f, f.cashier, { amount: '5000.00' });
    await post(f, { [f.workerId]: '5000.00' });
    const [slip] = await sql<{ advance_recovered: string }[]>`select advance_recovered::text from payslips where org_id = ${f.orgId}`;
    const [row] = await sql<{ amount: string }[]>`select amount::text from payroll_advance_deductions where org_id = ${f.orgId}`;
    expect(row!.amount).toBe(slip!.advance_recovered);
    expect(Number(row!.amount)).toBeLessThan(5000);
    expect((await audit(f, 'payroll.advance_amount_set'))[0]!.after).toMatchObject({ amount: slip!.advance_recovered, typed: true, typedAmount: '5000.00' });
  });
});

describe('T-678 fix M4 - what the manager typed is what Post posts (no "Update preview" needed)', () => {
  it('Post with a typed 0 posts 0 and audits typed:true, even though the suggestion was 216', async () => {
    const f = await fixture('m4zero');
    await advance(f, f.cashier, { amount: '1000.00' });
    await post(f, { [f.workerId]: '0' });
    expect(await owed1230(f)).toBe('1000.00');
    expect((await audit(f, 'payroll.advance_amount_set'))[0]!.after).toMatchObject({ amount: '0.00', typed: true });
  });
});

describe('T-678 fix H3 - a cash repayment is spent on the salary_advance agreements only', () => {
  it('with an older shortage agreement present, 300 cash goes to the advance, and the advance can then no longer be voided', async () => {
    const { f, shortageAgreementId, adv } = await mixedPerson('h3mix');
    await asOrgT519(f.orgId, (tx) => recordSalaryAdvanceRepayment(tx, f.manager, { storeId: f.storeId, personId: f.workerId, amount: '300.00', moneyAccountId: f.tillId, requestId: randomUUID() }));
    expect(await recoveredOn(shortageAgreementId)).toBe('0.00');
    expect(await recoveredOn(await advanceAgreementOf(f))).toBe('300.00');
    expect(await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: adv.advanceId, reason: 'Trying to undo it' })))).toMatch(/already been taken back/);
  });
});

describe('T-678 fix H1 - nobody voids the advance recorded FOR themself (admin may)', () => {
  it('a manager who was given an advance cannot void it; another manager can', async () => {
    const f = await fixture('h1');
    await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
              values (${f.orgId}, ${f.managerId}, ${f.storeId}, ${staffCode()}, '2026-01-01', 'regular', ${f.adminId})`;
    const mine = await advance(f, f.admin, { person: f.managerId, amount: '800.00' });
    expect(await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: mine.advanceId, reason: 'Wipe my own debt' })))).toBe('You cannot void an advance recorded for yourself. Ask another manager.');
    expect((await sql<{ status: string }[]>`select status from salary_advances where id = ${mine.advanceId}`)[0]!.status).toBe('paid');
    const [m2] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Manager Two') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${m2!.id}, ${f.orgId}, 'manager')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${m2!.id}, ${f.storeId})`;
    await asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, actor(f.orgId, m2!.id), { advanceId: mine.advanceId, reason: 'Entered by mistake' }));
    expect((await sql<{ status: string }[]>`select status from salary_advances where id = ${mine.advanceId}`)[0]!.status).toBe('voided');
  });
});

describe('T-678 fix L9 - void: the right is judged before anything is read, and a missing id answers the same words', () => {
  it('a cashier (no right) and a manager with a made-up id get the SAME sentence', async () => {
    const f = await fixture('l9');
    const r = await advance(f, f.cashier, { amount: '300.00' });
    const noRight = await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.cashier, { advanceId: r.advanceId, reason: 'Entered by mistake' })));
    const missing = await userMessage(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: randomUUID(), reason: 'Entered by mistake' })));
    expect(noRight).toBe('That advance could not be found.');
    expect(missing).toBe(noRight);
  });
});

describe('T-678 fix M5 - a manager reads only the stores they manage; L8 - anyone reads their OWN history', () => {
  it('a manager of store 1 sees the worker\'s store-1 advance but not the store-2 advance (nor its lines); an admin sees both', async () => {
    const f = await fixture('m5');
    await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
              values (${f.orgId}, ${f.workerId}, ${f.store2Id}, ${staffCode()}, '2026-01-01', 'regular', ${f.adminId})`;
    const [till2] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${f.store2Id} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
    await fundAccount(sql, { orgId: f.orgId, storeId: f.store2Id, code: '1110', amount: '50000.00' });
    await advance(f, f.cashier, { amount: '1000.00' });
    await asOrgT519(f.orgId, (tx) =>
      recordSalaryAdvance(tx, f.admin, { storeId: f.store2Id, personId: f.workerId, amount: '2222.00', reason: 'Second store advance', moneyAccountId: till2!.id, requestId: randomUUID() }),
    );
    const asManager = await asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.manager, { personId: f.workerId, storeId: f.storeId }));
    expect(asManager.rows.map((r) => String(r.amount))).toEqual(['1000.00']);
    expect(String(asManager.owed)).toBe('1000.00');
    const asAdmin = await asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.admin, { personId: f.workerId, storeId: f.storeId }));
    expect(asAdmin.rows.map((r) => String(r.amount)).sort()).toEqual(['1000.00', '2222.00']);
    await expectAuthRefusal(asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.manager, { personId: f.workerId, storeId: f.store2Id })));
  });

  it('L8: staff with NO capability read their own history; others\' histories stay refused', async () => {
    const f = await fixture('l8');
    await advance(f, f.cashier, { amount: '400.00', person: f.plainId });
    const own = await asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.plain, { personId: f.plainId, storeId: f.store2Id }));
    expect(own.rows.map((r) => String(r.amount))).toEqual(['400.00']);
    expect(String(own.owed)).toBe('400.00');
    await expectAuthRefusal(asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.plain, { personId: f.workerId, storeId: f.storeId })));
    await expectAuthRefusal(asOrgT519(f.orgId, (tx) => listSalaryAdvanceHistory(tx, f.cashier, { personId: f.plainId, storeId: f.storeId })));
  });
});

// ======================================================================================================================================
// Cross-store "Pay from": an advance for a store-1 colleague paid out of a STORE-2 account (approve_expense here AND transfer_funds there).
// Each test goes red without its guard: the transfer_funds check, either store's legs, the 1250/2150 pair, judgeDraw, and the void's other-store right.
// ======================================================================================================================================
const NOT_FOUND = 'That money account could not be found.';
async function crossStore(hint: string) {
  const f = await fixture(hint);
  const [office2] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${f.store2Id} and instrument = 'cash' and custodian = 'office' and is_foundation`;
  await fundAccount(sql, { orgId: f.orgId, storeId: f.store2Id, code: '1130', amount: '5000.00' });
  return { ...f, office2Id: office2!.id };
}
type X = Awaited<ReturnType<typeof crossStore>>;
const grantStore2 = (f: X, personId: string) => sql`insert into person_store_scope (person_id, store_id) values (${personId}, ${f.store2Id})`;
const legsOf = (entryId: string) =>
  sql<{ code: string; store_id: string; debit: string; credit: string; party_type: string | null; party_id: string | null }[]>`
    select a.code, l.store_id, l.debit::text, l.credit::text, l.party_type, l.party_id
    from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = ${entryId} order by a.code`;
const storeCode = async (id: string) => (await sql<{ code: string }[]>`select code from stores where id = ${id}`)[0]!.code;

describe('T-678 cross-store Pay from - who may', () => {
  it('a manager of store 1 only is REFUSED a store-2 account, in the same words as an unknown account id; granted store 2 (transfer_funds there) the same call posts', async () => {
    const f = await crossStore('xs-who');
    const refused = await userMessage(advance(f, f.manager, { account: f.office2Id, amount: '400.00' }));
    expect(refused).toBe(NOT_FOUND);
    expect(await userMessage(advance(f, f.manager, { account: randomUUID(), amount: '400.00' }))).toBe(refused);
    expect(await owed1230(f)).toBe('0');
    await grantStore2(f, f.managerId);
    await advance(f, f.manager, { account: f.office2Id, amount: '400.00' });
    expect(await owed1230(f)).toBe('400.00');
  });

  it('a cashier (record_salary_advance only) is refused a store-2 account, and a retired account of another store gets the same sentence (retired is not revealed)', async () => {
    const f = await crossStore('xs-cashier');
    expect(await userMessage(advance(f, f.cashier, { account: f.office2Id }))).toBe(NOT_FOUND);
    await sql`update money_accounts set is_active = false where id = ${f.office2Id}`;
    expect(await userMessage(advance(f, f.cashier, { account: f.office2Id }))).toBe(NOT_FOUND);
  });
});

describe('T-678 cross-store Pay from - what posts', () => {
  it('each store nets to zero on its own; 1230 stays at the colleague\'s store; DR 1250 at the account\'s store / CR 2150 at the colleague\'s, each naming the other store', async () => {
    const f = await crossStore('xs-post');
    const r = await advance(f, f.admin, { account: f.office2Id, amount: '400.00' });
    const legs = await legsOf(r.entryId);
    const [c1, c2] = [await storeCode(f.storeId), await storeCode(f.store2Id)];
    expect(legs).toEqual([
      { code: '1130', store_id: f.store2Id, debit: '0.00', credit: '400.00', party_type: null, party_id: null },
      { code: '1230', store_id: f.storeId, debit: '400.00', credit: '0.00', party_type: 'employee', party_id: f.workerId },
      { code: '1250', store_id: f.store2Id, debit: '400.00', credit: '0.00', party_type: 'store', party_id: c1 },
      { code: '2150', store_id: f.storeId, debit: '0.00', credit: '400.00', party_type: 'store', party_id: c2 },
    ]);
    const unbalanced = await sql`select store_id from journal_lines where entry_id = ${r.entryId} group by store_id having sum(debit - credit) <> 0`;
    expect(unbalanced).toEqual([]);
  });

  it('a draw beyond what the store-2 account holds is blocked on the server (judgeDraw), and nothing posts', async () => {
    const f = await crossStore('xs-draw');
    expect(await userMessage(advance(f, f.admin, { account: f.office2Id, amount: '6000.00' }))).toMatch(/holds 5000\.00 and this takes 6000\.00/);
    expect(await owed1230(f)).toBe('0');
  });
});

describe('T-678 cross-store Pay from - void, repayment and payroll still work', () => {
  it('void reverses every leg at BOTH stores; a manager without store 2 is refused and nothing moves; one holding store 2 may', async () => {
    const f = await crossStore('xs-void');
    const r = await advance(f, f.admin, { account: f.office2Id, amount: '400.00' });
    await expectAuthRefusal(asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: r.advanceId, reason: 'Entered by mistake' })));
    expect((await sql<{ status: string }[]>`select status from salary_advances where id = ${r.advanceId}`)[0]!.status).toBe('paid');
    await grantStore2(f, f.managerId);
    const v = await asOrgT519(f.orgId, (tx) => voidSalaryAdvance(tx, f.manager, { advanceId: r.advanceId, reason: 'Entered by mistake' }));
    const net = await sql<{ code: string; store_id: string; net: string }[]>`
      select a.code, l.store_id, sum(l.debit - l.credit)::text as net from journal_lines l join accounts a on a.id = l.account_id
      where l.entry_id in (${r.entryId}, ${v.reversalEntryId}) group by a.code, l.store_id`;
    expect(net).toHaveLength(4); // 1130 and 1250 at store 2, 1230 and 2150 at store 1: every leg has a mirror
    expect(net.every((n) => Number(n.net) === 0)).toBe(true);
    expect(await owed1230(f)).toBe('0.00');
  });

  it('cash repayment and payroll recovery of a cross-store advance both lower what is owed', async () => {
    const f = await crossStore('xs-repay');
    await advance(f, f.admin, { account: f.office2Id, amount: '800.00' });
    await asOrgT519(f.orgId, (tx) => recordSalaryAdvanceRepayment(tx, f.manager, { storeId: f.storeId, personId: f.workerId, amount: '100.00', moneyAccountId: f.tillId, requestId: randomUUID() }));
    expect(await owed1230(f)).toBe('700.00');
    await post(f, { [f.workerId]: '300.00' });
    expect(await owed1230(f)).toBe('400.00');
    expect(String(await advanceBalanceOf2(f))).toBe('400.00');
  });
});
