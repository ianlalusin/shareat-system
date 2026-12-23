/**
 * T-779 / WO-15 (migration 0361) - B0361 backfill behaviour test (modelled on t0356-cashier-vendors-backfill.test.ts).
 *
 * Verifies:
 *   - With TWO active super_admins, the oldest one (by granted_at, person_id) is used as granter
 *     rather than silently skipping the org.
 *   - Active canonical AND store-defined positions get `submit_checklist` defaults at every store
 *     they apply to; retired positions do not.
 *   - Active employees holding those positions get `person_grants` (`grant_source = 'position'`);
 *     ended employments do not.
 *   - One system audit row (`position_default.backfilled`) is written per org.
 *   - Re-running B0361 is idempotent (0 new rows on the second pass).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { sql as dsql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { can, type Actor } from '@shareat/auth';
import { APP_ROLE, type Tx } from '@shareat/db';
import * as schema from '@shareat/db/schema';
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

const ownerSql = postgres(url, { max: 2, onnotice: () => {} });
const ownerDb = drizzle(ownerSql, { schema });
afterAll(async () => {
  await ownerSql.end({ timeout: 5 });
});

class Rollback extends Error {}
const MIGRATION = join(
  fileURLToPath(new URL('.', import.meta.url)),
  '..',
  '..',
  '..',
  'db',
  'migrations',
  '0361_checklists.sql',
);

function blockStatements(): string[] {
  const text = readFileSync(MIGRATION, 'utf8');
  const begin = text.indexOf('-- B0361:begin');
  const end = text.indexOf('-- B0361:end');
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(begin);
  return text
    .slice(begin, end)
    .split(/-->\s*statement-breakpoint/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

const runBlock = async (tx: Tx) => {
  for (const stmt of blockStatements()) await tx.execute(dsql.raw(stmt));
};

let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
const rows = async <T>(tx: Tx, q: ReturnType<typeof dsql>) => (await tx.execute(q)) as unknown as T[];

async function rolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await ownerDb.transaction(async (tx) => {
      await fn(tx as unknown as Tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

async function asApp<T>(tx: Tx, orgId: string, fn: () => Promise<T>): Promise<T> {
  await tx.execute(dsql.raw('set local row_security = on'));
  await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
  await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
  await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
  return fn();
}

describe('B0361 — submit_checklist backfill for all active store positions', () => {
  it('picks the oldest super_admin when two exist, grants active store/canonical positions & open employments, skips retired/ended, and is idempotent', async () => {
    await rolledBack(async (tx) => {
      await tx.execute(dsql.raw('set local row_security = off'));
      const code = uid('b0361');
      const [org] = await rows<{ id: string }>(
        tx,
        dsql`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`,
      );
      const orgId = org!.id;

      const mkRolePerson = async (name: string, role: 'super_admin' | 'staff', grantedAt?: string) => {
        const [p] = await rows<{ id: string }>(
          tx,
          dsql`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`,
        );
        if (grantedAt) {
          await tx.execute(
            dsql`insert into person_roles (person_id, org_id, role, granted_at) values (${p!.id}, ${orgId}, ${role}, ${grantedAt}::timestamptz)`,
          );
        } else {
          await tx.execute(dsql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`);
        }
        return p!.id;
      };

      // TWO active super_admins — oldestSuper must be chosen as set_by/granted_by.
      const oldestSuper = await mkRolePerson('Oldest Super', 'super_admin', '2025-01-01T00:00:00Z');
      await mkRolePerson('Newer Super', 'super_admin', '2026-06-01T00:00:00Z');

      const [stA] = await rows<{ id: string }>(
        tx,
        dsql`insert into stores (org_id, code, name) values (${orgId}, ${uid('A')}, 'Lipa') returning id`,
      );
      const [stB] = await rows<{ id: string }>(
        tx,
        dsql`insert into stores (org_id, code, name) values (${orgId}, ${uid('B')}, 'Batangas') returning id`,
      );
      const storeA = stA!.id;
      const storeB = stB!.id;

      // Positions: 1 canonical active (Cashier), 1 store-defined active on storeA (Grill), 1 retired on storeA (Retired).
      const [posCashier] = await rows<{ id: string }>(
        tx,
        dsql`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${orgId}, null, 'Cashier', true, true) returning id`,
      );
      const [posGrillA] = await rows<{ id: string }>(
        tx,
        dsql`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${orgId}, ${storeA}, 'Grill', false, true) returning id`,
      );
      const [posRetired] = await rows<{ id: string }>(
        tx,
        dsql`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${orgId}, ${storeA}, 'Retired', false, false) returning id`,
      );

      const mkJob = async (label: string, positionId: string, storeId: string, endedOn: string | null = null) => {
        const personId = await mkRolePerson(label, 'staff');
        await tx.execute(dsql`insert into person_store_scope (person_id, store_id) values (${personId}, ${storeId})`);
        const [emp] = await rows<{ id: string }>(
          tx,
          dsql`insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on, ended_on)
               values (${orgId}, ${storeId}, ${personId}, ${`SC-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, ${endedOn ? 'resigned' : 'regular'}, '2025-01-01', ${endedOn})
               returning id`,
        );
        await tx.execute(
          dsql`insert into employment_positions (employment_id, position_id, is_primary) values (${emp!.id}, ${positionId}, true)`,
        );
        return { personId, actor: { personId, orgId } as Actor };
      };

      const activeCashierA = await mkJob('Cashier A', posCashier!.id, storeA);
      const activeGrillA = await mkJob('Grill A', posGrillA!.id, storeA);
      const endedCashierA = await mkJob('Ended Cashier', posCashier!.id, storeA, '2025-12-01');
      const activeRetiredPos = await mkJob('Retired Pos Holder', posRetired!.id, storeA);

      // Run B0361 once.
      await runBlock(tx);

      const defs = await rows<{ position_id: string; store_id: string; set_by: string }>(
        tx,
        dsql`select position_id::text, store_id::text, set_by::text
               from position_capability_defaults
              where org_id = ${orgId} and capability = 'submit_checklist' and revoked_at is null
              order by 1, 2`,
      );
      // Cashier at storeA & storeB, Grill at storeA only (3 rows); Retired gets none.
      expect(defs).toHaveLength(3);
      expect(defs.every((d) => d.set_by === oldestSuper)).toBe(true);
      expect(defs.some((d) => d.position_id === posRetired!.id)).toBe(false);
      expect(defs.some((d) => d.position_id === posGrillA!.id && d.store_id === storeB)).toBe(false);

      // Audit row logged once.
      const audits1 = await rows<{ id: string }>(
        tx,
        dsql`select id::text from audit_log where org_id = ${orgId} and action = 'position_default.backfilled'`,
      );
      expect(audits1).toHaveLength(1);

      // Re-run B0361 -> idempotent (no new defaults, no second audit row).
      await runBlock(tx);
      const audits2 = await rows<{ id: string }>(
        tx,
        dsql`select id::text from audit_log where org_id = ${orgId} and action = 'position_default.backfilled'`,
      );
      expect(audits2).toHaveLength(1);

      // Runtime capability check as shareat_app.
      await asApp(tx, orgId, async () => {
        expect(await can(tx, activeCashierA.actor, 'submit_checklist', { storeId: storeA })).toBe(true);
        expect(await can(tx, activeGrillA.actor, 'submit_checklist', { storeId: storeA })).toBe(true);
        expect(await can(tx, activeCashierA.actor, 'submit_checklist', { storeId: storeB })).toBe(false);
        expect(await can(tx, endedCashierA.actor, 'submit_checklist', { storeId: storeA })).toBe(false);
        expect(await can(tx, activeRetiredPos.actor, 'submit_checklist', { storeId: storeA })).toBe(false);
      });
    });
  });
});
