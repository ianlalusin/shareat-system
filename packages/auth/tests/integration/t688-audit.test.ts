import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-688 AUDIT FIX PASS (C:\shareat\688-spec.md). Real Postgres. Each leg names the mutant it kills.
 *   H1  an admin blocked from approving still approved by PIN        (kills: `isAdmin ||` without the block check, in pos-approval.ts and admin-approval.ts)
 *   M3  block and lift bump the store's POS state_version            (kills: no bump)
 *   M4  a founder blocked from a super-admin-only word loses the authority (kills: holdsSuperAdminAuthority ignores blocks)
 *   L5  a block's store follows the capability's scope; one writer   (kills: no shape check)
 *   L6  the memo survives savepoint children                          (kills: memo keyed on the child tx only)
 *   L7  lift reason >= 8 chars; lift needs the setter's rank          (kills: either rule removed)
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { transaction, APP_ROLE, closeDb, personCapabilityBlocksRepo, type Tx } from '@shareat/db';
import {
  authorize,
  AuthorizationError,
  blockCapabilityAsActor,
  CAPABILITY_SCOPE,
  hashPin,
  holdsSuperAdminAuthority,
  pinLookupHash,
  SUPER_ADMIN_ONLY_CAPABILITIES,
  unblockCapabilityAsActor,
  verifyAdminApproval,
  verifyPosManagerApproval,
  type Actor,
  type Capability,
} from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
let pinSeq = 0;
const nextPin = () => String(610000 + ++pinSeq * 23);
const REASON = 'Handled the cash drawer badly';
const APPROVE: Capability = 'approve_pos_correction';
const STORE_CAP: Capability = 'confirm_receipt';
const ORG_SA_CAP = SUPER_ADMIN_ONLY_CAPABILITIES.find((c) => CAPABILITY_SCOPE[c] === 'org')!;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

async function person(orgId: string, name: string, role: string, storeIds: string[]): Promise<string> {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
  for (const s of storeIds) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${s}, 'manual')`;
  await sql`update persons set account_status = 'active' where id = ${p!.id}`;
  return p!.id;
}
async function pin(orgId: string, personId: string, storeId: string): Promise<string> {
  const p = nextPin();
  await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash) values (${personId}, 'pin', ${storeId}, ${await hashPin(p)}, ${pinLookupHash(orgId, p)})`;
  return p;
}
async function fixture(hint: string) {
  const code = uid(`t688a-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`T688A ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [a] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}a`)}, 'Store A') returning id`;
  const [b] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}b`)}, 'Store B') returning id`;
  const A = a!.id;
  const B = b!.id;
  const superId = await person(orgId, 'Owner', 'super_admin', [A, B]);
  const adminId = await person(orgId, 'Admin', 'admin', [A, B]);
  const admin2Id = await person(orgId, 'Admin Two', 'admin', [A, B]);
  const cashierId = await person(orgId, 'Cashier', 'staff', [A]);
  return { orgId, A, B, superId, adminId, admin2Id, cashierId, superAdmin: actor(orgId, superId), admin: actor(orgId, adminId), admin2: actor(orgId, admin2Id) };
}
type F = Awaited<ReturnType<typeof fixture>>;
const block = (f: F, by: Actor, personId: string, cap: Capability, storeId: string | null, reason = REASON) =>
  asOrg(f.orgId, (tx) => blockCapabilityAsActor(tx, by, { personId, capability: cap, storeId, reason }));
