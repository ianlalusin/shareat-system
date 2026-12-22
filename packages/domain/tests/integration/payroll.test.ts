import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { expectPgError } from '../../../../tests/helpers/expect-pg-error';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-189 — pay rates and the pay run. Phase 5 slice 1.
 *
 * ⭐ The thing under test is the one v1 never managed: **a payslip that actually exists**, posted,
 * with the days it paid frozen behind it. v1's payroll has produced zero across seven stores.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(
    `Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`,
  );
}

import { seedStatutoryRates } from './_fixtures/statutory-rates';
import { agree } from './_fixtures/t519-agreements';
import { fundAccount } from './_fixtures/fund-account';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, payrollRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import { postPayRun, previewPayRun, setPayRate, voidPayRun } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

async function fixture(
  hint: string,
  cfg: { overtimeMode?: string; overtimeFixedHourly?: string | null } = {},
) {
  const code = uid(`pr-${hint}`);
  const [org] = await sql<{ id: string }[]>`
    insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const storeId = store!.id;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status)
            values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;

  // 9 required hours = 8 worked + 1 paid break, the live default.
  const [config] = await sql<{ id: string }[]>`
    insert into store_attendance_config (org_id, store_id, effective_from, required_hours_per_shift,
                                         overtime_multiplier, night_diff_multiplier,
                                         overtime_mode, overtime_fixed_hourly)
    values (${orgId}, ${storeId}, '2026-01-01', '9', '1.25', '1.10',
            ${cfg.overtimeMode ?? 'multiplier'}, ${cfg.overtimeFixedHourly ?? null}) returning id`;

  const mk = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`
      insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    return p!.id;
  };
  const adminId = await mk('Admin', 'admin');
  const managerId = await mk('Manager', 'manager');
  const workerId = await mk('Worker', 'staff');

  const [emp] = await sql<{ id: string }[]>`
    insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
    values (${orgId}, ${workerId}, ${storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, '2026-01-01', 'regular', ${adminId}) returning id`;

  const [office] = await sql<{ id: string }[]>`
    select id from money_accounts where store_id = ${storeId}
      and instrument = 'cash' and custodian = 'office' and is_foundation`;
  // T-597: payroll follows the draw rule - an office safe that cannot cover the run refuses - so the paying account holds cash.
  await fundAccount(sql, { orgId, storeId, code: '1130', amount: '10000000.00' });
  await seedStatutoryRates(orgId, actor(orgId, adminId), [storeId]);

  return {
    orgId, storeId, configId: config!.id, adminId, managerId, workerId,
    admin: actor(orgId, adminId), manager: actor(orgId, managerId), worker: actor(orgId, workerId),
    employmentId: emp!.id, officeAccountId: office!.id,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** An adjudicated day, inserted directly — for payroll a day is an INPUT, not a thing to derive. */
async function addDay(
  f: Fixture,
  shiftDay: string,
  over: Partial<{ status: string; isHalfDay: boolean; computedMinutes: number; ot: number; nd: number; hol: number; holType: string; short: number; shortDecision: string | null }> = {},
) {
  const [d] = await sql<{ id: string }[]>`
    insert into attendance_days
      (org_id, store_id, person_id, employment_id, shift_day, attendance_config_id, anchor_mode,
       status, computed_minutes, is_half_day, pending_ot_minutes, night_diff_minutes,
       holiday_minutes, is_holiday, holiday_type, short_minutes, short_decision)
    values (${f.orgId}, ${f.storeId}, ${f.workerId}, ${f.employmentId}, ${shiftDay}, ${f.configId},
            'exact', ${over.status ?? 'verified'}, ${over.computedMinutes ?? 540},
            ${over.isHalfDay ?? false}, ${over.ot ?? 0}, ${over.nd ?? 0}, ${over.hol ?? 0},
            ${over.holType ? true : false}, ${over.holType ?? null}, ${over.short ?? 0}, ${over.shortDecision ?? null})
    returning id`;
  return d!.id;
}

/** Puts a staff charge on 1230 against the worker (T-519: a real charge source type) and returns its entry id. */
async function advance(f: Fixture, amount: string): Promise<string> {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${f.orgId} limit 1`;
  const [adv] = await sql<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = '1230'`;
  const [cash] = await sql<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = '1130'`;
  return sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${f.orgId}, '2026-01-02', ${period!.id}, 'tillcountshortage', ${uid('adv')}, 'draft') returning id`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
             values (${e!.id}, 1, ${adv!.id}, ${f.storeId}, ${amount}, '0', 'employee', ${f.workerId})`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit)
             values (${e!.id}, 2, ${cash!.id}, ${f.storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
    return e!.id;
  });
}

/** A verified session for an adjustment to be decided under (T-158 §7.1). */
async function aSession(f: { orgId: string; storeId: string }, personId: string): Promise<string> {
  const [cred] = await sql<{ id: string }[]>`
    insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
    values (${personId}, 'pin', ${f.storeId}, ${uid('h')}, ${uid('l')}) returning id`;
  const [sess] = await sql<{ id: string }[]>`
    insert into sessions (token_hash, person_id, credential_id, credential_kind, store_id, expires_at)
    values (${uid('t')}, ${personId}, ${cred!.id}, 'pin', ${f.storeId}, now() + interval '12 hours')
    returning id`;
  return sess!.id;
}

/**
 * A manager's overtime approval, written DIRECTLY.
 *
 * ⚠️ **Not through `recordAdjustment`, and the reason is instructive**: that service re-adjudicates
 * the day inside the same transaction, and re-adjudication derives the day from PUNCHES. These
 * fixtures insert `attendance_days` directly with no punches behind them, so calling the service
 * would recompute the day to zero and wipe the very `pending_ot_minutes` under test.
 *
 * ⭐ That is T-158 working, not a bug: a day IS its punches. Payroll's job here is to read an
 * approval that exists, and T-158 already tests that approvals are recorded correctly — so the
 * approval is an INPUT to these tests, exactly as the day is.
 */
async function approveOt(
  f: { orgId: string; storeId: string; employmentId: string; adminId: string },
  shiftDay: string,
  minutes: number,
): Promise<void> {
  const sessionId = await aSession(f, f.adminId);
  await sql`
    insert into attendance_adjustments
      (org_id, store_id, employment_id, shift_day, kind, approved_ot_minutes,
       decided_by_session_id, decided_by_person_id)
    values (${f.orgId}, ${f.storeId}, ${f.employmentId}, ${shiftDay}, 'overtime_approved',
            ${minutes}, ${sessionId}, ${f.adminId})`;
}

const period = { periodStart: '2026-01-01', periodEnd: '2026-01-15' };

afterAll(async () => {
  await sql.end();
  await closeDb();
});

// =====================================================================================

describe('T-189 — the rate, effective-dated and append-only', () => {
  it('⭐ reads back the rate IN FORCE on a date, with no effective_to to maintain', async () => {
    const f = await fixture('rate');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' }));
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '600.00', effectiveFrom: '2026-01-10' }));

    const before = await asOrg(f.orgId, (tx) => payrollRepo.rateInForceOn(tx, f.orgId, f.employmentId, '2026-01-09'));
    const after = await asOrg(f.orgId, (tx) => payrollRepo.rateInForceOn(tx, f.orgId, f.employmentId, '2026-01-10'));
    expect(before!.amount).toBe('500.00');
    expect(after!.amount).toBe('600.00');

    // ⚠️ Before any rate existed is NULL, not zero — a real state the caller must refuse.
    expect(await asOrg(f.orgId, (tx) => payrollRepo.rateInForceOn(tx, f.orgId, f.employmentId, '2025-12-31'))).toBeNull();
  });

  it('⛔ two rates for the same job on the same day are refused', async () => {
    const f = await fixture('ratedupe');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' }));
    await expectPgError(asOrg(f.orgId, (tx) =>
        setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '900.00', effectiveFrom: '2026-01-01' })), { message: /pay_rates_employment_from_unique/ });
  });

  it('⛔ a MANAGER may not set a rate — rostering a team is not repricing it', async () => {
    const f = await fixture('rategate');
    await expect(
      asOrg(f.orgId, (tx) =>
        setPayRate(tx, f.manager, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' })),
    ).rejects.toThrow(AuthorizationError);
  });
});

// =====================================================================================

describe('T-189 — what a run computes', () => {
  async function rated(hint: string, amount = '540.00') {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount, effectiveFrom: '2026-01-01' }));
    return f;
  }

  it('⭐ a half day pays half the daily rate', async () => {
    const f = await rated('half');
    await addDay(f, '2026-01-05');
    await addDay(f, '2026-01-06', { isHalfDay: true, computedMinutes: 300 });
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.daysWorked).toBe(1.5);
    expect(p.slips[0]!.basicPay).toBe('810.00');
  });

  it('⭐ a mid-period raise pays the old rate before it and the new rate after', async () => {
    const f = await rated('raise', '500.00');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '600.00', effectiveFrom: '2026-01-10' }));
    await addDay(f, '2026-01-05');
    await addDay(f, '2026-01-12');
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.basicPay).toBe('1100.00');
  });

  it('⛔ `needs_review` days are EXCLUDED and COUNTED, never silently skipped', async () => {
    const f = await rated('review');
    await addDay(f, '2026-01-05');
    await addDay(f, '2026-01-06', { status: 'needs_review' });
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.daysWorked).toBe(1);
    expect(p.needsReviewDays).toBe(1);
  });

  it('⛔ a day with NO rate in force is reported, never paid at zero', async () => {
    const f = await fixture('unrated');
    await addDay(f, '2026-01-05');
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips).toHaveLength(0);
    expect(p.unratedEmployments[0]!.days).toBe(1);
    await expect(
      asOrg(f.orgId, (tx) => postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId })),
    ).rejects.toThrow(/no pay rate in force/i);
  });

  it('⛔ an HOURLY basis is refused by name rather than guessed at', async () => {
    const f = await fixture('hourly');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'hourly', amount: '60.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05');
    await expect(
      asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period })),
    ).rejects.toThrow(/only a daily basis has a compute path/i);
  });
});

// =====================================================================================

describe('T-189 — posting, and the seam the attendance lane left open', () => {
  async function readyToPost(hint: string) {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    const d1 = await addDay(f, '2026-01-05');
    const d2 = await addDay(f, '2026-01-06');
    return { f, dayIds: [d1, d2] };
  }

  it('⭐ posts Dr 6100 / Cr cash, and 6100 finally has something in it', async () => {
    const { f } = await readyToPost('post');
    const out = await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    expect(out.payslips).toBe(1);

    const legs = await sql<{ code: string; debit: string; credit: string }[]>`
      select a.code, l.debit, l.credit from journal_lines l
      join journal_entries e on e.id = l.entry_id
      join accounts a on a.id = l.account_id
      where e.org_id = ${f.orgId} and e.source_type = 'payrollpayslip' order by a.code`;
    expect(legs.map((l) => l.code)).toEqual(['1130', '6100']);
    expect(legs.find((l) => l.code === '6100')!.debit).toBe('1080.00');
    expect(legs.find((l) => l.code === '1130')!.credit).toBe('1080.00');
  });

  it('⭐⭐ posting FREEZES the days it paid — the column T-157 left for this task', async () => {
    const { f, dayIds } = await readyToPost('freeze');
    const out = await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    const rows = await sql<{ frozen_by_pay_run_id: string | null }[]>`
      select frozen_by_pay_run_id from attendance_days where id = any(${dayIds}::uuid[])`;
    expect(rows.every((r) => r.frozen_by_pay_run_id === out.runId)).toBe(true);
  });

  it('⛔ a second run cannot pay the same days — they are frozen and drop out', async () => {
    const { f } = await readyToPost('twice');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips).toHaveLength(0);
  });

  it('⛔⭐ two POSTED runs whose periods OVERLAP are refused BY THE DATABASE', async () => {
    // Bible §16.6: "blocked by period OVERLAP not exact bounds — the stricter and correct test."
    // A unique index on (store, start, end) would accept 1–15 beside 10–20 and pay the overlap twice.
    const { f } = await readyToPost('overlap');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    await expect(sql`
      insert into pay_runs (org_id, store_id, period_start, period_end, status, money_account_id,
                            posted_at, posted_by, created_by)
      values (${f.orgId}, ${f.storeId}, '2026-01-10', '2026-01-20', 'posted', ${f.officeAccountId},
              now(), ${f.adminId}, ${f.adminId})`,
    ).rejects.toThrow(/pay_runs_no_overlapping_posted_period/);
  });

  it('⭐ but a DRAFT may overlap freely — the guard is on posted runs only', async () => {
    const { f } = await readyToPost('draftoverlap');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    await expect(sql`
      insert into pay_runs (org_id, store_id, period_start, period_end, status, money_account_id, created_by)
      values (${f.orgId}, ${f.storeId}, '2026-01-10', '2026-01-20', 'draft', ${f.officeAccountId}, ${f.adminId})`,
    ).resolves.toBeDefined();
  });
});

// =====================================================================================

describe('T-189 — the advance, netted from 1230', () => {
  async function withAdvance(hint: string, amount: string) {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05');
    await addDay(f, '2026-01-06');
    // T-519: recovery needs a signed agreement. It covers the whole charge, so the 20% wage cap (216.00 of this 1,080.00 gross) is what binds.
    const charge = await advance(f, amount);
    await agree(sql, f, f.admin, f.workerId, charge, { amount, perPayrollLimit: amount });
    return f;
  }

  it('⭐ nets under the agreement, held to 20% of gross (T-519: was the whole 400.00 balance)', async () => {
    const f = await withAdvance('advance', '400.00');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));

    const [row] = await sql<{ bal: string }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::text as bal
      from journal_lines l join journal_entries e on e.id = l.entry_id
      join accounts a on a.id = l.account_id
      where e.org_id = ${f.orgId} and a.code = '1230' and l.party_id = ${f.workerId} and e.status <> 'draft'`;
    expect(row!.bal).toBe('184.00'); // 400.00 - 216.00 (T-519: was 0.00)

    const [slip] = await sql<{ advance_recovered: string; net_pay: string }[]>`
      select advance_recovered, net_pay from payslips where org_id = ${f.orgId}`;
    expect(slip!.advance_recovered).toBe('216.00'); // 20% of the 1,080.00 gross (T-519: was 400.00)
    expect(slip!.net_pay).toBe('864.00'); // T-519: was 680.00
  });

  it('⛔ an agreed charge BIGGER than the pay recovers only 20% of gross; the rest is still owed (T-519: was 100% of gross)', async () => {
    const f = await withAdvance('bigadvance', '5000.00');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));

    const [slip] = await sql<{ advance_recovered: string; net_pay: string }[]>`
      select advance_recovered, net_pay from payslips where org_id = ${f.orgId}`;
    expect(slip!.advance_recovered).toBe('216.00'); // T-519: was 1080.00 (the whole gross)
    expect(slip!.net_pay).toBe('864.00'); // T-519: was 0.00. A payslip is still never a bill

    const [row] = await sql<{ bal: string }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::text as bal
      from journal_lines l join journal_entries e on e.id = l.entry_id
      join accounts a on a.id = l.account_id
      where e.org_id = ${f.orgId} and a.code = '1230' and l.party_id = ${f.workerId} and e.status <> 'draft'`;
    expect(row!.bal).toBe('4784.00'); // still owed (T-519: was 3920.00)
  });
});

// =====================================================================================

describe('T-189 — voiding, and the one place a freeze is lifted', () => {
  it('⭐ reverses the entries and UNFREEZES the days, so the period is payable again', async () => {
    const f = await fixture('void');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05');
    const out = await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));

    const v = await asOrg(f.orgId, (tx) =>
      voidPayRun(tx, f.admin, { runId: out.runId, reason: 'wrong period' }));
    expect(v.reversed).toBe(1);
    expect(v.unfrozenDays).toBe(1);

    // Payable again — a voided run did not pay, so leaving them frozen would strand the period.
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips).toHaveLength(1);

    // 6100 nets to zero once the reversal lands.
    const [row] = await sql<{ bal: string }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::text as bal
      from journal_lines l join journal_entries e on e.id = l.entry_id
      join accounts a on a.id = l.account_id
      where e.org_id = ${f.orgId} and a.code = '6100' and e.status <> 'draft'`;
    expect(row!.bal).toBe('0.00');
  });

  it('⛔ voiding needs a reason', async () => {
    const f = await fixture('voidreason');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05');
    const out = await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    await expect(
      asOrg(f.orgId, (tx) => voidPayRun(tx, f.admin, { runId: out.runId, reason: '   ' })),
    ).rejects.toThrow(/needs a reason/i);
  });
});

