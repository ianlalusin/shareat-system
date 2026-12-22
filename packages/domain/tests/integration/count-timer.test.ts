import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * Physical-count TIME LIMIT (Ian, 22 Dec 2026): a count freezes its rooms for a limited time and is then AUTO-CANCELLED by a sweep.
 *
 * Real Postgres (any `_test` database). Every test builds its own org, so nothing here truncates. "Past its time limit" is made by moving `expires_at`
 * (and `opened_at`, the CHECK needs expires > opened) into the past on the row itself, never by waiting and never by an app clock.
 *
 *   1  open: the deadline is the DATABASE clock (`expires_at = opened_at + the limit` exactly), the default comes from the business rule
 *   2  open: above the maximum is refused, in words; the maximum is a business rule too
 *   3  an active count refuses an ordinary stock write and still allows its OWN count_adjustment (DEF-142 intact)
 *   4  past its limit but NOT yet swept: an ordinary write lands and a new count can open on the room (the triggers read expires_at themselves)
 *   5  the sweep cancels it with one audit row (reason expired); a second run, and two at once, change nothing more
 *   6  record / advance / commit on an expired count refuse with the sentence AND cancel it (the cancel is committed, not rolled back)
 *   7  changing a limit rule is audited and takes effect
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb } from '@shareat/db';
import { AuthorizationError } from '@shareat/auth';
import {
  advanceCountSession,
  commitCount,
  COUNT_EXPIRED_REASON,
  countTimeLimits,
  openCountSession,
  recordCount,
  runCountExpirySweepJob,
  setBusinessRule,
} from '@shareat/domain';
import { asOrg, auditRows } from './_fixtures/t511-s5-world';
import { putRule, ruleWorld, today, type RuleWorld } from './_fixtures/t512-rules';
import { testItemCode } from './_fixtures/item-code';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 8 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
const SYSTEM_NAME = 'POS usage pull (system)';
const AUTO_CANCELLED = 'stock.count_auto_cancelled';
const DEFAULT_RULE = 'stock.count_time_limit_default_hours';
const MAX_RULE = 'stock.count_time_limit_max_hours';

interface World extends RuleWorld {
  itemId: string;
  newRoom: () => Promise<string>;
}

async function world(hint: string): Promise<World> {
  const w = await ruleWorld(sql, hint);
  await sql`update stores set stock_model = 'multi_room' where id = ${w.storeId}`;
  const [type] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${w.orgId}, ${uid('T')}, 'Stockroom') returning id`;
  const [item] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by) values (${w.orgId}, ${testItemCode()}, 'Pork', 'raw_material', 'kg', ${w.manager.personId}) returning id`;
  const newRoom = async (): Promise<string> => {
    const [r] = await sql<{ id: string }[]>`
      insert into stock_locations (org_id, store_id, code, name, type_id, created_by)
      values (${w.orgId}, ${w.storeId}, ${uid('R')}, ${uid('Room')}, ${type!.id}, ${w.manager.personId}) returning id`;
    return r!.id;
  };
  return { ...w, itemId: item!.id, newRoom };
}

const open = (w: World, room: string, durationMinutes?: number | null) =>
  asOrg(w.orgId, (tx) =>
    openCountSession(tx, w.manager, { storeId: w.storeId, locationIds: [room], countedOn: today(), ...(durationMinutes === undefined ? {} : { durationMinutes }) }),
  );

async function openOk(w: World, room: string, durationMinutes?: number | null): Promise<string> {
  const r = await open(w, room, durationMinutes);
  if (!r.ok) throw new Error(`open refused: ${r.reason}`);
  return r.sessionId;
}

/** The count is now past its limit, but its status is untouched (still frozen as far as the status says): no sweep, no workflow call. */
const expire = (id: string) =>
  sql`update count_sessions set opened_at = now() - interval '25 hours', expires_at = now() - interval '1 minute' where id = ${id}`;

const row = async (id: string) =>
  (await sql<{ status: string; closed_by: string | null; closed_at: Date | null; expired_at_or_before_close: boolean | null }[]>`
    select status, closed_by::text, closed_at, (closed_at >= expires_at) as expired_at_or_before_close from count_sessions where id = ${id}`)[0]!;

