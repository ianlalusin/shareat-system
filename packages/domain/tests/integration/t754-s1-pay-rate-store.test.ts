import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-754 S1 (audit S-03, DEF-1041) - a pay rate is set only for an employment AT the store the actor is gated for.
 * Mutant: drop the employment check in `setPayRate` and the cross-store case goes red (a row is written).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { setPayRate } from '@shareat/domain';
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

async function fixture() {
  const code = uid('t754s1');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (n: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${`Store ${n}`}) returning id`;
    return s!.id;
  };
  const storeA = await mkStore('a');
  const storeB = await mkStore('b');
  const mkPerson = async (name: string, role: string, scopeStore: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${scopeStore})`;
    return p!.id;
  };
  // The grant holder is scoped to store A only.
  const adminId = await mkPerson('Admin A', 'admin', storeA);
  const workerA = await mkPerson('Worker A', 'staff', storeA);
  const workerB = await mkPerson('Worker B', 'staff', storeB);
  const mkEmp = async (personId: string, storeId: string) => {
    const [e] = await sql<{ id: string }[]>`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
      values (${orgId}, ${personId}, ${storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e9)}`}, '2026-01-01', 'regular', ${adminId}) returning id`;
    return e!.id;
  };
  const empA = await mkEmp(workerA, storeA);
  const empB = await mkEmp(workerB, storeB);
  const admin: Actor = { personId: adminId, orgId };
  return { orgId, storeA, storeB, admin, empA, empB };
}

const rateRows = async (employmentId: string) =>
  (await sql<{ n: string }[]>`select count(*)::text as n from pay_rates where employment_id = ${employmentId}`)[0]!.n;

afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-754 S1 setPayRate is bound to the gated store', () => {
  it('refuses a store-B employment under a store-A grant, and writes no row', async () => {
    const f = await fixture();
    await expect(
      asOrg(f.orgId, (tx) =>
        setPayRate(tx, f.admin, { employmentId: f.empB, storeId: f.storeA, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' })),
    ).rejects.toThrow(/that employment does not exist at this store/);
    expect(await rateRows(f.empB)).toBe('0');
  });

  it('refuses an employment id that does not exist, and a store-B grant the actor does not hold', async () => {
    const f = await fixture();
    await expect(
      asOrg(f.orgId, (tx) =>
        setPayRate(tx, f.admin, { employmentId: '00000000-0000-4000-8000-000000000000', storeId: f.storeA, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' })),
    ).rejects.toThrow(/does not exist at this store/);
    await expect(
      asOrg(f.orgId, (tx) =>
        setPayRate(tx, f.admin, { employmentId: f.empB, storeId: f.storeB, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' })),
    ).rejects.toThrow();
    expect(await rateRows(f.empB)).toBe('0');
  });

  it('sets the rate for an employment at the gated store', async () => {
    const f = await fixture();
    const r = await asOrg(f.orgId, (tx) =>
      setPayRate(tx, f.admin, { employmentId: f.empA, storeId: f.storeA, basis: 'daily', amount: '500.00', effectiveFrom: '2026-01-01' }));
    expect(r.id).toBeTruthy();
    expect(await rateRows(f.empA)).toBe('1');
  });
});
