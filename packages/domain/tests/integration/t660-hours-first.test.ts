import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-660 - hours-first attendance, through the transactional shell: the mode lives on the effective-dated store config, so a switch
 * only judges days on or after its date; a store left on the scanner modes is untouched; the DATABASE accepts the new value and
 * refuses a made-up one (migration 0298).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
}

import { APP_ROLE, closeDb, payrollRepo, transaction, type Tx } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import {
  addShiftDays,
  adjudicateDay,
  attendanceReviewQueue,
  recordAdjustment,
  createEmployment,
  recordPunch,
  seedAttendanceConfig,
  seedCanonicalPositions,
  shiftDayRange,
  supersedeConfig,
  toShiftDay,
} from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  await sql.end();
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

// Yesterday and the day before, so every punch is in the past and inside the 72-hour late-arrival threshold.
const YESTERDAY = toShiftDay(new Date(Date.now() - 24 * 3_600_000));
const DAY_BEFORE = addShiftDays(YESTERDAY, -1);
const atOn = (day: typeof YESTERDAY, hour: number, minute = 0) =>
  new Date(shiftDayRange(day).start.getTime() + (((((hour - 5) % 24) + 24) % 24) * 60 + minute) * 60_000);

async function fixture(hint: string) {
  const code = uid(`hf-${hint}`);
  const [org] = await sql<{ id: string }[]>`
    insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const [admin] = await sql<{ id: string }[]>`
    insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${admin!.id}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${admin!.id}, ${store!.id})`;
  const [worker] = await sql<{ id: string }[]>`
    insert into persons (org_id, display_name) values (${orgId}, 'Maria Santos') returning id`;
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  const a: Actor = { personId: admin!.id, orgId };
  const employment = await asOrg(orgId, (tx) =>
    createEmployment(tx, a, { storeId: store!.id, personId: worker!.id, employmentStatus: 'regular', startedOn: '2026-01-05' }),
  );
  // The store grid is the stock one: it has no 12 o'clock, so a 12:10 clock-in is off-grid.
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId: store!.id, effectiveFrom: '2026-01-01' }));
  return { orgId, storeId: store!.id, admin: a, employment };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const punchAt = (f: Fixture, when: Date, intent: 'in' | 'out' | 'break_start' | 'break_end') =>
  asOrg(f.orgId, (tx) =>
    recordPunch(tx, { clientPunchId: uid('cp'), employmentId: f.employment.id, occurredAt: when, method: 'qr', assertedIntent: intent, source: 'online' }),
  );
const judge = (f: Fixture, day: typeof YESTERDAY) =>
  asOrg(f.orgId, (tx) => adjudicateDay(tx, { employmentId: f.employment.id, shiftDay: day }));

describe('T-660 - the mode switch is effective-dated', () => {
  it('a day before the switch keeps the anchor rules; a day on or after it is read from the clock-out', async () => {
    const f = await fixture('switch');
    // The earlier day is judged under the scanner config before the switch exists.
    await punchAt(f, atOn(DAY_BEFORE, 12, 10), 'in');
    await punchAt(f, atOn(DAY_BEFORE, 21), 'out');
    const before = await judge(f, DAY_BEFORE);
    expect(before.anomalies).toContain('start_not_allowed');
    expect(before.anchorMode).not.toBe('exact');

    await asOrg(f.orgId, (tx) =>
      supersedeConfig(tx, f.admin, { storeId: f.storeId, effectiveFrom: YESTERDAY, changes: { timeMode: 'hours_first' } }),
    );
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 21), 'out');
    const after = await judge(f, YESTERDAY);
    expect(after.anomalies).not.toContain('start_not_allowed');
    // 10 minutes short is within the default 30-minute threshold, so a manager decides (Ian, 30 Nov).
    expect(after).toMatchObject({ isHalfDay: false, lateMinutes: 10, computedMinutes: 530, shortMinutes: 10, pendingOtMinutes: 0, status: 'needs_review' });
    expect((after.explain as string[]).join(' ')).toContain('Whole day, 12:00 PM–9:00 PM. 10 min late.');

    // Re-judging the earlier day after the switch does not change it: its config is the one in force on its own date.
    const again = await judge(f, DAY_BEFORE);
    expect(again.attendanceConfigId).toBe(before.attendanceConfigId);
    expect(again.anomalies).toContain('start_not_allowed');
    expect(again.anchorMode).toBe(before.anchorMode);
  });

  it('a store never switched keeps the scanner result for the same punches', async () => {
    const f = await fixture('scanner');
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 21), 'out');
    const d = await judge(f, YESTERDAY);
    expect(d.anomalies).toContain('start_not_allowed');
  });
});

describe('T-660 - the database knows the new mode', () => {
  it('accepts hours_first and refuses a value that is not a mode', async () => {
    const f = await fixture('check');
    // A second store with no config yet, so the live-config uniqueness is not what is being tested.
    const [bare] = await sql<{ id: string }[]>`
      insert into stores (org_id, code, name) values (${f.orgId}, ${uid('bare')}, 'Bare') returning id`;
    await expect(sql`
      insert into store_attendance_config (org_id, store_id, effective_from, time_mode)
      values (${f.orgId}, ${bare!.id}, '2026-03-01', 'whenever')`,
    ).rejects.toThrow(/store_attendance_config_time_mode_check/);
    const [row] = await sql<{ time_mode: string }[]>`
      insert into store_attendance_config (org_id, store_id, effective_from, time_mode)
      values (${f.orgId}, ${bare!.id}, '2026-03-01', 'hours_first') returning time_mode`;
    expect(row!.time_mode).toBe('hours_first');
  });
});

// ---- T-660 amendment (Ian, 30 Nov 2026): a short whole day and the store's confirm threshold ---------------------------------

async function hfFixture(hint: string, threshold?: number) {
  const f = await fixture(hint);
  await asOrg(f.orgId, (tx) =>
    supersedeConfig(tx, f.admin, {
      storeId: f.storeId,
      effectiveFrom: DAY_BEFORE,
      changes: { timeMode: 'hours_first', ...(threshold === undefined ? {} : { shortConfirmThresholdMinutes: threshold }) },
    }),
  );
  const [cred] = await sql<{ id: string }[]>`
    insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
    values (${f.admin.personId}, 'pin', ${f.storeId}, ${uid('h')}, ${uid('l')}) returning id`;
  const [s] = await sql<{ id: string }[]>`
    insert into sessions (token_hash, person_id, credential_id, credential_kind, store_id, expires_at)
    values (${uid('t')}, ${f.admin.personId}, ${cred!.id}, 'pin', ${f.storeId}, now() + interval '12 hours') returning id`;
  return { ...f, sessionId: s!.id };
}
type HfFixture = Awaited<ReturnType<typeof hfFixture>>;

const decideShort = (f: HfFixture, day: typeof YESTERDAY, shortDecision: string, actor: Actor = f.admin) =>
  asOrg(f.orgId, (tx) =>
    recordAdjustment(tx, actor, { employmentId: f.employment.id, shiftDay: day, kind: 'short_decision', shortDecision, sessionId: f.sessionId }),
  );
const payable = (f: HfFixture, day: typeof YESTERDAY) =>
  asOrg(f.orgId, (tx) => payrollRepo.payableDays(tx, f.orgId, { storeId: f.storeId, from: day, to: day }));
const dayRow = async (f: HfFixture, day: typeof YESTERDAY) => {
  const [r] = await sql<{ status: string; short_minutes: number; short_decision: string | null; anomalies: string[] }[]>`
    select status, short_minutes, short_decision, anomalies from attendance_days where employment_id = ${f.employment.id} and shift_day = ${day}`;
  return r!;
};

describe('T-660 amendment - short within the threshold waits for a manager, and the decision reaches payroll', () => {
  it('20 min short (threshold 30): held in review and in the queue; Deduct releases it with 20 to deduct; Approve early out pays full', async () => {
    const f = await hfFixture('short20');
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 20, 50), 'out');
    const d = await judge(f, YESTERDAY);
    expect(d).toMatchObject({ status: 'needs_review', shortMinutes: 20, shortDecision: null });
    expect(d.anomalies).toEqual(['short_needs_decision']);
    expect(await payable(f, YESTERDAY)).toHaveLength(0);
    const queue = await asOrg(f.orgId, (tx) => attendanceReviewQueue(tx, f.admin, { storeId: f.storeId, from: YESTERDAY, to: YESTERDAY }));
    expect(queue).toHaveLength(1);
    expect(queue[0]!.reasons).toContain('short_needs_decision');
    expect(queue[0]!.reasons).not.toContain('needs_review');

    await decideShort(f, YESTERDAY, 'deduct');
    expect(await dayRow(f, YESTERDAY)).toMatchObject({ status: 'computed', short_minutes: 20, short_decision: 'deduct', anomalies: [] });
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: 20 });
    const queue2 = await asOrg(f.orgId, (tx) => attendanceReviewQueue(tx, f.admin, { storeId: f.storeId, from: YESTERDAY, to: YESTERDAY }));
    expect(queue2.flatMap((q) => q.reasons)).not.toContain('short_needs_decision');

    // Changing the call supersedes it (audited): the earlier row is kept, the live one is the new word.
    await decideShort(f, YESTERDAY, 'approved');
    expect(await dayRow(f, YESTERDAY)).toMatchObject({ status: 'computed', short_decision: 'approved' });
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: 0 });
    const rows = await sql<{ short_decision: string; superseded_by_adjustment_id: string | null; decided_by_person_id: string }[]>`
      select short_decision, superseded_by_adjustment_id, decided_by_person_id from attendance_adjustments
       where employment_id = ${f.employment.id} and shift_day = ${YESTERDAY} and kind = 'short_decision' order by created_at`;
    expect(rows.map((r) => r.short_decision)).toEqual(['deduct', 'approved']);
    expect(rows[0]!.superseded_by_adjustment_id).not.toBeNull();
    expect(rows[1]!.superseded_by_adjustment_id).toBeNull();
    expect(rows[1]!.decided_by_person_id).toBe(f.admin.personId);
  });

  it('1 h 50 short: deducted automatically, no decision asked, payable at once; a decision on it is refused in plain words', async () => {
    const f = await hfFixture('short110');
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 19, 20), 'out');
    const d = await judge(f, YESTERDAY);
    expect(d).toMatchObject({ status: 'computed', shortMinutes: 110, shortDecision: null });
    expect(d.anomalies).toEqual([]);
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: 110 });
    await expect(decideShort(f, YESTERDAY, 'approved')).rejects.toThrow(/deducted automatically/);
  });

  it('a decision is refused without the capability, on a day that is not short, and with a made-up word', async () => {
    const f = await hfFixture('shortgate');
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 20, 50), 'out');
    await judge(f, YESTERDAY);
    // The worker (a staff member with no attendance capability) cannot decide it.
    const staff: Actor = { personId: f.employment.personId, orgId: f.orgId };
    await expect(decideShort(f, YESTERDAY, 'approved', staff)).rejects.toBeInstanceOf(AuthorizationError);
    expect((await dayRow(f, YESTERDAY)).short_decision).toBeNull();
    await expect(decideShort(f, YESTERDAY, 'maybe')).rejects.toThrow(/Deduct.*Approve early out/);

    const g = await hfFixture('shortfull');
    await punchAt(g, atOn(YESTERDAY, 12), 'in');
    await punchAt(g, atOn(YESTERDAY, 21), 'out');
    await judge(g, YESTERDAY);
    await expect(decideShort(g, YESTERDAY, 'deduct')).rejects.toThrow(/not short/);
  });

  it('the threshold is effective-dated: a change from YESTERDAY judges that day, and the day before keeps the old threshold', async () => {
    const f = await hfFixture('shortdated', 30);
    await punchAt(f, atOn(DAY_BEFORE, 12, 10), 'in');
    await punchAt(f, atOn(DAY_BEFORE, 20, 50), 'out');
    const before = await judge(f, DAY_BEFORE);
    expect(before.status).toBe('needs_review');

    await asOrg(f.orgId, (tx) =>
      supersedeConfig(tx, f.admin, { storeId: f.storeId, effectiveFrom: YESTERDAY, changes: { shortConfirmThresholdMinutes: 10 } }),
    );
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 20, 50), 'out');
    const after = await judge(f, YESTERDAY);
    expect(after).toMatchObject({ status: 'computed', shortMinutes: 20 });
    expect(after.anomalies).toEqual([]);

    const again = await judge(f, DAY_BEFORE);
    expect(again.status).toBe('needs_review');
    expect(again.attendanceConfigId).toBe(before.attendanceConfigId);
  });

  it('the setting is held at 0..240 by the database and by the screen parser', async () => {
    const f = await hfFixture('shortrange');
    await expect(
      asOrg(f.orgId, (tx) => supersedeConfig(tx, f.admin, { storeId: f.storeId, effectiveFrom: YESTERDAY, changes: { shortConfirmThresholdMinutes: '241' } })),
    ).rejects.toThrow(/confirm/i);
    const [bare] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${uid('bare')}, 'Bare') returning id`;
    await expect(sql`
      insert into store_attendance_config (org_id, store_id, effective_from, short_confirm_threshold_minutes)
      values (${f.orgId}, ${bare!.id}, '2026-03-01', 241)`).rejects.toThrow(/store_attendance_config_short_confirm_threshold_check/);
    const [ok] = await sql<{ t: number }[]>`
      insert into store_attendance_config (org_id, store_id, effective_from, short_confirm_threshold_minutes)
      values (${f.orgId}, ${bare!.id}, '2026-03-01', 0) returning short_confirm_threshold_minutes as t`;
    expect(ok!.t).toBe(0);
    const [def] = await sql<{ t: number }[]>`select short_confirm_threshold_minutes as t from store_attendance_config where store_id = ${f.storeId} and effective_from = '2026-01-01'`;
    expect(def!.t).toBe(30);
  });
});

