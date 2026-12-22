import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-712 - shared-staff follow-ups to T-710.
 *   A. the two cross-store recovery callers T-710 left untested: the 13th-month payout and the separation / final pay. A person who owes at Lipa (lent at Lipa) and at Malvar
 *      is paid by MALVAR: the lender's 1230 is credited, the 1250@lender / 2150@collector pair is equal and opposite, FIFO takes the oldest charge first, nothing goes negative,
 *      every entry balances per store, and a void reverses all of it.
 *   B. the race: one person's two attendance days at two stores, adjudicated at the same instant, used to each miss the other's uncommitted row. adjudicateDay now takes a
 *      person-day advisory lock first, so exactly one is credited and the other is refused (manager path) or flagged (ingestor path).
 * (C, the staff-code lock order, is in packages/db/tests/integration/t464-pairing-schema.test.ts.)
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import type { Actor } from '@shareat/auth';
import { adjudicateDay, post13thMonthRun, postSeparation, recordPunch, toShiftDay, void13thMonthRun, voidSeparation } from '@shareat/domain';
import { agree, chargeEntry } from './_fixtures/t519-agreements';
import { fundAccount } from './_fixtures/fund-account';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 8 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

/** One org, stores Lipa + Malvar, an admin scoped to both, and ONE worker employed at both (Malvar's employment ends 2026-06-30 when `malvarEnded`, for the separation). */
async function world(hint: string, malvarEnded = false) {
  const code = uid(`t712-${hint}`);
  const orgId = (await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`)[0]!.id;
  await seedChartOfAccounts(sql, orgId);
  const lipa = (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('LIPA')}, 'Lipa') returning id`)[0]!.id;
  const malvar = (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('MALV')}, 'Malvar') returning id`)[0]!.id;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status)
            select ${orgId}::uuid, d::date, (d + interval '1 month' - interval '1 day')::date, 'open'
              from generate_series('2026-01-01'::date, greatest('2026-12-01'::date, date_trunc('month', now() at time zone 'Asia/Manila')::date), '1 month') d`;
  const mk = async (name: string, role: string) => {
    const p = (await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`)[0]!.id;
    await sql`insert into person_roles (person_id, org_id, role) values (${p}, ${orgId}, ${role})`;
    for (const s of [lipa, malvar]) await sql`insert into person_store_scope (person_id, store_id) values (${p}, ${s})`;
    return p;
  };
  const adminId = await mk('Admin', 'admin');
  const workerId = await mk('Worker', 'staff');
  const staffCode = `SE-${String(100 + (seq % 800))}`;
  const employ = async (storeId: string, ended: boolean) => {
    const e = (
      await sql<{ id: string }[]>`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, ended_on, employment_status, created_by)
      values (${orgId}, ${workerId}, ${storeId}, ${staffCode}, '2026-01-01', ${ended ? '2026-06-30' : null}, ${ended ? 'resigned' : 'regular'}, ${adminId}) returning id`
    )[0]!.id;
    const rate = (
      await sql<{ id: string }[]>`insert into pay_rates (org_id, employment_id, basis, amount, effective_from, created_by) values (${orgId}, ${e}, 'daily', '500.00', '2026-01-01', ${adminId}) returning id`
    )[0]!.id;
    return { employmentId: e, payRateId: rate };
  };
  const eLipa = await employ(lipa, false);
  const eMalvar = await employ(malvar, malvarEnded);
  const office = (
    await sql<{ id: string }[]>`select id from money_accounts where store_id = ${malvar} and instrument = 'cash' and custodian = 'office' and is_foundation`
  )[0]!.id;
  await fundAccount(sql, { orgId, storeId: malvar, code: '1130', amount: '10000000.00' });
  return { orgId, lipa, malvar, adminId, workerId, eLipa, eMalvar, officeMalvar: office, admin: { personId: adminId, orgId } as Actor };
}
type World = Awaited<ReturnType<typeof world>>;

/** Malvar's posted pay period, inserted as an INPUT (the 13th month and the final pay price off it). */
async function malvarPayslip(f: World, basicPay: string) {
  const run = (
    await sql<{ id: string }[]>`
    insert into pay_runs (org_id, store_id, period_start, period_end, status, money_account_id, posted_at, posted_by, created_by)
    values (${f.orgId}, ${f.malvar}, '2026-01-01', '2026-01-15', 'posted', ${f.officeMalvar}, now(), ${f.adminId}, ${f.adminId}) returning id`
  )[0]!.id;
  await sql`insert into payslips (run_id, org_id, employment_id, person_id, pay_rate_id, days_worked, basic_pay, gross_pay, advance_recovered, net_pay)
            values (${run}, ${f.orgId}, ${f.eMalvar.employmentId}, ${f.workerId}, ${f.eMalvar.payRateId}, '1', ${basicPay}, ${basicPay}, '0', ${basicPay})`;
}

/** The worker owes 300 lent at LIPA (older) and 200 lent at MALVAR, each under a signed agreement. Lipa's agreement is recorded first so it is the oldest. */
async function debts(f: World) {
  const lipaCharge = await chargeEntry(sql, { orgId: f.orgId, storeId: f.lipa }, f.workerId, '300.00');
  const lipaAgreement = await agree(sql, { orgId: f.orgId, storeId: f.lipa }, f.admin, f.workerId, lipaCharge, { amount: '300.00' });
  await sleep(25);
  const malvarCharge = await chargeEntry(sql, { orgId: f.orgId, storeId: f.malvar }, f.workerId, '200.00');
  await agree(sql, { orgId: f.orgId, storeId: f.malvar }, f.admin, f.workerId, malvarCharge, { amount: '200.00' });
  return { lipaAgreement: lipaAgreement.id };
}

const owed1230 = async (f: World, storeId: string) =>
  (
    await sql<{ bal: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::text as bal from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where e.org_id = ${f.orgId} and a.code = '1230' and l.party_id = ${f.workerId} and l.store_id = ${storeId} and e.status <> 'draft'`
  )[0]!.bal;