// =====================================================================================

describe('T-189 §8 — who may run payroll', () => {
  it('⛔ a MANAGER may not run payroll', async () => {
    const f = await fixture('gatemgr');
    await expect(
      asOrg(f.orgId, (tx) => previewPayRun(tx, f.manager, { storeId: f.storeId, ...period })),
    ).rejects.toThrow(AuthorizationError);
  });

  it('⛔⭐ an ADMIN may not post a run that pays their OWN employment', async () => {
    // Bible §16.6's third self-dealing block. ⚠️ Admins are NOT exempt: an admin paying
    // themselves is exactly the case this exists for.
    const f = await fixture('selfdeal');
    const [emp] = await sql<{ id: string }[]>`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
      values (${f.orgId}, ${f.adminId}, ${f.storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, '2026-01-01', 'regular', ${f.adminId}) returning id`;
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: emp!.id, storeId: f.storeId, basis: 'daily', amount: '900.00', effectiveFrom: '2026-01-01' }));
    await sql`insert into attendance_days
      (org_id, store_id, person_id, employment_id, shift_day, attendance_config_id, anchor_mode, status, computed_minutes)
      values (${f.orgId}, ${f.storeId}, ${f.adminId}, ${emp!.id}, '2026-01-05', ${f.configId}, 'exact', 'verified', 540)`;

    await expect(
      asOrg(f.orgId, (tx) => postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId })),
    ).rejects.toThrow(/pays your own employment/i);
  });
});


