import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-754 S2 (audit S-02, DEF-1040) - `setStoreScopeAsActor`: the scope rule, the rank rule, the audit row.
 * Each refusal test also proves nothing was written.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, RefusalError, type Tx } from '@shareat/db';
import { setStoreScopeAsActor, type Actor } from '@shareat/auth';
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
  const code = uid('t754s2');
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
  // A manager who holds manage_users by an explicit grant, scoped to store A only.
  const managerId = await mkPerson('Manager A', 'manager', [storeA]);
  await sql`insert into person_grants (person_id, grant_name, granted_by) values (${managerId}, 'manage_users', ${managerId})`;
  const staffId = await mkPerson('Staff A', 'staff', [storeA]);
  const adminId = await mkPerson('Admin', 'admin', [storeA]);
  const actorOf = (personId: string): Actor => ({ personId, orgId });
  return { orgId, storeA, storeB, managerId, staffId, adminId, actorOf };
}
type F = Awaited<ReturnType<typeof fixture>>;

const hasScope = async (personId: string, storeId: string) =>
  (await sql`select 1 from person_store_scope where person_id = ${personId} and store_id = ${storeId}`).length > 0;
const auditRows = async (orgId: string, action: string, entityId: string) =>
  sql<{ actor_person_id: string; store_id: string; before: any; after: any }[]>`
    select actor_person_id, store_id, before, after from audit_log where org_id = ${orgId} and action = ${action} and entity_id = ${entityId}`;

afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-754 S2 setStoreScopeAsActor', () => {
  it('SCOPE RULE: refuses an actor adding an out-of-scope store to THEMSELVES, writes nothing', async () => {
    const f: F = await fixture();
    await expect(
      asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.managerId), { personId: f.managerId, storeId: f.storeB, granted: true })),
    ).rejects.toSatisfy(sentenceMatches(/store that you are in scope for yourself/));
    expect(await hasScope(f.managerId, f.storeB)).toBe(false);
    expect(await auditRows(f.orgId, 'store_scope.granted', f.managerId)).toHaveLength(0);
  });

  it('SCOPE RULE: refuses an actor adding an out-of-scope store to ANOTHER person, writes nothing', async () => {
    const f: F = await fixture();
    await expect(
      asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.managerId), { personId: f.staffId, storeId: f.storeB, granted: true })),
    ).rejects.toSatisfy(sentenceMatches(/store that you are in scope for yourself/));
    expect(await hasScope(f.staffId, f.storeB)).toBe(false);
    expect(await auditRows(f.orgId, 'store_scope.granted', f.staffId)).toHaveLength(0);
  });

  it('RANK RULE: refuses removing a store from a person whose role outranks the actor, writes nothing', async () => {
    const f: F = await fixture();
    await expect(
      asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.managerId), { personId: f.adminId, storeId: f.storeA, granted: false })),
    ).rejects.toSatisfy(sentenceMatches(/outranks you/));
    expect(await hasScope(f.adminId, f.storeA)).toBe(true);
    expect(await auditRows(f.orgId, 'store_scope.removed', f.adminId)).toHaveLength(0);
  });

  it('RANK RULE: refuses adding a store to a person whose role outranks the actor, writes nothing', async () => {
    const f: F = await fixture();
    // A fresh admin-ranked person with no scope rows; the manager covers store A, so only the rank rule can refuse.
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Admin 2') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'admin')`;
    await expect(
      asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.managerId), { personId: p!.id, storeId: f.storeA, granted: true })),
    ).rejects.toSatisfy(sentenceMatches(/outranks you/));
    expect(await hasScope(p!.id, f.storeA)).toBe(false);
    expect(await auditRows(f.orgId, 'store_scope.granted', p!.id)).toHaveLength(0);
  });

  it('OTHER ORG: refuses a store that belongs to another organisation, writes nothing', async () => {
    const f: F = await fixture();
    const g: F = await fixture();
    await expect(
      asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.adminId), { personId: f.staffId, storeId: g.storeA, granted: true })),
    ).rejects.toSatisfy(sentenceMatches(/That store does not belong to this organisation\./));
    expect(await hasScope(f.staffId, g.storeA)).toBe(false);
    expect(await auditRows(f.orgId, 'store_scope.granted', f.staffId)).toHaveLength(0);
  });

  it('SUCCESS: an in-scope removal and grant each write the change and one audit row; an admin may change any store', async () => {
    const f: F = await fixture();
    await asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.managerId), { personId: f.staffId, storeId: f.storeA, granted: false }));
    expect(await hasScope(f.staffId, f.storeA)).toBe(false);
    const removed = await auditRows(f.orgId, 'store_scope.removed', f.staffId);
    expect(removed).toHaveLength(1);
    expect(removed[0]!.actor_person_id).toBe(f.managerId);
    expect(removed[0]!.store_id).toBe(f.storeA);
    expect(removed[0]!.before).toMatchObject({ inScope: true });
    expect(removed[0]!.after).toMatchObject({ inScope: false, storeId: f.storeA });

    await asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.managerId), { personId: f.staffId, storeId: f.storeA, granted: true }));
    expect(await hasScope(f.staffId, f.storeA)).toBe(true);
    const granted = await auditRows(f.orgId, 'store_scope.granted', f.staffId);
    expect(granted).toHaveLength(1);
    expect(granted[0]!.after).toMatchObject({ inScope: true, storeId: f.storeA });

    // Org-wide: the admin holds no scope row for store B and may still change it.
    expect(await hasScope(f.adminId, f.storeB)).toBe(false);
    await asOrg(f.orgId, (tx) => setStoreScopeAsActor(tx, f.actorOf(f.adminId), { personId: f.staffId, storeId: f.storeB, granted: true }));
    expect(await hasScope(f.staffId, f.storeB)).toBe(true);
  });
});

/** The refusal is a RefusalError whose person-facing sentence (not the raw message) matches. */
function sentenceMatches(re: RegExp) {
  return (e: unknown) => e instanceof RefusalError && re.test(e.userMessage);
}
