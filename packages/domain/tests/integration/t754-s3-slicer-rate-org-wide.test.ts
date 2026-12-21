import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-754 S3 (audit S-11, DEF-1049) - the slicer per-kg rate is one setting every store reads, so it is saved only by someone who holds
 * `set_pay_rate` at EVERY store of the org. Mutants: drop the loop (any store passes) and check only the first store (a later store's refusal is missed).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { canSetSlicerRate, setSlicerPayRate } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
const SENTENCE = /The slicer rate applies to every store, so only someone who sets pay for the whole organisation can change it\./;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function fixture() {
  const code = uid('t754s3');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (n: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${`Store ${n}`}) returning id`;
    return s!.id;
  };
  const storeA = await mkStore('a');
  const storeB = await mkStore('b');
  const mkPerson = async (name: string, role: string, scope: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of scope) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return p!.id;
  };
  const owner = await mkPerson('Owner', 'super_admin', [storeA, storeB]);
  const everywhere = await mkPerson('Admin everywhere', 'admin', [storeA, storeB]);
  const limitedRole = await mkPerson('Admin one store', 'admin', [storeA]);
  const blocked = await mkPerson('Admin blocked at one store', 'admin', [storeA, storeB]);
  const grantee = await mkPerson('Staff with a store grant', 'staff', [storeA, storeB]);
  await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${grantee}, 'set_pay_rate', ${owner}, 'grant', ${storeA})`;
  await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${orgId}, ${blocked}, 'set_pay_rate', ${storeB}, 'blocked for this test', ${owner})`;
  // Whichever store sorts last is the one the blocked admin is refused at, so a check of the first store alone cannot see it.
  const act = (personId: string): Actor => ({ personId, orgId });
  return { orgId, everywhere: act(everywhere), limitedRole: act(limitedRole), blocked: act(blocked), grantee: act(grantee) };
}
type F = { orgId: string };

const input = { itemId: null, ratePerKg: '5.00', effectiveFrom: '2026-01-01' };
const rateRows = async (orgId: string) => (await sql<{ n: string }[]>`select count(*)::text as n from slicer_pay_rates where org_id = ${orgId}`)[0]!.n;
const auditRows = async (orgId: string) => (await sql<{ n: string }[]>`select count(*)::text as n from audit_log where org_id = ${orgId} and action = 'slicer_rate.set'`)[0]!.n;

async function expectRefused(f: F, actor: Actor) {
  await expectSentence(asOrg(f.orgId, (tx) => setSlicerPayRate(tx, actor, input)), SENTENCE);
  expect(await rateRows(f.orgId)).toBe('0');
  expect(await auditRows(f.orgId)).toBe('0');
  expect(await asOrg(f.orgId, (tx) => canSetSlicerRate(tx, actor))).toBe(false);
}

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

describe('T-754 S3 setSlicerPayRate needs set_pay_rate at every store', () => {
  it('refuses a holder of a store-scoped grant at one store, writing no rate and no audit row', async () => {
    const f = await fixture();
    await expectRefused(f, f.grantee);
  });

  it('refuses an admin whose role is limited to some stores', async () => {
    const f = await fixture();
    await expectRefused(f, f.limitedRole);
  });

  it('refuses an org-wide admin who is blocked from set_pay_rate at one store', async () => {
    const f = await fixture();
    await expectRefused(f, f.blocked);
  });

  it('refuses everyone in an org with no stores', async () => {
    const code = uid('t754s3none');
    const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${org!.id}, 'Owner') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${org!.id}, 'super_admin')`;
    await expectRefused({ orgId: org!.id }, { personId: p!.id, orgId: org!.id });
  });

  it('saves the rate for someone who sets pay at every store', async () => {
    const f = await fixture();
    expect(await asOrg(f.orgId, (tx) => canSetSlicerRate(tx, f.everywhere))).toBe(true);
    const r = await asOrg(f.orgId, (tx) => setSlicerPayRate(tx, f.everywhere, input));
    expect(r.ok).toBe(true);
    expect(await rateRows(f.orgId)).toBe('1');
    expect(await auditRows(f.orgId)).toBe('1');
  });
});