/** An ordinary stock write into a room (the kind of write a freeze exists to stop). */
const stockWrite = (w: World, room: string) =>
  sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
      values (${w.orgId}, ${w.storeId}, ${room}, ${w.itemId}, now(), 1, 'manual_adjustment', 'test', ${crypto.randomUUID()}, ${w.manager.personId})`;

const sweep = (w: World) => runCountExpirySweepJob({ orgIds: [w.orgId] });
const systemPeople = async (w: World) =>
  (await sql<{ n: number }[]>`select count(*)::int as n from persons where org_id = ${w.orgId} and display_name = ${SYSTEM_NAME}`)[0]!.n;

describe('count time limit - opening', () => {
  it('1: the deadline comes from the database clock (exactly opened_at + the limit) and the default from the business rule', async () => {
    const w = await world('open');
    const a = await openOk(w, await w.newRoom());
    const [r1] = await sql<{ exact: boolean }[]>`select (expires_at = opened_at + make_interval(hours => 24)) as exact from count_sessions where id = ${a}`;
    expect(r1!.exact, 'default rule is 24 hours').toBe(true);

    const b = await openOk(w, await w.newRoom(), 90);
    const [r2] = await sql<{ exact: boolean }[]>`select (expires_at = opened_at + make_interval(mins => 90)) as exact from count_sessions where id = ${b}`;
    expect(r2!.exact, 'a typed limit of 90 minutes').toBe(true);

    await putRule(sql, w.orgId, DEFAULT_RULE, '12.000000', '2000-01-01');
    const c = await openOk(w, await w.newRoom());
    const [r3] = await sql<{ exact: boolean }[]>`select (expires_at = opened_at + make_interval(hours => 12)) as exact from count_sessions where id = ${c}`;
    expect(r3!.exact, 'the default follows the rule').toBe(true);
  });

  it('2: above the maximum is refused in words and writes nothing; a default above the maximum is clamped, never refused', async () => {
    const w = await world('max');
    const room = await w.newRoom();
    const tooLong = await open(w, room, 48 * 60 + 1);
    expect(tooLong).toMatchObject({ ok: false });
    expect(tooLong.ok ? '' : tooLong.reason).toMatch(/at most 48 hours/);
    expect(await sql`select 1 from count_sessions where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await open(w, room, 0)).toMatchObject({ ok: false });

    await putRule(sql, w.orgId, DEFAULT_RULE, '100.000000', '2000-01-01');
    await putRule(sql, w.orgId, MAX_RULE, '10.000000', '2000-01-01');
    expect(await asOrg(w.orgId, (tx) => countTimeLimits(tx, w.orgId))).toEqual({ defaultHours: 10, maxHours: 10 });
    const clamped = await openOk(w, room);
    const [r] = await sql<{ exact: boolean }[]>`select (expires_at = opened_at + make_interval(hours => 10)) as exact from count_sessions where id = ${clamped}`;
    expect(r!.exact).toBe(true);
  });
});

describe('count time limit - the freeze while active and after expiry', () => {
  it('3: an active count refuses an ordinary write and allows its own count_adjustment (DEF-142 intact)', async () => {
    const w = await world('active');
    const room = await w.newRoom();
    const id = await openOk(w, room);
    await expect(stockWrite(w, room)).rejects.toThrow(/frozen/);
    await expect(
      sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
          values (${w.orgId}, ${w.storeId}, ${room}, ${w.itemId}, now(), 1, 'count_adjustment', 'count', ${id}, ${w.manager.personId})`,
    ).resolves.toBeDefined();
  });

  it('4: past its limit but not yet swept, the room is free: an ordinary write lands and a new count opens on it', async () => {
    const w = await world('after');
    const room = await w.newRoom();
    const id = await openOk(w, room);
    await expire(id);
    expect((await row(id)).status, 'nothing has touched the status').toBe('open');
    await expect(stockWrite(w, room)).resolves.toBeDefined();
    await expect(open(w, room)).resolves.toMatchObject({ ok: true });
    // its own count_adjustment is no longer exempt either: the count is over
    await expect(
      sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
          values (${w.orgId}, ${w.storeId}, ${room}, ${w.itemId}, now(), 1, 'count_adjustment', 'count', ${id}, ${w.manager.personId})`,
    ).rejects.toThrow(/frozen/); // frozen by the NEW count, which the expired one cannot exempt
  });
});

