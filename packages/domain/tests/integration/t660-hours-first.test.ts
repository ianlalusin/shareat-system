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

import { APP_ROLE, closeDb, transaction, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import {
  addShiftDays,
  adjudicateDay,
  createEmployment,
  recordPunch,
  seedAttendanceConfig,
  seedCanonicalPositions,
  shiftDayRange,
  supersedeConfig,
  toShiftDay,
} from '@shareat/domain';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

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

const punchAt = (f: Fixture, when: Date, intent: 'in' | 'out') =>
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
    expect(after).toMatchObject({ isHalfDay: false, lateMinutes: 10, computedMinutes: 530, pendingOtMinutes: 0, status: 'computed' });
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