// =====================================================================================
// T-189b — Ian, 2026-08-31: OT configurable, hours in half-hour steps, holiday per type

describe('T-189b — overtime priced two ways, end to end', () => {
  async function rated(hint: string, cfg = {}) {
    const f = await fixture(hint, cfg);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    return f;
  }

  it('⭐ FIXED mode pays a flat amount per OT hour, ignoring the daily rate', () => {
    return (async () => {
      const f = await rated('otfixed', { overtimeMode: 'fixed', overtimeFixedHourly: '80.00' });
      await addDay(f, '2026-01-05', { ot: 120 });
      await approveOt(f, '2026-01-05', 120);
      const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
      expect(p.slips[0]!.otPay).toBe('160.00'); // 2h × ₱80, not 2h × 60 × 1.25
    })();
  });

  it('⛔ the DATABASE refuses `fixed` with no amount — every OT hour would price at zero', async () => {
    // ⚠️ Tested on INSERT, not UPDATE: `store_attendance_config` rows are immutable and
    // append-and-supersede, so a bad setting can only ever arrive as a NEW row.
    const f = await fixture('otbad');
    await expect(sql`
      insert into store_attendance_config (org_id, store_id, effective_from, overtime_mode)
      values (${f.orgId}, ${f.storeId}, '2026-02-01', 'fixed')`,
    ).rejects.toThrow(/fixed_ot_needs_amount/);
  });

  it('⭐ overtime is priced on the LADDER — 1h50m pays 2h, 1h40m pays 1.5h', async () => {
    const f = await rated('otstep');
    await addDay(f, '2026-01-05', { ot: 110 });
    await approveOt(f, '2026-01-05', 110);
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('150.00'); // 2h × 60 × 1.25

    const g = await rated('otstep2');
    await addDay(g, '2026-01-05', { ot: 100 });
    await approveOt(g, '2026-01-05', 100);
    const q = await asOrg(g.orgId, (tx) => previewPayRun(tx, g.admin, { storeId: g.storeId, ...period }));
    expect(q.slips[0]!.otPay).toBe('112.50'); // 1.5h × 60 × 1.25
  });

  it('⚠️ under 25 minutes pays NOTHING even when approved — the ladder floor', async () => {
    const f = await rated('otcrumb');
    await addDay(f, '2026-01-05', { ot: 24 });
    await approveOt(f, '2026-01-05', 24);
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('0.00');
  });

  it('⭐ the holiday premium follows the holiday TYPE', async () => {
    const f = await rated('holtype');
    await addDay(f, '2026-01-05', { hol: 540, holType: 'regular' });
    await addDay(f, '2026-01-06', { hol: 540, holType: 'special_non_working' });
    await addDay(f, '2026-01-07', { hol: 540, holType: 'special_working' });
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    // 540 (regular, ×2.0) + 162 (special non-working, ×1.3) + 270 (special working, ×1.5)
    expect(p.slips[0]!.holidayPay).toBe('972.00');
  });

  it('⛔ a holiday multiplier below 1 is refused — it would turn a premium into a deduction', async () => {
    const f = await fixture('holbad');
    await expect(sql`
      insert into store_attendance_config (org_id, store_id, effective_from, holiday_regular_multiplier)
      values (${f.orgId}, ${f.storeId}, '2026-02-01', '0.90')`,
    ).rejects.toThrow(/holiday_multipliers/);
  });
});