describe('count time limit - the sweep', () => {
  it('5: cancels an expired count with one audit row; running it again, or twice at once, changes nothing more; lines are kept', async () => {
    const w = await world('sweep');
    const roomExpired = await w.newRoom();
    const roomLive = await w.newRoom();
    const roomDone = await w.newRoom();
    const expired = await openOk(w, roomExpired);
    const live = await openOk(w, roomLive);
    const done = await openOk(w, roomDone);
    expect(await asOrg(w.orgId, (tx) => recordCount(tx, w.manager, { sessionId: expired, itemId: w.itemId, locationId: roomExpired, countedQuantity: '4' }))).toMatchObject({ ok: true });
    await expire(expired);
    // a count that was already cancelled by a person, then looks "past due": the sweep must not touch it or audit it
    await sql`update count_sessions set status = 'cancelled', closed_at = now(), closed_by = ${w.manager.personId} where id = ${done}`;
    await expire(done);
    expect(await systemPeople(w)).toBe(0);

    const first = await sweep(w);
    expect(first.hadFailures).toBe(false);
    expect(first.outcomes).toEqual([{ orgId: w.orgId, ok: true, cancelled: 1 }]);

    const e = await row(expired);
    expect(e.status).toBe('cancelled');
    expect(e.closed_at).not.toBeNull();
    expect(e.expired_at_or_before_close, 'closed_at is the database now, after the deadline').toBe(true);
    const [sys] = await sql<{ id: string }[]>`select id::text from persons where org_id = ${w.orgId} and display_name = ${SYSTEM_NAME}`;
    expect(e.closed_by, 'closed by the system person the other sweeps use').toBe(sys!.id);
    expect((await row(live)).status).toBe('open');
    expect((await row(done)).closed_by, 'the person who cancelled it stays the closer').toBe(w.manager.personId);
    expect(await sql`select 1 from count_lines where session_id = ${expired}`, 'its lines stay as history').toHaveLength(1);

    const audit = await auditRows(sql, w.orgId, AUTO_CANCELLED);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity_id: expired, store_id: w.storeId, actor_person_id: null, source: 'cron', after: { status: 'cancelled', reason: 'expired' } });

    await sweep(w);
    await Promise.all([sweep(w), sweep(w)]);
    expect(await auditRows(sql, w.orgId, AUTO_CANCELLED), 'no second audit row').toHaveLength(1);
    expect(await systemPeople(w), 'one system person').toBe(1);

    // the room is free for a new count
    await expect(open(w, roomExpired)).resolves.toMatchObject({ ok: true });
  });

  it('5b: two sweeps racing over several expired counts cancel each exactly once', async () => {
    const w = await world('race');
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const id = await openOk(w, await w.newRoom());
      await expire(id);
      ids.push(id);
    }
    const results = await Promise.all([sweep(w), sweep(w), sweep(w)]);
    expect(results.every((r) => !r.hadFailures)).toBe(true);
    expect(results.flatMap((r) => r.outcomes).reduce((n, o) => n + (o.cancelled ?? 0), 0)).toBe(4);
    expect(await auditRows(sql, w.orgId, AUTO_CANCELLED)).toHaveLength(4);
    for (const id of ids) expect((await row(id)).status).toBe('cancelled');
  });
});

