import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-754 S5 (audit S-18, DEF-1056) - government numbers and statutory deduction ticks are saved only for a person employed at the store the
 * actor is gated for. Mutant: drop the employment check in `assertEmployedAtStore` and the cross-store cases go red (a number / tick is written).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { setGovernmentIds, setStatutoryDeductions } from '@shareat/domain';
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
  const code = uid('t754s5');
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
  const adminId = await mkPerson('Admin A', 'admin', storeA);
  const workerA = await mkPerson('Worker A', 'staff', storeA);
  const workerB = await mkPerson('Worker B', 'staff', storeB);
  const mkEmp = async (personId: string, storeId: string) => {
    await sql`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
      values (${orgId}, ${personId}, ${storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e9)}`}, '2026-01-01', 'regular', ${adminId})`;
  };
  await mkEmp(workerA, storeA);
  await mkEmp(workerB, storeB);
  const admin: Actor = { personId: adminId, orgId };
  return { orgId, storeA, storeB, admin, workerA, workerB };
}

const person = async (id: string) =>
  (await sql<{ tin: string | null; deduct_sss: boolean }[]>`select tin, deduct_sss from persons where id = ${id}`)[0]!;
const auditRows = async (orgId: string, personId: string) =>
  (await sql<{ n: string }[]>`select count(*)::text as n from audit_log where org_id = ${orgId} and entity_id = ${personId}`)[0]!.n;

/** A refusal's plain sentence is its `userMessage`; the error message is the raw diagnostic. */
async function expectSentence(attempt: Promise<unknown>, sentence: RegExp): Promise<void> {
  const err = await attempt.then(() => null, (e: unknown) => e ?? new Error('rejected with nothing'));
  expect(err, 'the call was not refused').not.toBeNull();
  expect((err as { userMessage?: string }).userMessage).toMatch(sentence);
}

afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-754 S5 setGovernmentIds is bound to the gated store', () => {
  it('refuses a person employed only at store B under a store-A grant, writing no number and no audit row', async () => {
    const f = await fixture();
    await expectSentence(asOrg(f.orgId, (tx) => setGovernmentIds(tx, f.admin, { personId: f.workerB, storeId: f.storeA, tin: '123456789' })), /does not work at this store/);
    expect((await person(f.workerB)).tin).toBeNull();
    expect(await auditRows(f.orgId, f.workerB)).toBe('0');
  });

  it('still saves the numbers of a person employed at the gated store', async () => {
    const f = await fixture();
    await asOrg(f.orgId, (tx) => setGovernmentIds(tx, f.admin, { personId: f.workerA, storeId: f.storeA, tin: '123456789' }));
    expect((await person(f.workerA)).tin).toBe('123456789');
    expect(await auditRows(f.orgId, f.workerA)).toBe('1');
  });
});

describe('T-754 S5 setStatutoryDeductions is bound to the gated store', () => {
  const ticks = { deductSss: false, deductPhilhealth: true, deductPagibig: true };

  it('refuses a person employed only at store B under a store-A grant, writing no tick and no audit row', async () => {
    const f = await fixture();
    await expectSentence(asOrg(f.orgId, (tx) => setStatutoryDeductions(tx, f.admin, { personId: f.workerB, storeId: f.storeA, ...ticks })), /does not work at this store/);
    expect((await person(f.workerB)).deduct_sss).toBe(true);
    expect(await auditRows(f.orgId, f.workerB)).toBe('0');
  });

  it('still saves the ticks of a person employed at the gated store', async () => {
    const f = await fixture();
    const r = await asOrg(f.orgId, (tx) => setStatutoryDeductions(tx, f.admin, { personId: f.workerA, storeId: f.storeA, ...ticks }));
    expect(r.changed).toEqual(['deductSss']);
    expect((await person(f.workerA)).deduct_sss).toBe(false);
    expect(await auditRows(f.orgId, f.workerA)).toBe('1');
  });
});
