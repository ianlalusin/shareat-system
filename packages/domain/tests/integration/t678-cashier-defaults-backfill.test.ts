import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql as dsql } from 'drizzle-orm';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '@shareat/db/schema';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { APP_ROLE, type Tx } from '@shareat/db';
import { authorize, AuthorizationError, can, type Actor, type Capability } from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

// The migration role's own connection (as t510-s2-pair-backfill uses): the block needs row_security off, which the app pool cannot do.
const owner_sql = postgres(url, { max: 2, onnotice: () => {} });
const ownerDb = drizzle(owner_sql, { schema });
afterAll(async () => {
  await owner_sql.end({ timeout: 5 });
});

class Rollback extends Error {}
const MIGRATION = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'db', 'migrations', '0311_t678_salary_advance.sql');
const FIVE = ['record_salary_advance', 'create_expense', 'edit_own_expense', 'receive_delivery', 'confirm_receipt'] as const satisfies readonly Capability[];

function blockStatements(): string[] {
  const text = readFileSync(MIGRATION, 'utf8');
  const begin = text.indexOf('-- B0311:begin');
  const end = text.indexOf('-- B0311:end');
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
/** The setup and the checks of the block's own writes read every organisation, as a migration does (the block itself ends with row_security back on). */
const owner = (tx: Tx) => tx.execute(dsql.raw('set local row_security = off'));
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

/** One org with exactly one admin (the attribution person), one store, the canonical positions, and one open employment per position. */
async function world(tx: Tx, o: { adminCount?: number } = {}) {
  await owner(tx);
  const code = uid('t678bf');
  const [org] = await rows<{ id: string }>(tx, dsql`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`);
  const orgId = org!.id;
  const person = async (name: string, role: 'admin' | 'staff') => {
    const [p] = await rows<{ id: string }>(tx, dsql`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`);
    await tx.execute(dsql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`);
    return p!.id;
  };
  const adminId = await person('Admin', 'admin');
  for (let i = 1; i < (o.adminCount ?? 1); i++) await person(`Admin ${i + 1}`, 'admin');
  const [store] = await rows<{ id: string }>(tx, dsql`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, 'Lipa') returning id`);
  const storeId = store!.id;
  const staff: Record<string, { personId: string; actor: Actor }> = {};
  const positionIds: Record<string, string> = {};
  for (const name of ['Server', 'Kitchen Staff', 'Cashier', 'Dishwasher']) {
    const [pos] = await rows<{ id: string }>(tx, dsql`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${orgId}, null, ${name}, true, true) returning id`);
    positionIds[name] = pos!.id;
    const personId = await person(`${name} person`, 'staff');
    await tx.execute(dsql`insert into person_store_scope (person_id, store_id) values (${personId}, ${storeId})`);
    const [emp] = await rows<{ id: string }>(tx, dsql`
      insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on)
      values (${orgId}, ${storeId}, ${personId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, 'regular', '2025-01-01') returning id`);
    await tx.execute(dsql`insert into employment_positions (employment_id, position_id, is_primary) values (${emp!.id}, ${pos!.id}, true)`);
    staff[name] = { personId, actor: { personId, orgId } };
  }
  return { orgId, adminId, storeId, staff, positionIds };
}

/** After the block: switch to the app role (as production requests run) and ask the real authorize(). */
async function asApp<T>(tx: Tx, orgId: string, fn: () => Promise<T>): Promise<T> {
  await tx.execute(dsql.raw('set local row_security = on'));
  await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
  await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
  await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
  return fn();
}

const holdsFive = async (tx: Tx, who: Actor, storeId: string) => {
  const out: Record<string, boolean> = {};
  for (const c of FIVE) out[c] = await can(tx, who, c, { storeId });
  return out;
};
const defaultRows = (tx: Tx, orgId: string) =>
  rows<{ position: string; capability: string }>(tx, dsql`
    select p.name as position, d.capability from position_capability_defaults d join positions p on p.id = d.position_id
    where d.org_id = ${orgId} and d.revoked_at is null order by 1, 2`);

describe('B0311 - the Cashier defaults for record_salary_advance and the four re-ticked rights', () => {
  it('a Cashier holds all five afterwards (the real authorize says so); a Server, Kitchen Staff and Dishwasher still do not hold record_salary_advance', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      await runBlock(tx);
      await asApp(tx, w.orgId, async () => {
        expect(await holdsFive(tx, w.staff['Cashier']!.actor, w.storeId)).toEqual({ record_salary_advance: true, create_expense: true, edit_own_expense: true, receive_delivery: true, confirm_receipt: true });
        for (const name of ['Server', 'Kitchen Staff', 'Dishwasher']) {
          expect(await can(tx, w.staff[name]!.actor, 'record_salary_advance', { storeId: w.storeId }), name).toBe(false);
        }
      });
    });
  });

  it('INSERT-IF-ABSENT: a default the Cashier already had is not duplicated, an unrelated default is not removed, and running the block twice changes nothing', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      await tx.execute(dsql`insert into position_capability_defaults (org_id, position_id, store_id, capability, set_by) values (${w.orgId}, ${w.positionIds['Cashier']!}, ${w.storeId}, 'create_expense', ${w.adminId})`);
      await tx.execute(dsql`insert into position_capability_defaults (org_id, position_id, store_id, capability, set_by) values (${w.orgId}, ${w.positionIds['Cashier']!}, ${w.storeId}, 'record_sale', ${w.adminId})`);
      await runBlock(tx);
      const once = await defaultRows(tx, w.orgId);
      expect(once.filter((r) => r.position === 'Cashier').map((r) => r.capability)).toEqual(['confirm_receipt', 'create_expense', 'edit_own_expense', 'receive_delivery', 'record_salary_advance', 'record_sale']);
      await runBlock(tx);
      expect(await defaultRows(tx, w.orgId)).toEqual(once);
      await owner(tx);
      const audits = await rows<{ after: { rowsAdded: number } }>(tx, dsql`select after from audit_log where org_id = ${w.orgId} and action = 'position_default.backfilled'`);
      expect(audits, 'one system audit row for the first run, none for the second').toHaveLength(1);
      expect(audits[0]!.after.rowsAdded).toBe(4); // create_expense was already there
      const grants = await rows<{ n: string }>(tx, dsql`select count(*)::text as n from person_grants where person_id = ${w.staff['Cashier']!.personId} and grant_name = 'record_salary_advance'`);
      expect(grants[0]!.n).toBe('1');
    });
  });

  it('M6: the system audit row lists EVERY (store, capability) pair it ticked, including one an owner had unticked (revoked) on purpose', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      // the owner unticked create_expense for Cashiers at this store (a revoked default); the block re-ticks it, and the audit row must SAY so
      await tx.execute(dsql`insert into position_capability_defaults (org_id, position_id, store_id, capability, set_by, revoked_at, revoked_by, revoke_reason) values (${w.orgId}, ${w.positionIds['Cashier']!}, ${w.storeId}, 'create_expense', ${w.adminId}, now(), ${w.adminId}, 'owner unticked it')`);
      await runBlock(tx);
      await owner(tx);
      const [audit] = await rows<{ after: { rowsAdded: number; pairs: { storeId: string; capability: string }[] } }>(tx, dsql`select after from audit_log where org_id = ${w.orgId} and action = 'position_default.backfilled'`);
      expect(audit!.after.rowsAdded).toBe(5);
      expect(audit!.after.pairs).toHaveLength(5);
      expect(audit!.after.pairs.every((p) => p.storeId === w.storeId)).toBe(true);
      expect(audit!.after.pairs.map((p) => p.capability).sort()).toEqual([...FIVE].sort());
    });
  });

  it('an organisation with no single attribution person (two admins, no super admin) gets NO rows and the block does not refuse', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx, { adminCount: 2 });
      await runBlock(tx);
      expect(await defaultRows(tx, w.orgId)).toEqual([]);
      await owner(tx);
      expect(await rows(tx, dsql`select 1 from audit_log where org_id = ${w.orgId} and action = 'position_default.backfilled'`)).toEqual([]);
    });
  });
});