const activeBlockId = async (personId: string): Promise<string> => (await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${personId} and lifted_at is null`)[0]!.id;
const approved = (f: F, approverPin: string, store: string) =>
  verifyPosManagerApproval(null, { orgId: f.orgId, erpStoreId: store, pin: approverPin, cashierPersonId: f.cashierId }).then(
    () => true,
    () => false,
  );

describe('H1 - an admin blocked from approving at a store cannot approve there by PIN', () => {
  it('POS manager approval: blocked at A refused, still approves at B, approves again after the lift', async () => {
    const f = await fixture('h1a');
    const p = await pin(f.orgId, f.admin2Id, f.A);
    expect(await approved(f, p, f.A), 'sanity: an admin approves').toBe(true);
    await block(f, f.superAdmin, f.admin2Id, APPROVE, f.A);
    expect(await approved(f, p, f.A)).toBe(false);
    expect(await approved(f, p, f.B)).toBe(true);
    await asOrg(f.orgId, async (tx) => unblockCapabilityAsActor(tx, f.superAdmin, { blockId: await activeBlockId(f.admin2Id), reason: 'Back to normal duty' }));
    expect(await approved(f, p, f.A)).toBe(true);
  }, 120000);
  it('admin approval (Tier P): blocked at the record store refused, other store fine', async () => {
    const f = await fixture('h1b');
    const p = await pin(f.orgId, f.admin2Id, f.A);
    const ok = (store: string) => verifyAdminApproval(null, { actor: f.admin, storeId: store, pin: p, capability: APPROVE }).then(() => true, () => false);
    expect(await ok(f.A)).toBe(true);
    await block(f, f.superAdmin, f.admin2Id, APPROVE, f.A);
    expect(await ok(f.A)).toBe(false);
    expect(await ok(f.B)).toBe(true);
  }, 120000);
});

describe('M3 - a block and a lift move the store POS state_version so the tablet refreshes', () => {
  it('a store block bumps that store only; the lift bumps again', async () => {
    const f = await fixture('m3');
    for (const s of [f.A, f.B]) await sql`insert into pos_stores (org_id, store_id, mode, changed_by) values (${f.orgId}, ${s}, 'off', ${f.adminId})`;
    const v = async (s: string) => (await sql<{ v: number }[]>`select state_version::int as v from pos_stores where store_id = ${s}`)[0]!.v;
    expect([await v(f.A), await v(f.B)]).toEqual([0, 0]);
    await block(f, f.admin, f.cashierId, STORE_CAP, f.A);
    expect([await v(f.A), await v(f.B)]).toEqual([1, 0]);
    await asOrg(f.orgId, async (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: await activeBlockId(f.cashierId), reason: 'Back on the till' }));
    expect([await v(f.A), await v(f.B)]).toEqual([2, 0]);
  }, 120000);
});

describe('M4 - a founder blocked from one super-admin-only word loses the super-admin authority', () => {
  it('admin + every super-admin-only grant holds it; a block on one word removes it; the lift restores it', async () => {
    const f = await fixture('m4');
    const founderId = await person(f.orgId, 'Founder', 'admin', [f.A, f.B]);
    for (const c of SUPER_ADMIN_ONLY_CAPABILITIES) {
      await sql`insert into person_grants (person_id, grant_name, grant_source, granted_by) values (${founderId}, ${c}, 'grant', ${f.superId})`;
    }
    const holds = () => asOrg(f.orgId, (tx) => holdsSuperAdminAuthority(tx, actor(f.orgId, founderId), 'admin'));
    expect(await holds(), 'sanity').toBe(true);
    await block(f, f.superAdmin, founderId, ORG_SA_CAP, null);
    expect(await holds()).toBe(false);
    await asOrg(f.orgId, async (tx) => unblockCapabilityAsActor(tx, f.superAdmin, { blockId: await activeBlockId(founderId), reason: 'Owner again' }));
    expect(await holds()).toBe(true);
  }, 120000);
});

describe('L5 - a block row follows the capability scope, and insertBlock is the only writer', () => {
  it('a store-scoped word without a store, and an org-scoped word with one, are refused by the repo', async () => {
    const f = await fixture('l5');
    const ins = (capability: string, scope: 'store' | 'org', storeId: string | null) =>
      asOrg(f.orgId, (tx) => personCapabilityBlocksRepo.insertBlock(tx, { orgId: f.orgId, personId: f.cashierId, capability, scope, storeId, reason: REASON, blockedBy: f.adminId }));
    await expect(ins(STORE_CAP, 'store', null)).rejects.toThrow(/needs a store/);
    await expect(ins(ORG_SA_CAP, 'org', f.A)).rejects.toThrow(/takes no store/);
    expect((await ins(STORE_CAP, 'store', f.A)).wrote).toBe(true);
  }, 60000);
  it('no other file writes the table (ETL included)', () => {
    const root = path.resolve(__dirname, '../../../..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        if (n === 'node_modules' || n === '.next' || n === 'tests' || n === 'migrations' || n.startsWith('.')) continue;
        const p = path.join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx|mjs)$/.test(n) && /insert\(\s*personCapabilityBlocks\b|insert into person_capability_blocks/i.test(readFileSync(p, 'utf8'))) hits.push(path.relative(root, p).replace(/\\/g, '/'));
      }
    };
    for (const d of ['packages', 'apps', 'scripts']) walk(path.join(root, d));
    expect(hits).toEqual(['packages/db/src/repo/person-capability-blocks.ts']);
  });
});

describe('L6 - the blocks memo is not stale across savepoint children', () => {
  it('a block written in a savepoint child is seen by the root, and a lift in a child likewise', async () => {
    const f = await fixture('l6');
    const x = actor(f.orgId, f.cashierId);
    const check = (tx: Tx) => authorize(tx, x, STORE_CAP, { storeId: f.A }).then(() => true, (e: unknown) => (e instanceof AuthorizationError ? false : Promise.reject(e)));
    await sql`insert into person_grants (person_id, grant_name, grant_source, granted_by, store_id) values (${f.cashierId}, ${STORE_CAP}, 'grant', ${f.adminId}, ${f.A})`;
    const r = await asOrg(f.orgId, async (tx) => {
      const first = await check(tx);
      await tx.transaction((child) => blockCapabilityAsActor(child, f.admin, { personId: f.cashierId, capability: STORE_CAP, storeId: f.A, reason: REASON }));
      const rootAfterChildBlock = await check(tx);
      const [row] = await tx.execute<{ id: string }>(dsql`select id from person_capability_blocks where person_id = ${f.cashierId} and lifted_at is null`);
      await tx.transaction((child) => unblockCapabilityAsActor(child, f.admin, { blockId: row!.id, reason: 'Back on the till' }));
      return { first, rootAfterChildBlock, rootAfterChildLift: await check(tx) };
    });
    expect(r).toEqual({ first: true, rootAfterChildBlock: false, rootAfterChildLift: true });
  }, 60000);
});

describe('L7 - lifting needs a real reason and the setter\'s rank', () => {
  it('a 2-character lift reason is refused', async () => {
    const f = await fixture('l7a');
    await block(f, f.admin, f.cashierId, STORE_CAP, f.A);
    const id = await activeBlockId(f.cashierId);
    await expect(asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin2, { blockId: id, reason: 'ok' }))).rejects.toThrow(/too short/);
    expect((await sql`select 1 from person_capability_blocks where id = ${id} and lifted_at is null`).length).toBe(1);
  }, 60000);
  it('a block set by a super admin on a non-admin cannot be lifted by an admin; the super admin can', async () => {
    const f = await fixture('l7b');
    await block(f, f.superAdmin, f.cashierId, STORE_CAP, f.A);
    const id = await activeBlockId(f.cashierId);
    await expect(asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: id, reason: 'Trying to lift it' }))).rejects.toThrow(/more senior|senior/);
    expect((await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.superAdmin, { blockId: id, reason: 'Owner lifts it' }))).wrote).toBe(true);
  }, 60000);
  it('an admin-set block is lifted by another admin (equal rank)', async () => {
    const f = await fixture('l7c');
    await block(f, f.admin, f.cashierId, STORE_CAP, f.A);
    const id = await activeBlockId(f.cashierId);
    expect((await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin2, { blockId: id, reason: 'Second admin agrees' }))).wrote).toBe(true);
  }, 60000);
});