// =====================================================================================
// T-189e — DEF-109. Overtime is PAID only once a manager approves it.

describe('⛔ DEF-109 — pending overtime is never paid unapproved', () => {
  async function withPendingOt(hint: string, otMinutes: number) {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, {
        employmentId: f.employmentId, storeId: f.storeId,
        basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01',
      }));
    await addDay(f, '2026-01-05', { ot: otMinutes });
    return f;
  }

  it('⛔ 2 hours of PENDING overtime pays NOTHING until somebody approves it', async () => {
    // The attendance schema says it in as many words: "Recorded, never paid here — the approval
    // gate is Phase 5, and auto-paying it is exactly what the pending status exists to prevent."
    const f = await withPendingOt('otpending', 120);
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('0.00');
    expect(p.slips[0]!.basicPay).toBe('540.00');
  });

  it('⭐ and pays once a manager approves it', async () => {
    const f = await withPendingOt('otapproved', 120);
    await approveOt(f, '2026-01-05', 120);
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('150.00'); // 2h x 60 x 1.25
  });

  it('⭐ a manager may approve LESS than was worked, and only that is paid', async () => {
    const f = await withPendingOt('otpartial', 120);
    await approveOt(f, '2026-01-05', 60);
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('75.00'); // 1h x 60 x 1.25
  });

  it('⭐ T-744: overtime filed ABOVE the clock is paid in full (no cap at the clock — errands, off-site work)', async () => {
    const f = await withPendingOt('otinflate', 120);
    await approveOt(f, '2026-01-05', 600);
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('750.00'); // 10h x 60 x 1.25 — the 600 filed, not the 120 the clock showed
  });

  it('⭐ approving ZERO is a real decision, and pays zero', async () => {
    const f = await withPendingOt('otzero', 120);
    await approveOt(f, '2026-01-05', 0);
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('0.00');
  });

  it('⛔ the DATABASE refuses an overtime approval carrying no minutes', async () => {
    const f = await withPendingOt('otshape', 120);
    const sessionId = await aSession(f, f.adminId);
    await expect(sql`
      insert into attendance_adjustments
        (org_id, store_id, employment_id, shift_day, kind, decided_by_session_id, decided_by_person_id)
      values (${f.orgId}, ${f.storeId}, ${f.employmentId}, '2026-01-05', 'overtime_approved',
              ${sessionId}, ${f.adminId})`,
    ).rejects.toThrow(/attendance_adjustments_payload_shape_check/);
  });

  it('⭐ and unapproved overtime is SURFACED, not silently dropped', async () => {
    const f = await withPendingOt('otvisible', 120);
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.unapprovedOtMinutes).toBe(120);
    expect(p.slips[0]!.unapprovedOtMinutes).toBe(120);
    expect(p.slips[0]!.otPay).toBe('0.00');
  });
});

