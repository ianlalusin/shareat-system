import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-771 Slice A - a store with no attendance policy gets its first one BY HAND (`createFirstConfig`), and the screen can
 * pre-fill the defaults without writing (`previewDefaultConfig`). `docs/tasks/771-store-context-everywhere.md`, Slice A.
 * Tests first: every case here fails until the builder adds the two functions and the `listClockModes` change.
 * Runs on any `_test` database; no database name is pinned.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, closeDb, transaction, type Tx } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import { createFirstConfig, getLiveConfig, listClockModes, previewDefaultConfig, seedAttendanceConfig, setClockMode } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});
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

/** Today and yesterday on the Manila business calendar, asked of the database so the test has no clock of its own. */
async function manilaDays() {
  const [r] = await sql<{ today: string; yesterday: string }[]>`
    select to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') as today,
           to_char((now() at time zone 'Asia/Manila')::date - 1, 'YYYY-MM-DD') as yesterday`;
  return r!;
}

/** A store that has NO attendance config row (the Lipa case): the store is inserted directly, nothing seeds it. */
async function fixture(hint: string) {
  const code = uid(`t771a-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (n: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${`Store ${n}`}) returning id`)[0]!.id;
  const storeId = await mkStore('a');
  const otherStoreId = await mkStore('b');
  const mkPerson = async (name: string, role: 'admin' | 'staff' | 'manager', scopes: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of scopes) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin', [storeId, otherStoreId]);
  // A manager who is a manager at the OTHER store only: no manage_store_settings at `storeId` (the store-scope half of the rule).
  const otherManagerId = await mkPerson('Manager of B', 'manager', [otherStoreId]);
  // A cashier-like person: role staff, in this store. The matrix has manage_store_settings staff = no.
  const cashierId = await mkPerson('Cashier', 'staff', [storeId]);
  return { orgId, storeId, otherStoreId, admin: actor(orgId, adminId), otherManager: actor(orgId, otherManagerId), cashier: actor(orgId, cashierId) };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

const rowsOf = (storeId: string) => sql<{ id: string; effective_from: string; superseded_at: Date | null; clock_mode: string }[]>`
  select id, effective_from::text as effective_from, superseded_at, clock_mode from store_attendance_config where store_id = ${storeId} order by effective_from`;
const auditOf = (orgId: string, action: string) => sql<{ entity_id: string; store_id: string | null; after: Record<string, unknown>; actor_person_id: string | null }[]>`
  select entity_id, store_id, after, actor_person_id from audit_log where org_id = ${orgId} and action = ${action}`;
const outboxOf = (orgId: string, storeId: string) => sql<{ entity: string; entity_id: string; op: string }[]>`
  select entity, entity_id, op from mirror_outbox where org_id = ${orgId} and store_id = ${storeId} and entity = 'attendance_config'`;
const err = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

describe('T-771 A - createFirstConfig and previewDefaultConfig', () => {
  it('1. a store with no row: createFirstConfig inserts, getLiveConfig returns it, listClockModes lists the store, setClockMode(face) succeeds', async () => {
    const fx = await fixture('c1');
    const { today } = await manilaDays();
    expect(await rowsOf(fx.storeId)).toHaveLength(0);
    // Before: getLiveConfig throws (the dead end on Ian's screenshot).
    await expect(asOrg(fx.orgId, (tx) => getLiveConfig(tx, { storeId: fx.storeId }))).rejects.toThrow(/no attendance config/);

    const created = await asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.admin, { storeId: fx.storeId, effectiveFrom: today, changes: {} }));
    expect(created.storeId).toBe(fx.storeId);
    expect(created.effectiveFrom).toBe(today);
    expect(created.supersededAt).toBeNull();

    const live = await asOrg(fx.orgId, (tx) => getLiveConfig(tx, { storeId: fx.storeId }));
    expect(live.id).toBe(created.id);
    const [by] = await sql<{ created_by: string | null }[]>`select created_by from store_attendance_config where id = ${live.id}`;
    expect(by!.created_by).toBe(fx.admin.personId);

    const modes = await asOrg(fx.orgId, (tx) => listClockModes(tx, fx.admin, [{ id: fx.storeId, name: 'Store a' }]));
    expect(modes).toEqual([{ storeId: fx.storeId, storeName: 'Store a', mode: 'scanner' }]);

    const switched = await asOrg(fx.orgId, (tx) => setClockMode(tx, fx.admin, { storeId: fx.storeId, mode: 'face' }));
    expect(switched.mode).toBe('face');
    const after = await asOrg(fx.orgId, (tx) => getLiveConfig(tx, { storeId: fx.storeId }));
    expect(after.clockMode).toBe('face');
  });

  it('2. listClockModes for a store with no row returns mode null (the store is not skipped)', async () => {
    const fx = await fixture('c2');
    const modes = await asOrg(fx.orgId, (tx) => listClockModes(tx, fx.admin, [{ id: fx.storeId, name: 'Store a' }]));
    expect(modes).toEqual([{ storeId: fx.storeId, storeName: 'Store a', mode: null }]);
  });

  it('3. refused when a live row exists, with the plain sentence, and nothing changes', async () => {
    const fx = await fixture('c3');
    const { today } = await manilaDays();
    await asOrg(fx.orgId, (tx) => seedAttendanceConfig(tx, { orgId: fx.orgId, storeId: fx.storeId, effectiveFrom: '2026-01-01' }));
    const e = await err(asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.admin, { storeId: fx.storeId, effectiveFrom: today, changes: {} })));
    expect(e).toMatchObject({ userMessage: 'This store already has an attendance policy. Change it instead.' });
    const rows = await rowsOf(fx.storeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.effective_from).toBe('2026-01-01');
    expect(await auditOf(fx.orgId, 'attendance.config_created')).toHaveLength(0);
  });

  it('4. refused when effectiveFrom is yesterday (Manila), and no row is written', async () => {
    const fx = await fixture('c4');
    const { yesterday } = await manilaDays();
    const e = await err(asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.admin, { storeId: fx.storeId, effectiveFrom: yesterday, changes: {} })));
    expect(e).toMatchObject({ userMessage: 'A new policy starts today or later.' });
    expect(await rowsOf(fx.storeId)).toHaveLength(0);
  });

  it('5. refused without manage_store_settings at the store: a cashier, and a manager of a different store (the ✗ half of the matrix rule)', async () => {
    const fx = await fixture('c5');
    const { today } = await manilaDays();
    const asCashier = await err(asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.cashier, { storeId: fx.storeId, effectiveFrom: today, changes: {} })));
    expect(asCashier).toBeInstanceOf(AuthorizationError);
    const asOtherManager = await err(asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.otherManager, { storeId: fx.storeId, effectiveFrom: today, changes: {} })));
    expect(asOtherManager).toBeInstanceOf(AuthorizationError);
    expect(await rowsOf(fx.storeId)).toHaveLength(0);
    // The ✓ half: the same call by the admin works.
    await expect(asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.admin, { storeId: fx.storeId, effectiveFrom: today, changes: {} }))).resolves.toMatchObject({ storeId: fx.storeId });
  });

  it('6. a semi-monthly fixed_days policy with ONE payout day is refused, and no row remains', async () => {
    const fx = await fixture('c6');
    const { today } = await manilaDays();
    const e = await err(
      asOrg(fx.orgId, (tx) =>
        createFirstConfig(tx, fx.admin, {
          storeId: fx.storeId,
          effectiveFrom: today,
          changes: { payrollPeriodType: 'semi_monthly', payoutMode: 'fixed_days', payoutDays: '15', semiMonthlyCutoffDay: 15 },
        }),
      ),
    );
    expect(e).toMatchObject({ userMessage: 'A semi-monthly store pays on exactly two different days of the month. Enter two payout days, for example 10,25.' });
    expect(await rowsOf(fx.storeId)).toHaveLength(0);
    expect(await auditOf(fx.orgId, 'attendance.config_created')).toHaveLength(0);
  });

  it('7. one audit row attendance.config_created, with the store, the actor and the start day', async () => {
    const fx = await fixture('c7');
    const { today } = await manilaDays();
    await asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.admin, { storeId: fx.storeId, effectiveFrom: today, changes: {} }));
    const audits = await auditOf(fx.orgId, 'attendance.config_created');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.entity_id).toBe(fx.storeId);
    expect(audits[0]!.store_id).toBe(fx.storeId);
    expect(audits[0]!.actor_person_id).toBe(fx.admin.personId);
    expect(audits[0]!.after).toMatchObject({ effectiveFrom: today });
  });

  it('8. one mirror outbox row for the new config (the clock tablet learns the policy)', async () => {
    const fx = await fixture('c8');
    const { today } = await manilaDays();
    expect(await outboxOf(fx.orgId, fx.storeId)).toHaveLength(0);
    const created = await asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.admin, { storeId: fx.storeId, effectiveFrom: today, changes: {} }));
    const out = await outboxOf(fx.orgId, fx.storeId);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ entity: 'attendance_config', op: 'upsert' });
    expect(created.id).toBeTruthy();
  });

  it('9. previewDefaultConfig returns what seedAttendanceConfig then inserts (ignoring id and timestamps), leaves no row behind; null for a store that has a row', async () => {
    const fx = await fixture('c9');
    const { today } = await manilaDays();
    const preview = await asOrg(fx.orgId, (tx) => previewDefaultConfig(tx, { orgId: fx.orgId, storeId: fx.storeId }));
    expect(preview).not.toBeNull();
    expect(await rowsOf(fx.storeId)).toHaveLength(0);
    expect(await outboxOf(fx.orgId, fx.storeId)).toHaveLength(0);

    const seeded = await asOrg(fx.orgId, (tx) => seedAttendanceConfig(tx, { orgId: fx.orgId, storeId: fx.storeId, effectiveFrom: today }));
    const strip = (r: Record<string, unknown>) => {
      const { id, effectiveFrom, createdAt, updatedAt, createdBy, supersededAt, ...rest } = r;
      void id; void effectiveFrom; void createdAt; void updatedAt; void createdBy; void supersededAt;
      return rest;
    };
    expect(strip(preview as unknown as Record<string, unknown>)).toEqual(strip(seeded as unknown as Record<string, unknown>));

    // A store that already has a live row: null, and still exactly one row.
    const again = await asOrg(fx.orgId, (tx) => previewDefaultConfig(tx, { orgId: fx.orgId, storeId: fx.storeId }));
    expect(again).toBeNull();
    expect(await rowsOf(fx.storeId)).toHaveLength(1);
  });

  it('10. authorization comes first: a cashier gets AuthorizationError, not "already has a policy" and not a field sentence', async () => {
    const fx = await fixture('c10');
    const { today } = await manilaDays();
    // (a) the store already HAS a live policy
    await asOrg(fx.orgId, (tx) => seedAttendanceConfig(tx, { orgId: fx.orgId, storeId: fx.storeId, effectiveFrom: '2026-01-01' }));
    const a = await err(asOrg(fx.orgId, (tx) => createFirstConfig(tx, fx.cashier, { storeId: fx.storeId, effectiveFrom: today, changes: {} })));
    expect(a).toBeInstanceOf(AuthorizationError);
    // (b) a malformed field, on a store with no policy
    const fx2 = await fixture('c10b');
    const b = await err(asOrg(fx2.orgId, (tx) => createFirstConfig(tx, fx2.cashier, { storeId: fx2.storeId, effectiveFrom: today, changes: { halfDayHours: 'x' } })));
    expect(b).toBeInstanceOf(AuthorizationError);
    expect(await rowsOf(fx2.storeId)).toHaveLength(0);
  });

  it('11. a semi-monthly fixed_days policy with two days that leave a gap over 16 days is refused with the Art. 103 sentence, and no row remains', async () => {
    const fx = await fixture('c11');
    const { today } = await manilaDays();
    const e = await err(
      asOrg(fx.orgId, (tx) =>
        createFirstConfig(tx, fx.admin, {
          storeId: fx.storeId,
          effectiveFrom: today,
          changes: { payrollPeriodType: 'semi_monthly', payoutMode: 'fixed_days', payoutDays: '1,2', semiMonthlyCutoffDay: 15 },
        }),
      ),
    );
    expect(e).toMatchObject({ userMessage: expect.stringMatching(/Art. 103/) });
    expect(await rowsOf(fx.storeId)).toHaveLength(0);
    expect(await auditOf(fx.orgId, 'attendance.config_created')).toHaveLength(0);
  });
});
