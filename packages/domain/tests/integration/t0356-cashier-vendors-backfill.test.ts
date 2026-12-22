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
import { can, type Actor } from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

// B0356: the Cashier defaults for create_customer and create_supplier (same shape as t678-cashier-defaults-backfill, for B0311).
const owner_sql = postgres(url, { max: 2, onnotice: () => {} });
const ownerDb = drizzle(owner_sql, { schema });
afterAll(async () => {
  await owner_sql.end({ timeout: 5 });
});

class Rollback extends Error {}
const MIGRATION = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'db', 'migrations', '0356_cashier_add_customer_supplier.sql');
const TWO = ['create_customer', 'create_supplier'] as const;

function blockStatements(): string[] {
  const text = readFileSync(MIGRATION, 'utf8');
  const begin = text.indexOf('-- B0356:begin');
  const end = text.indexOf('-- B0356:end');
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

/** One org, one attribution admin, TWO stores, the canonical positions; a Cashier at each store, a Cashier whose job ended, a Server, and a person who is Cashier only through an ordinary store-bound position of the same name. */
async function world(tx: Tx) {
  await owner(tx);
  const code = uid('t0356');
  const [org] = await rows<{ id: string }>(tx, dsql`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`);
  const orgId = org!.id;
  const person = async (name: string, role: 'admin' | 'staff') => {
    const [p] = await rows<{ id: string }>(tx, dsql`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`);
    await tx.execute(dsql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`);
    return p!.id;
  };
  const adminId = await person('Admin', 'admin');
  const store = async (name: string) => (await rows<{ id: string }>(tx, dsql`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, ${name}) returning id`))[0]!.id;
  const storeA = await store('Lipa');
  const storeB = await store('Batangas');
  const positionIds: Record<string, string> = {};
  for (const name of ['Server', 'Cashier']) {
    positionIds[name] = (await rows<{ id: string }>(tx, dsql`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${orgId}, null, ${name}, true, true) returning id`))[0]!.id;
  }
  const job = async (label: string, position: string, storeId: string, endedOn: string | null = null) => {
    const personId = await person(label, 'staff');
    await tx.execute(dsql`insert into person_store_scope (person_id, store_id) values (${personId}, ${storeId})`);
    const [emp] = await rows<{ id: string }>(tx, dsql`
      insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on, ended_on)
      values (${orgId}, ${storeId}, ${personId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, ${endedOn ? 'resigned' : 'regular'}, '2025-01-01', ${endedOn}) returning id`);
    await tx.execute(dsql`insert into employment_positions (employment_id, position_id, is_primary) values (${emp!.id}, ${positionIds[position]!}, true)`);
    return { personId, actor: { personId, orgId } as Actor };
  };
  return {
    orgId, adminId, storeA, storeB, positionIds,
    cashierA: await job('Cashier A', 'Cashier', storeA),
    cashierB: await job('Cashier B', 'Cashier', storeB),
    ended: await job('Ex cashier', 'Cashier', storeA, '2025-06-30'),
    server: await job('Server', 'Server', storeA),
  };
}

async function asApp<T>(tx: Tx, orgId: string, fn: () => Promise<T>): Promise<T> {
  await tx.execute(dsql.raw('set local row_security = on'));
  await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
  await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
  await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
  return fn();
}

const defaultPairs = (tx: Tx, orgId: string) =>
  rows<{ position: string; store_id: string; capability: string }>(tx, dsql`
    select p.name as position, d.store_id::text, d.capability from position_capability_defaults d join positions p on p.id = d.position_id
    where d.org_id = ${orgId} and d.revoked_at is null order by 1, 2, 3`);
const grantsOf = (tx: Tx, personId: string) =>
  rows<{ grant_name: string; store_id: string | null }>(tx, dsql`select grant_name, store_id::text from person_grants where person_id = ${personId} and revoked_at is null order by 1`);

describe('B0356 - the Cashier defaults for create_customer and create_supplier', () => {
  it('every store gets both defaults for the Cashier position and only that position; each current Cashier is granted both, at their own store', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      await runBlock(tx);
      const pairs = await defaultPairs(tx, w.orgId);
      expect(pairs).toEqual(
        [w.storeA, w.storeB].flatMap((s) => TWO.map((c) => ({ position: 'Cashier', store_id: s, capability: c }))).sort((x, y) => x.store_id.localeCompare(y.store_id) || x.capability.localeCompare(y.capability)),
      );
      expect(await grantsOf(tx, w.cashierA.personId)).toEqual(TWO.map((c) => ({ grant_name: c, store_id: w.storeA })));
      expect(await grantsOf(tx, w.cashierB.personId)).toEqual(TWO.map((c) => ({ grant_name: c, store_id: w.storeB })));
      // the real authorize() agrees, and a Server still does not hold either word
      await asApp(tx, w.orgId, async () => {
        for (const c of TWO) {
          expect(await can(tx, w.cashierA.actor, c, {}), `cashier A ${c}`).toBe(true);
          expect(await can(tx, w.cashierB.actor, c, {}), `cashier B ${c}`).toBe(true);
          expect(await can(tx, w.server.actor, c, {}), `server ${c}`).toBe(false);
        }
      });
    });
  });

  it('an ended employment and a different position get no grant', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      await runBlock(tx);
      expect(await grantsOf(tx, w.ended.personId)).toEqual([]);
      expect(await grantsOf(tx, w.server.personId)).toEqual([]);
    });
  });

  it('existing choices are untouched and a re-run is a no-op: a Cashier default already ticked is not duplicated, an unrelated default stays, one audit row lists what was added', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      const cashier = w.positionIds['Cashier']!;
      await tx.execute(dsql`insert into position_capability_defaults (org_id, position_id, store_id, capability, set_by) values (${w.orgId}, ${cashier}, ${w.storeA}, 'create_customer', ${w.adminId})`);
      await tx.execute(dsql`insert into position_capability_defaults (org_id, position_id, store_id, capability, set_by) values (${w.orgId}, ${cashier}, ${w.storeA}, 'record_sale', ${w.adminId})`);
      await runBlock(tx);
      const once = await defaultPairs(tx, w.orgId);
      expect(once.filter((r) => r.capability === 'create_customer' && r.store_id === w.storeA)).toHaveLength(1);
      expect(once.some((r) => r.capability === 'record_sale' && r.store_id === w.storeA)).toBe(true);
      const grantsOnce = await grantsOf(tx, w.cashierA.personId);
      await runBlock(tx);
      expect(await defaultPairs(tx, w.orgId)).toEqual(once);
      expect(await grantsOf(tx, w.cashierA.personId)).toEqual(grantsOnce);
      await owner(tx);
      const audits = await rows<{ after: { rowsAdded: number; task: string } }>(tx, dsql`select after from audit_log where org_id = ${w.orgId} and action = 'position_default.backfilled'`);
      expect(audits, 'one audit row for the first run, none for the second').toHaveLength(1);
      expect(audits[0]!.after).toMatchObject({ task: 'cashier-add-vendors', rowsAdded: 3 }); // create_customer at store A was already there
    });
  });

  it('an organisation with no single attribution person (two admins) gets NO rows and the block does not refuse', async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      await owner(tx);
      const [p] = await rows<{ id: string }>(tx, dsql`insert into persons (org_id, display_name) values (${w.orgId}, 'Second admin') returning id`);
      await tx.execute(dsql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, 'admin')`);
      await runBlock(tx);
      expect(await defaultPairs(tx, w.orgId)).toEqual([]);
      expect(await grantsOf(tx, w.cashierA.personId)).toEqual([]);
    });
  });
});