describe('count time limit - a person touching an expired count', () => {
  /** A counting session (one line recorded), then past its limit and not swept. */
  async function expiredCounting(w: World) {
    const room = await w.newRoom();
    const id = await openOk(w, room);
    expect(await asOrg(w.orgId, (tx) => recordCount(tx, w.manager, { sessionId: id, itemId: w.itemId, locationId: room, countedQuantity: '4' }))).toMatchObject({ ok: true });
    await expire(id);
    return { id, room };
  }
  const cancelledAndAudited = async (w: World, id: string) => {
    // a FRESH read: the cancel must have been committed, not rolled back with a refusal
    expect((await row(id)).status).toBe('cancelled');
    expect((await auditRows(sql, w.orgId, AUTO_CANCELLED)).filter((a) => a.entity_id === id)).toHaveLength(1);
  };

  it('6a: a line edit refuses with the sentence and cancels the count', async () => {
    const w = await world('rec');
    const { id, room } = await expiredCounting(w);
    const r = await asOrg(w.orgId, (tx) => recordCount(tx, w.manager, { sessionId: id, itemId: w.itemId, locationId: room, countedQuantity: '5' }));
    expect(r).toEqual({ ok: false, reason: COUNT_EXPIRED_REASON });
    await cancelledAndAudited(w, id);
    expect((await sql<{ c: string }[]>`select counted_quantity::text as c from count_lines where session_id = ${id}`)[0]!.c, 'the edit did not land').toBe('4.000');
  });

  it('6b: advancing to review refuses with the sentence and cancels the count', async () => {
    const w = await world('adv');
    const { id } = await expiredCounting(w);
    const r = await asOrg(w.orgId, (tx) => advanceCountSession(tx, w.manager, { sessionId: id, to: 'reviewing' }));
    expect(r).toEqual({ ok: false, reason: COUNT_EXPIRED_REASON });
    await cancelledAndAudited(w, id);
  });

  it('6c: committing refuses with the sentence, cancels the count and posts nothing', async () => {
    const w = await world('com');
    const { id } = await expiredCounting(w);
    const r = await asOrg(w.orgId, (tx) => commitCount(tx, w.manager, { sessionId: id }));
    expect(r).toEqual({ ok: false, reason: COUNT_EXPIRED_REASON });
    await cancelledAndAudited(w, id);
    expect(await sql`select 1 from stock_movements where org_id = ${w.orgId} and kind = 'count_adjustment'`).toHaveLength(0);
    expect(await sql`select 1 from journal_entries where org_id = ${w.orgId}`).toHaveLength(0);
  });

  it('6d: a count still inside its limit is untouched by all three', async () => {
    const w = await world('inside');
    const room = await w.newRoom();
    const id = await openOk(w, room);
    expect(await asOrg(w.orgId, (tx) => recordCount(tx, w.manager, { sessionId: id, itemId: w.itemId, locationId: room, countedQuantity: '4' }))).toMatchObject({ ok: true });
    expect(await asOrg(w.orgId, (tx) => advanceCountSession(tx, w.manager, { sessionId: id, to: 'reviewing' }))).toMatchObject({ ok: true });
    expect((await row(id)).status).toBe('reviewing');
    expect(await auditRows(sql, w.orgId, AUTO_CANCELLED)).toHaveLength(0);
  });
});

describe('count time limit - the limits are business rules', () => {
  it('7: an admin changes the maximum (audited) and it takes effect; a manager may not; a bad value is refused', async () => {
    const w = await world('rule');
    const set = (who: { personId: string; orgId: string }, value: string) =>
      asOrg(w.orgId, (tx) => setBusinessRule(tx, who, { key: MAX_RULE, value, effectiveFrom: today(), reason: 'test' }));
    await set(w.admin, '36');
    const changed = await auditRows(sql, w.orgId, 'business_rule.changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ before: { key: MAX_RULE, value: '48' }, after: { key: MAX_RULE, value: '36' } });
    expect(await asOrg(w.orgId, (tx) => countTimeLimits(tx, w.orgId))).toEqual({ defaultHours: 24, maxHours: 36 });
    expect(await open(w, await w.newRoom(), 37 * 60)).toMatchObject({ ok: false });
    expect(await open(w, await w.newRoom(), 36 * 60)).toMatchObject({ ok: true });

    await expect(set(w.manager, '12')).rejects.toBeInstanceOf(AuthorizationError);
    await expect(set(w.admin, '0')).rejects.toThrow();
    await expect(set(w.admin, '2.5')).rejects.toThrow();
    expect(await auditRows(sql, w.orgId, 'business_rule.changed')).toHaveLength(1);
  });
});
