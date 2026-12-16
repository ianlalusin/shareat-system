import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-695 - the job table's data, against real Postgres: "Apply to everyone in this job" lists every holder x each of their personal exceptions on a permission the job covers, leaves out
 * people the viewer may not change (themselves, a Super admin, an Admin without a Super admin), and `defaultsAcrossStores` counts the stores a standard job has a permission on.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, transaction, type Tx } from '@shareat/db';
import { capabilityTitle, type Actor, type Capability } from '@shareat/auth';
import { applyPermissionReset, createEmployment, seedCanonicalPositions, setPersonPermission, setPositionDefault, setPositionDefaultAllStores } from '@shareat/domain';
import { jobResetRows } from '../../src/app/admin/permissions/job-reset';
import { defaultsAcrossStores } from '../../src/app/admin/access-defaults/lib';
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
const CAP = 'confirm_receipt' as Capability;
const WHY = 'Handled the cash drawer badly';

async function fixture(hint: string) {
  const code = uid(`t695-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`T695 Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (n: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${n}) returning id`)[0]!.id;
  const A = await mkStore('Lipa');
  const B = await mkStore('Malvar');
  const mk = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of [A, B]) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${s}, 'manual')`;
    await sql`update persons set account_status = 'active' where id = ${p!.id}`;
    return p!.id;
  };
  const superId = await mk('Owner', 'super_admin');
  const adminId = await mk('Admin', 'admin');
  const admin2Id = await mk('Admin Two', 'admin');
  const admin: Actor = { orgId, personId: adminId };
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  const cashierId = (await sql<{ id: string }[]>`select id from positions where org_id = ${orgId} and store_id is null and name = 'Cashier'`)[0]!.id;
  for (const storeId of [A]) await asOrg(orgId, (tx) => setPositionDefault(tx, admin, { positionId: cashierId, storeId, capability: CAP, on: true }));
  const hire = async (name: string, positionId = cashierId) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: A, personId: p!.id, employmentStatus: 'probationary', startedOn: '2026-01-05', positionIds: [positionId], primaryPositionId: positionId }));
    await sql`update persons set account_status = 'active' where id = ${p!.id}`;
    return p!.id;
  };
  const maria = await hire('Maria Santos');
  const jose = await hire('Jose Cruz');
  return { orgId, A, B, cashierId, superId, adminId, admin2Id, admin, maria, jose, hire };
}
const set = (f: Awaited<ReturnType<typeof fixture>>, personId: string, on: boolean, reason?: string, by: Actor = f.admin) =>
  asOrg(f.orgId, (tx) => setPersonPermission(tx, by, { personId, storeId: f.A, capability: CAP, where: 'here', on, ...(reason ? { reason } : {}) }));

describe('J1 - "Apply to everyone in this job": rows = holders x their exceptions (kills: rows ignore the exceptions / list people who are not holders)', () => {
  it('lists each holder\'s exception on a covered permission, with Now and After, and nothing for a clean holder', async () => {
    const f = await fixture('j1');
    await set(f, f.maria, false, WHY); // Maria is blocked from what the job gives
    const rows = await asOrg(f.orgId, (tx) => jobResetRows(tx, f.admin, { storeId: f.A, storeName: 'Lipa', positionId: f.cashierId, covered: new Set([CAP]) }));
    const mine = rows.rows.filter((r) => r.personName === 'Maria Santos');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ label: capabilityTitle(CAP), where: 'Lipa', now: 'Off', after: 'On' });
    expect(rows.rows.some((r) => r.personName === 'Jose Cruz')).toBe(false);
    // a permission the job does not cover is not listed
    const none = await asOrg(f.orgId, (tx) => jobResetRows(tx, f.admin, { storeId: f.A, storeName: 'Lipa', positionId: f.cashierId, covered: new Set() }));
    expect(none.rows).toHaveLength(0);
  }, 120000);

  it('leaves out the viewer and a person the viewer may not change, so one of them cannot refuse the whole batch', async () => {
    const f = await fixture('j1b');
    const adminCashier = await f.hire('Admin Who Is A Cashier');
    await sql`update person_roles set revoked_at = now() where person_id = ${adminCashier} and revoked_at is null`;
    await sql`insert into person_roles (person_id, org_id, role) values (${adminCashier}, ${f.orgId}, 'admin')`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${adminCashier}, ${f.A}, 'manual') on conflict do nothing`;
    await asOrg(f.orgId, (tx) => setPersonPermission(tx, { orgId: f.orgId, personId: f.superId }, { personId: adminCashier, storeId: f.A, capability: CAP, where: 'here', on: false, reason: WHY }));
    await set(f, f.maria, false, WHY);
    const asAdmin = await asOrg(f.orgId, (tx) => jobResetRows(tx, f.admin, { storeId: f.A, storeName: 'Lipa', positionId: f.cashierId, covered: new Set([CAP]) }));
    expect(asAdmin.rows.map((r) => r.personName)).toEqual(['Maria Santos']);
    expect(asAdmin.skipped).toBe(1);
    const asSuper = await asOrg(f.orgId, (tx) => jobResetRows(tx, { orgId: f.orgId, personId: f.superId }, { storeId: f.A, storeName: 'Lipa', positionId: f.cashierId, covered: new Set([CAP]) }));
    expect(asSuper.rows.map((r) => r.personName).sort()).toEqual(['Admin Who Is A Cashier', 'Maria Santos']);
    // the rows apply, all ticked, in one batch
    const items = asSuper.rows.map((r) => {
      const [personId, kind, id] = r.key.split('|');
      return { personId: personId!, kind: kind as 'block', id: id! };
    });
    await asOrg(f.orgId, (tx) => applyPermissionReset(tx, { orgId: f.orgId, personId: f.superId }, { storeId: f.A, items, reason: 'Back to the job defaults' }));
    const left = await asOrg(f.orgId, (tx) => jobResetRows(tx, { orgId: f.orgId, personId: f.superId }, { storeId: f.A, storeName: 'Lipa', positionId: f.cashierId, covered: new Set([CAP]) }));
    expect(left.rows).toHaveLength(0);
  }, 180000);
});

describe('J2 - the All stores column counts stores a standard job has the permission on (kills: counts only the picked store)', () => {
  it('none, one store, then every store', async () => {
    const f = await fixture('j2');
    const cap2 = 'view_leave_document' as Capability;
    const counts = async () => asOrg(f.orgId, async () => defaultsAcrossStores(f.admin, f.cashierId));
    expect((await counts()).storeCount).toBe(2);
    expect((await counts()).onCounts.get(CAP)).toBe(1); // only Lipa
    await asOrg(f.orgId, (tx) => setPositionDefaultAllStores(tx, f.admin, { positionId: f.cashierId, capability: cap2, on: true }));
    const after = await counts();
    expect(after.onCounts.get(cap2)).toBe(2);
    expect(after.onCounts.get(CAP)).toBe(1);
  }, 120000);
});