/** debit - credit of one inter-store account at one store, over every live entry (a voided pair nets to 0), or just one entry. */
const pairBal = async (f: World, code: '1250' | '2150', storeId: string, entryId?: string) =>
  (
    await sql<{ bal: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::text as bal from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where e.org_id = ${f.orgId} and a.code = ${code} and l.store_id = ${storeId} and e.status <> 'draft' ${entryId ? sql`and e.id = ${entryId}` : sql``}`
  )[0]!.bal;
const unbalancedStores = (entryId: string) =>
  sql<{ store_id: string; net: string }[]>`select store_id, sum(debit - credit)::text as net from journal_lines where entry_id = ${entryId} group by store_id having sum(debit - credit) <> 0`;
const agreementStatuses = async (f: World) =>
  (await sql<{ status: string }[]>`select status from staff_deduction_agreements where org_id = ${f.orgId} and person_id = ${f.workerId} order by recorded_at`).map((r) => r.status);

// =====================================================================================================================
// A. cross-store recovery in the two callers T-710 left untested
// =====================================================================================================================
type Collector = { name: string; post: (f: World) => Promise<{ entryId: string; void: () => Promise<void> }> };

const THIRTEENTH: Collector = {
  name: '13th-month payout',
  post: async (f) => {
    const out = await asOrg(f.orgId, (tx) => post13thMonthRun(tx, f.admin, { storeId: f.malvar, year: 2026, moneyAccountId: f.officeMalvar }));
    const entryId = (await sql<{ journal_entry_id: string }[]>`select journal_entry_id from thirteenth_month_payouts where run_id = ${out.runId}`)[0]!.journal_entry_id;
    return { entryId, void: async () => void (await asOrg(f.orgId, (tx) => void13thMonthRun(tx, f.admin, { runId: out.runId, reason: 'T-712 void' }))) };
  },
};
const SEPARATION: Collector = {
  name: 'separation / final pay',
  post: async (f) => {
    const out = await asOrg(f.orgId, (tx) =>
      postSeparation(tx, f.admin, {
        storeId: f.malvar,
        employmentId: f.eMalvar.employmentId,
        separationDate: '2026-06-30',
        cause: 'resignation',
        separationPayAmount: '0',
        moneyAccountId: f.officeMalvar,
        clearanceConfirmedBy: f.adminId,
      }),
    );
    const entryId = (await sql<{ journal_entry_id: string }[]>`select journal_entry_id from separations where id = ${out.id}`)[0]!.journal_entry_id;
    return { entryId, void: async () => void (await asOrg(f.orgId, (tx) => voidSeparation(tx, f.admin, { id: out.id, reason: 'T-712 void' }))) };
  },
};

for (const c of [THIRTEENTH, SEPARATION]) {
  describe(`T-712 A: ${c.name} at MALVAR recovers a debt lent at Lipa and at Malvar`, () => {
    it('FULL: 13th month of 1,000 covers both debts - Lipa 300 (oldest) and Malvar 200; both 1230s end at 0, the 1250/2150 pair is 300 equal and opposite, the entry balances per store, and a void puts it all back', async () => {
      const f = await world(`${c.name}-full`, c === SEPARATION);
      await malvarPayslip(f, '12000.00'); // 13th month = 12000 / 12 = 1000
      await debts(f);
      expect(await owed1230(f, f.lipa)).toBe('300.00');
      expect(await owed1230(f, f.malvar)).toBe('200.00');

      const posted = await c.post(f);
      expect(await owed1230(f, f.lipa)).toBe('0.00');
      expect(await owed1230(f, f.malvar)).toBe('0.00'); // neither store is driven negative
      expect(await pairBal(f, '1250', f.lipa, posted.entryId)).toBe('300.00'); // Lipa lent it: Malvar owes Lipa 300
      expect(await pairBal(f, '2150', f.malvar, posted.entryId)).toBe('-300.00');
      expect(await pairBal(f, '1250', f.malvar, posted.entryId)).toBe('0'); // Malvar's own 200 is a plain same-store credit: no pair
      expect(await pairBal(f, '2150', f.lipa, posted.entryId)).toBe('0');
      expect(await unbalancedStores(posted.entryId)).toEqual([]);
      expect(await agreementStatuses(f)).toEqual(['completed', 'completed']);

      await posted.void();
      expect(await owed1230(f, f.lipa)).toBe('300.00'); // the debts are back where they were lent
      expect(await owed1230(f, f.malvar)).toBe('200.00');
      expect(await pairBal(f, '1250', f.lipa)).toBe('0.00'); // the reversal reverses the PAIR too
      expect(await pairBal(f, '2150', f.malvar)).toBe('0.00');
      expect(await agreementStatuses(f)).toEqual(['active', 'active']);
    });

    it('FIFO: a payout of only 150 takes the OLDEST charge first - Lipa\'s - so Lipa falls to 150 and Malvar\'s own 200 is untouched; the pair is 150; nothing is negative; a void reverses it', async () => {
      const f = await world(`${c.name}-fifo`, c === SEPARATION);
      await malvarPayslip(f, '1800.00'); // 13th month = 150
      await debts(f);

      const posted = await c.post(f);
      expect(await owed1230(f, f.lipa)).toBe('150.00');
      expect(await owed1230(f, f.malvar)).toBe('200.00');
      expect(await pairBal(f, '1250', f.lipa, posted.entryId)).toBe('150.00');
      expect(await pairBal(f, '2150', f.malvar, posted.entryId)).toBe('-150.00');
      expect(await unbalancedStores(posted.entryId)).toEqual([]);
      expect(await agreementStatuses(f)).toEqual(['active', 'active']);

      await posted.void();
      expect(await owed1230(f, f.lipa)).toBe('300.00');
      expect(await owed1230(f, f.malvar)).toBe('200.00');
      expect(await pairBal(f, '1250', f.lipa)).toBe('0.00');
      expect(await pairBal(f, '2150', f.malvar)).toBe('0.00');
    });
  });
}

// =====================================================================================================================
// B. the same person's two days, adjudicated at the same instant
// =====================================================================================================================
describe('T-712 B: two stores adjudicate the same person-day at the same instant', () => {
  const DAY = '2026-03-10';

  /** A person with an employment at each of two stores and one committed punch pair 09:00-18:00 on DAY at each. */
  async function racers(hint: string) {
    const f = await world(hint);
    for (const s of [f.lipa, f.malvar]) {
      await sql`insert into store_attendance_config (org_id, store_id, effective_from, required_hours_per_shift, overtime_multiplier, night_diff_multiplier, overtime_mode)
                values (${f.orgId}, ${s}, '2025-01-01', '9', '1.25', '1.10', 'multiplier')`;
    }
    const at = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+08:00`);
    for (const e of [f.eLipa.employmentId, f.eMalvar.employmentId]) {
      for (const [t, intent] of [['09:00', 'in'], ['18:00', 'out']] as const) {
        await asOrg(f.orgId, (tx) => recordPunch(tx, { clientPunchId: uid('cp'), employmentId: e, occurredAt: at(t), method: 'qr', assertedIntent: intent, source: 'online' }));
      }
    }
    return { f, shiftDay: toShiftDay(at('09:00')) };
  }

  /** Both stores adjudicate at once; each holds its transaction OPEN for 400ms after adjudicating, so an unlocked reader would see nothing committed. */
  async function race(f: World, shiftDay: ReturnType<typeof toShiftDay>, onOverlap: 'refuse' | 'flag') {
    const one = (employmentId: string) =>
      asOrg(f.orgId, async (tx) => {
        const day = await adjudicateDay(tx, { employmentId, shiftDay, onOverlap });
        await sleep(400);
        return day;
      }).then(
        (day) => ({ ok: true as const, day }),
        (error: Error & { userMessage?: string }) => ({ ok: false as const, error }),
      );
    return Promise.all([one(f.eLipa.employmentId), one(f.eMalvar.employmentId)]);
  }

  it('manager path (refuse): exactly ONE store is credited, the other is refused, and only one day is written', async () => {
    const { f, shiftDay } = await racers('race-refuse');
    const results = await race(f, shiftDay, 'refuse');
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const lost = results.find((r) => !r.ok)!;
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.error.userMessage ?? pgMessageOf(lost.error)).toMatch(/already credited at another store/);
    const days = await sql<{ status: string }[]>`select status from attendance_days where person_id = ${f.workerId} and shift_day = ${DAY}`;
    expect(days).toHaveLength(1);
  });

  it('flag path (clock-in ingestor / face review): both days exist, exactly ONE is flagged overlaps_other_store (the later one), the other is a clean credit', async () => {
    const { f, shiftDay } = await racers('race-flag');
    const results = await race(f, shiftDay, 'flag');
    expect(results.every((r) => r.ok)).toBe(true);
    const days = await sql<{ anomalies: string[] }[]>`select anomalies from attendance_days where person_id = ${f.workerId} and shift_day = ${DAY}`;
    expect(days).toHaveLength(2);
    expect(days.filter((d) => d.anomalies.includes('overlaps_other_store'))).toHaveLength(1);
  });
});