describe('T-660 audit fixes - a stale decision never beats the automatic deduction, and verify never settles an open short', () => {
  it('approve at 20 min short, then a correction makes it 90 min short: the stale approval is dropped and payroll deducts 90', async () => {
    const f = await hfFixture('stale');
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 20, 50), 'out');
    await judge(f, YESTERDAY);
    await decideShort(f, YESTERDAY, 'approved');
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: 0 });
    // Correction: a 100-minute break is added, so the day is well over 30 minutes short (threshold 30).
    await punchAt(f, atOn(YESTERDAY, 15, 0), 'break_start');
    await punchAt(f, atOn(YESTERDAY, 16, 40), 'break_end');
    await judge(f, YESTERDAY);
    const d = await dayRow(f, YESTERDAY);
    expect(d.short_minutes).toBeGreaterThan(30);
    expect(d.short_decision).toBeNull();
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: d.short_minutes });
    // Payroll alone does not honour a stored 'approved' beyond the threshold either.
    await sql`update attendance_days set short_decision = 'approved' where employment_id = ${f.employment.id} and shift_day = ${YESTERDAY}`;
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: d.short_minutes });
  });

  it('verify is refused while a short is undecided, and a verified-but-undecided day stays out of the payroll run', async () => {
    const f = await hfFixture('verifyshort');
    await punchAt(f, atOn(YESTERDAY, 12, 10), 'in');
    await punchAt(f, atOn(YESTERDAY, 20, 50), 'out');
    await judge(f, YESTERDAY);
    await expect(
      asOrg(f.orgId, (tx) => recordAdjustment(tx, f.admin, { employmentId: f.employment.id, shiftDay: YESTERDAY, kind: 'verify', sessionId: f.sessionId })),
    ).rejects.toThrow(/Choose Deduct or Approve early out for the short time first\./);
    expect(await payable(f, YESTERDAY)).toHaveLength(0);
    // Defence in depth: even a row that somehow reads verified with no decision is not paid.
    await sql`update attendance_days set status = 'verified', anomalies = '{}' where employment_id = ${f.employment.id} and shift_day = ${YESTERDAY}`;
    expect(await payable(f, YESTERDAY)).toHaveLength(0);
    await decideShort(f, YESTERDAY, 'deduct');
    expect((await payable(f, YESTERDAY))[0]).toMatchObject({ shortDeductMinutes: 20 });
  });
});