// =====================================================================================

/**
 * ⛔ **T-194 / DEF-111 — a day that credits nothing must pay nothing, and must not be frozen.**
 *
 * `computeDay` zeroes the minutes of a sub-half-day stint — *"Below the half-day bar there is NO
 * DAY"* — and leaves `isHalfDay` **false**, because the flag means "credited HALF a day", not
 * "credited less than one". `unitsFor` read the flag alone and paid a FULL daily rate. 31 of 560
 * sessions in the live golden corpus land in that branch; three are under five minutes.
 *
 * ⭐ The half of this that is not arithmetic: such a day is **entirely pending overtime**, and
 * freezing it at ₱0 would put it permanently beyond `recordAdjustment`. The stint would be
 * destroyed rather than deferred.
 */
describe('⛔ DEF-111 — a zero-credit day, and the overtime that must survive it', () => {
  async function withZeroCreditDay(hint: string, otMinutes = 240) {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, {
        employmentId: f.employmentId, storeId: f.storeId,
        basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01',
      }));
    // A four-hour stint: below the 5h half-day bar, so no day is credited and the whole of it is
    // raised as pending overtime for a manager to accept.
    const zero = await addDay(f, '2026-01-05', { computedMinutes: 0, isHalfDay: false, ot: otMinutes, status: 'computed' });
    const full = await addDay(f, '2026-01-06');
    return { f, zero, full };
  }

  it('⛔ is HELD, not paid — and the run pays only the real day', async () => {
    const { f } = await withZeroCreditDay('zcheld');
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.heldZeroCreditDays).toBe(1);
    expect(p.slips[0]!.daysWorked).toBe(1);
    expect(p.slips[0]!.basicPay).toBe('540.00'); // ⛔ NOT 1080 — the zero day is not a day
  });

  it('⭐⭐ and posting does NOT freeze it — this is what stops the overtime being destroyed', async () => {
    const { f, zero, full } = await withZeroCreditDay('zcfreeze');
    const out = await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    const rows = await sql<{ id: string; frozen_at: string | null; frozen_by_pay_run_id: string | null }[]>`
      select id::text, frozen_at, frozen_by_pay_run_id::text from attendance_days
      where id = any(${[zero, full]}::uuid[])`;
    const held = rows.find((r) => r.id === zero)!;
    const paid = rows.find((r) => r.id === full)!;
    expect(held.frozen_at).toBeNull();
    expect(held.frozen_by_pay_run_id).toBeNull();
    expect(paid.frozen_by_pay_run_id).toBe(out.runId);
  });

  it('⭐⭐⭐ the held day is paid by the NEXT run once approved — nothing was lost', async () => {
    const { f } = await withZeroCreditDay('zcnextrun');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));

    // The manager finally decides: all four hours are accepted.
    await approveOt(f, '2026-01-05', 240);

    const p2 = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p2.heldZeroCreditDays).toBe(0);
    // ⭐ No basic day — the stint pays through overtime alone: 4h / 9h x 1.25 x 540 = 300.00
    expect(p2.slips[0]!.daysWorked).toBe(0);
    expect(p2.slips[0]!.basicPay).toBe('0.00');
    expect(p2.slips[0]!.otPay).toBe('300.00');
  });

  it('⭐ a decision of ZERO settles the day — it is paid at nil AND frozen', async () => {
    const { f, zero } = await withZeroCreditDay('zcdecidedzero');
    await approveOt(f, '2026-01-05', 0); // a manager looked and approved nothing
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.heldZeroCreditDays).toBe(0); // ⛔ null is undecided; 0 is a DECISION

    const out = await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    const [row] = await sql<{ frozen_by_pay_run_id: string | null }[]>`
      select frozen_by_pay_run_id::text from attendance_days where id = ${zero}`;
    expect(row!.frozen_by_pay_run_id).toBe(out.runId);
  });

  it('⭐ a held day\'s overtime is still SURFACED — it is what the manager must act on', async () => {
    const { f } = await withZeroCreditDay('zcsurfaced');
    const p = await asOrg(f.orgId, (tx) =>
      previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.unapprovedOtMinutes).toBe(240);
  });

  it('⭐ the trial balance still ties when a run contains a held day', async () => {
    const { f } = await withZeroCreditDay('zctb');
    await asOrg(f.orgId, (tx) =>
      postPayRun(tx, f.admin, { storeId: f.storeId, ...period, moneyAccountId: f.officeAccountId }));
    const [row] = await sql<{ diff: string }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::text as diff
      from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.org_id = ${f.orgId} and e.status <> 'draft'`;
    expect(Number(row!.diff)).toBe(0);
  });
});

// =====================================================================================

describe('T-660 - hours-first days reach payroll only as approved OT, and lateness is never deducted', () => {
  async function rated(hint: string) {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    return f;
  }

  it('pending OT the app raised (early arrival 50) pays nothing until a manager approves it, then pays the approved part only', async () => {
    const f = await rated('t660ot');
    await addDay(f, '2026-01-05', { ot: 50 });
    const before = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(before.slips[0]!.otPay).toBe('0.00');

    await approveOt(f, '2026-01-05', 50);
    const after = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(after.slips[0]!.otPay).not.toBe('0.00');
  });

  it('T-744: no cap at the clock — approving 300 against 50 pending pays the 300', async () => {
    const f = await rated('t660cap');
    await addDay(f, '2026-01-05', { ot: 50 });
    await approveOt(f, '2026-01-05', 300);
    const capped = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));

    const g = await rated('t660cap2');
    await addDay(g, '2026-01-05', { ot: 50 });
    await approveOt(g, '2026-01-05', 50);
    const exact = await asOrg(g.orgId, (tx) => previewPayRun(tx, g.admin, { storeId: g.storeId, ...period }));
    expect(capped.slips[0]!.otPay).not.toBe(exact.slips[0]!.otPay);
    expect(Number(capped.slips[0]!.otPay)).toBeGreaterThan(Number(exact.slips[0]!.otPay));
  });

  it('a manager decision of zero on pending OT pays nothing', async () => {
    const f = await rated('t660zero');
    await addDay(f, '2026-01-05', { ot: 110 });
    await approveOt(f, '2026-01-05', 0);
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('0.00');
  });

  it('late minutes are recorded and never deducted: a whole day 10 minutes late pays the full daily rate', async () => {
    const f = await rated('t660late');
    const dayId = await addDay(f, '2026-01-05', { computedMinutes: 530 });
    await sql`update attendance_days set late_minutes = 10, late_chargeable_minutes = 10 where id = ${dayId}`;
    const g = await rated('t660ontime');
    await addDay(g, '2026-01-05', { computedMinutes: 540 });
    const late = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    const onTime = await asOrg(g.orgId, (tx) => previewPayRun(tx, g.admin, { storeId: g.storeId, ...period }));
    expect(late.slips[0]!.basicPay).toBe(onTime.slips[0]!.basicPay);
    expect(late.slips[0]!.basicPay).toBe('540.00');
  });
});

// =====================================================================================

describe('T-660 amendment (Ian, 30 Nov) - a short whole day is deducted at the minute rate unless a manager approved the early out', () => {
  // 540.00 a day over 9 required hours = 1.00 a minute, so the pesos read as the minutes.
  async function rated(hint: string) {
    const f = await fixture(hint);
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    return f;
  }
  const preview = (f: Fixture) => asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));

  it('undecided (within the threshold): the day is held in review, not paid, and counted', async () => {
    const f = await rated('t660shortu');
    await addDay(f, '2026-01-05', { status: 'needs_review', computedMinutes: 520, short: 20, shortDecision: null });
    const p = await preview(f);
    expect(p.needsReviewDays).toBe(1);
    expect(p.slips).toHaveLength(0);
  });

  it('Deduct: 20 minutes short comes off the day: 540.00 becomes 520.00', async () => {
    const f = await rated('t660shortd');
    await addDay(f, '2026-01-05', { status: 'computed', computedMinutes: 520, short: 20, shortDecision: 'deduct' });
    const p = await preview(f);
    expect(p.slips[0]!.basicPay).toBe('520.00');
    expect(p.slips[0]!.shortDeductMinutes).toBe(20);
    expect(p.slips[0]!.shortDeductPay).toBe('20.00');
    expect(p.slips[0]!.grossPay).toBe('520.00');
  });

  it('Approve early out: the same short day pays the full 540.00', async () => {
    const f = await rated('t660shorta');
    await addDay(f, '2026-01-05', { status: 'computed', computedMinutes: 520, short: 20, shortDecision: 'approved' });
    const p = await preview(f);
    expect(p.slips[0]!.basicPay).toBe('540.00');
    expect(p.slips[0]!.shortDeductMinutes).toBe(0);
  });

  it('1 h 50 short with no decision at all (over the threshold) is deducted automatically: 540.00 becomes 430.00', async () => {
    const f = await rated('t660shortauto');
    await addDay(f, '2026-01-05', { status: 'computed', computedMinutes: 430, short: 110, shortDecision: null });
    const p = await preview(f);
    expect(p.needsReviewDays).toBe(0);
    expect(p.slips[0]!.basicPay).toBe('430.00');
  });

  it('a day that is not short is untouched, and the deduction is per day: two short days add up', async () => {
    const f = await rated('t660shorttwo');
    await addDay(f, '2026-01-05', { status: 'computed', computedMinutes: 540 });
    await addDay(f, '2026-01-06', { status: 'computed', computedMinutes: 510, short: 30, shortDecision: 'deduct' });
    await addDay(f, '2026-01-07', { status: 'computed', computedMinutes: 450, short: 90, shortDecision: null });
    const p = await preview(f);
    expect(p.slips[0]!.basicPay).toBe(String((540 * 3 - 30 - 90).toFixed(2)));
  });

  it('the deduction is only minutes not worked and never more than the day: a rate-priced day cannot go below zero', async () => {
    const f = await rated('t660shortcap');
    await addDay(f, '2026-01-05', { status: 'computed', computedMinutes: 10, short: 700, shortDecision: null });
    const p = await preview(f);
    expect(Number(p.slips[0]!.basicPay)).toBeGreaterThanOrEqual(0);
  });
});

describe('T-744 — filed overtime is paid in full, never capped at the clock (Ian, 19 Dec 2026)', () => {
  it('approved 120 against a clock of 30 pays 120 (2h x 60 x 1.25 = 150.00)', async () => {
    const f = await fixture('t744a');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05', { ot: 30 });
    await approveOt(f, '2026-01-05', 120);
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('150.00');
  });

  it('approved 60 against a clock of 0 pays 60 (1h x 60 x 1.25 = 75.00)', async () => {
    const f = await fixture('t744b');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05', { ot: 0 });
    await approveOt(f, '2026-01-05', 60);
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('75.00');
  });

  it('nobody decided (approved null) pays 0 even with a clock of 120', async () => {
    const f = await fixture('t744c');
    await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.employmentId, storeId: f.storeId, basis: 'daily', amount: '540.00', effectiveFrom: '2026-01-01' }));
    await addDay(f, '2026-01-05', { ot: 120 });
    const p = await asOrg(f.orgId, (tx) => previewPayRun(tx, f.admin, { storeId: f.storeId, ...period }));
    expect(p.slips[0]!.otPay).toBe('0.00');
  });
});
