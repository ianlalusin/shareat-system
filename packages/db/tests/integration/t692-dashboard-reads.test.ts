import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-692 - the dashboard's new reads: own days (`listForPerson`: ONE person, never a colleague), who is on shift now with names (`onShiftNow`: store-bounded),
 * and the SQL of the other new reads runs (an empty org answers zero, never "all"). Row 173: the number a tile shows is what these functions return.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
}

import { toBusinessDate } from '@shareat/core/datetime';
import { closeDb, attendanceDaysRepo, cashRequestsRepo, commissaryKpisRepo, leaveRepo, posChangeRequestRepo, posV2Repo, remittanceRepo, salesDaysRepo, tillShiftsRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function newOrg(hint: string) {
  const code = uid(`t387s5-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (h: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(h)}, ${`Store ${h}`}) returning id`;
    await sql`insert into store_attendance_config (org_id, store_id, effective_from, required_hours_per_shift, overtime_multiplier, night_diff_multiplier, overtime_mode)
              values (${orgId}, ${s!.id}, '2020-01-01', '9', '1.25', '1.10', 'multiplier')`;
    return s!.id;
  };
  return { orgId, mkStore };
}

/** An attendance day inserted directly (the repos under test only read). One employment per person per call. */
async function addDay(orgId: string, storeId: string, shiftDay: string, status: string, name = uid('w'), personId?: string): Promise<string> {
  const p = personId ? [{ id: personId }] : await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
  const [adminP] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${uid('a')}) returning id`;
  const [existing] = personId ? await sql<{ id: string }[]>`select id from employments where person_id = ${personId} and store_id = ${storeId} limit 1` : [];
  const [emp] = existing ? [existing] : await sql<{ id: string }[]>`
    insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
    values (${orgId}, ${p[0]!.id}, ${storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, '2020-01-01', 'regular', ${adminP!.id}) returning id`;
  const [cfg] = await sql<{ id: string }[]>`select id from store_attendance_config where store_id = ${storeId} limit 1`;
  await sql`
    insert into attendance_days (org_id, store_id, person_id, employment_id, shift_day, attendance_config_id, anchor_mode,
                                 status, computed_minutes, is_half_day, pending_ot_minutes, night_diff_minutes,
                                 holiday_minutes, is_holiday, holiday_type)
    values (${orgId}, ${storeId}, ${p[0]!.id}, ${emp!.id}, ${shiftDay}, ${cfg!.id}, 'exact', ${status}, 0, false, 0, 0, 0, false, null)`;
  return p[0]!.id;
}


const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

describe('T-692 - attendanceDaysRepo.listForPerson (own days)', () => {
  it("returns ONE person's days in range, newest first, and never a colleague's at the same store", async () => {
    const o = await newOrg('own');
    const a = await o.mkStore('a');
    const today = toBusinessDate();
    const me = await addDay(o.orgId, a, today, 'open', 'Me');
    await addDay(o.orgId, a, addDays(today, -1), 'computed', 'x', me);
    await addDay(o.orgId, a, today, 'open', 'Colleague');
    const rows = await asOrg(o.orgId, (tx) => attendanceDaysRepo.listForPerson(tx, o.orgId, me, addDays(today, -6), today));
    expect(rows.map((r) => r.shiftDay)).toEqual([today, addDays(today, -1)]);
    expect(rows[0]!.status).toBe('open');
  });
  it('the range is honoured (a day before it is not returned)', async () => {
    const o = await newOrg('range');
    const a = await o.mkStore('a');
    const today = toBusinessDate();
    const me = await addDay(o.orgId, a, addDays(today, -10), 'computed');
    expect(await asOrg(o.orgId, (tx) => attendanceDaysRepo.listForPerson(tx, o.orgId, me, addDays(today, -6), today))).toEqual([]);
  });
  it("RLS: another org's person id returns nothing", async () => {
    const mine = await newOrg('m');
    const theirs = await newOrg('t');
    const ts = await theirs.mkStore('x');
    const today = toBusinessDate();
    const them = await addDay(theirs.orgId, ts, today, 'open');
    expect(await asOrg(mine.orgId, (tx) => attendanceDaysRepo.listForPerson(tx, mine.orgId, them, today, today))).toEqual([]);
  });
});

describe('T-692 - attendanceDaysRepo.onShiftNow (names, store-bounded) ties to countOpenToday', () => {
  it('lists the open people at the stores asked, and the list length equals the count the owner sees', async () => {
    const o = await newOrg('shift');
    const a = await o.mkStore('a');
    const b = await o.mkStore('b');
    const today = toBusinessDate();
    await addDay(o.orgId, a, today, 'open', 'Ana');
    await addDay(o.orgId, a, today, 'open', 'Ben');
    await addDay(o.orgId, a, today, 'computed', 'Done');
    await addDay(o.orgId, b, today, 'open', 'Other store');
    const rows = await asOrg(o.orgId, (tx) => attendanceDaysRepo.onShiftNow(tx, o.orgId, [a]));
    expect(rows.map((r) => r.personName)).toEqual(['Ana', 'Ben']);
    expect(rows).toHaveLength(await asOrg(o.orgId, (tx) => attendanceDaysRepo.countOpenToday(tx, o.orgId, [a])));
    expect(await asOrg(o.orgId, (tx) => attendanceDaysRepo.onShiftNow(tx, o.orgId, []))).toEqual([]);
  });
});

describe('T-692 - the other new reads run, and an empty list is zero, never "all"', () => {
  it('counts and own-lists answer zero on an empty org', async () => {
    const o = await newOrg('empty');
    const a = await o.mkStore('a');
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${o.orgId}, ${uid('p')}) returning id`;
    const day = toBusinessDate();
    await asOrg(o.orgId, async (tx) => {
      expect(await leaveRepo.countPendingAtStores(tx, o.orgId, [a])).toBe(0);
      expect(await leaveRepo.countPendingAtStores(tx, o.orgId, [])).toBe(0);
      expect(await cashRequestsRepo.countAwaitingDecision(tx, o.orgId, [a])).toBe(0);
      expect(await cashRequestsRepo.countAwaitingDecision(tx, o.orgId, [])).toBe(0);
      expect(await cashRequestsRepo.openOfCreator(tx, o.orgId, p!.id)).toEqual([]);
      expect(await posV2Repo.receiptTotalsOfCashierSinceClose(tx, o.orgId, [a], p!.id)).toEqual({ count: 0, total: '0.00' });
      expect(await posV2Repo.receiptTotalsOfCashierSinceClose(tx, o.orgId, [], p!.id)).toEqual({ count: 0, total: '0.00' });
      expect(await posV2Repo.listOpenSessionsOfStores(tx, o.orgId, [a])).toEqual([]);
      expect(await posV2Repo.countQueuedLinesOfStores(tx, o.orgId, [a])).toBe(0);
      expect(await posV2Repo.countQueuedLinesOfStores(tx, o.orgId, [])).toBe(0);
      expect(await posChangeRequestRepo.countPendingOfStores(tx, o.orgId, [a])).toBe(0);
      expect(await posChangeRequestRepo.countPendingOfStores(tx, o.orgId, [])).toBe(0);
      expect(await salesDaysRepo.countSubmittedAtStores(tx, o.orgId, [a])).toBe(0);
      expect(await salesDaysRepo.countSubmittedAtStores(tx, o.orgId, [])).toBe(0);
      expect(await tillShiftsRepo.openShiftsForStores(tx, o.orgId, [a])).toEqual([]);
      expect(await tillShiftsRepo.openShiftsForStores(tx, o.orgId, [])).toEqual([]);
      expect(await tillShiftsRepo.countMomentsOfShifts(tx, [])).toEqual([]);
      expect(await remittanceRepo.endDayReportsForStores(tx, o.orgId, { storeIds: [a], upTo: day })).toEqual([]);
      expect(await remittanceRepo.endDayReportsForStores(tx, o.orgId, { storeIds: [], upTo: day })).toEqual([]);
      expect((await commissaryKpisRepo.openDisputes(tx, { orgId: o.orgId, storeIds: [] })).count).toBe(0);
      expect(await commissaryKpisRepo.inFlightOrders(tx, { orgId: o.orgId, storeIds: [] })).toEqual([]);
      expect(await attendanceDaysRepo.reviewQueueCount(tx, o.orgId, [a], day, day)).toBe(0);
    });
  });
});
