import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-688 - block ONE permission for ONE person (C:\shareat\688-spec.md). Real Postgres, real `authorize()`.
 * Ian, 5 Dec 2026: "i can untick to staff 1 but every other staff is unaffected".
 *
 * Fixture: org, stores A and B, a super_admin, an admin, a Cashier position with `confirm_receipt` ON at A and at B, cashier X (hired at A and at B) and cashier Y (hired at A).
 * Each leg names the mutant it kills (it is red if the fix is removed): block ignored, block not store-scoped, reconcile undoes the block, an admin blockable by a manager-level actor,
 * self-block allowed, no audit row, mirror (heldCapabilities) not updated.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
}

import { transaction, APP_ROLE, type Tx } from '@shareat/db';
import {
  authorize,
  AuthorizationError,
  blockCapabilityAsActor,
  can,
  CAPABILITIES,
  CAPABILITY_SCOPE,
  grantsConfer,
  heldCapabilities,
  unblockCapabilityAsActor,
  type Actor,
  type Capability,
} from '@shareat/auth';
import { createEmployment, OFFERABLE_TO_POSITIONS, seedCanonicalPositions, setPositionDefault } from '@shareat/domain';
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
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });
const CAP = 'confirm_receipt' as const; // store-scoped, offerable to positions, held by no staff role
const ORG_CAP: Capability = OFFERABLE_TO_POSITIONS.find((c) => CAPABILITY_SCOPE[c] === 'org' && grantsConfer(c))!;
const REASON = 'Handled the cash drawer badly';

async function person(orgId: string, name: string, role: string | null, storeIds: string[]): Promise<string> {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
  if (role) await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
  for (const s of storeIds) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${s}, 'manual')`;
  await sql`update persons set account_status = 'active' where id = ${p!.id}`;
  return p!.id;
}

async function fixture(hint: string) {
  const code = uid(`t688-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`T688 Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [a] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}a`)}, 'Store A') returning id`;
  const [b] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}b`)}, 'Store B') returning id`;
  const storeAId = a!.id;
  const storeBId = b!.id;
  const superId = await person(orgId, 'Owner', 'super_admin', [storeAId, storeBId]);
  const adminId = await person(orgId, 'Admin', 'admin', [storeAId, storeBId]);
  const otherAdminId = await person(orgId, 'Other Admin', 'admin', [storeAId, storeBId]);
  const admin = actor(orgId, adminId);

  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  const [cashier] = await sql<{ id: string }[]>`select id from positions where org_id = ${orgId} and store_id is null and name = 'Cashier'`;
  const cashierId = cashier!.id;
  for (const storeId of [storeAId, storeBId]) {
    for (const capability of [CAP, ORG_CAP]) {
      await asOrg(orgId, (tx) => setPositionDefault(tx, admin, { positionId: cashierId, storeId, capability, on: true }));
    }
  }

  const hire = async (name: string, storeIds: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${uid(name)}) returning id`;
    for (const storeId of storeIds) {
      await asOrg(orgId, (tx) =>
        createEmployment(tx, admin, { storeId, personId: p!.id, employmentStatus: 'probationary', startedOn: '2026-01-05', positionIds: [cashierId], primaryPositionId: cashierId }),
      );
    }
    await sql`update persons set account_status = 'active' where id = ${p!.id}`;
    return p!.id;
  };
  const xId = await hire('cashierX', [storeAId, storeBId]);
  const yId = await hire('cashierY', [storeAId]);
  return { orgId, storeAId, storeBId, cashierId, superId, adminId, otherAdminId, admin, superAdmin: actor(orgId, superId), x: actor(orgId, xId), y: actor(orgId, yId), xId, yId };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const block = (f: Fixture, by: Actor, personId: string, extra: { capability?: Capability; storeId?: string | null; reason?: string } = {}) =>
  asOrg(f.orgId, (tx) => blockCapabilityAsActor(tx, by, { personId, capability: extra.capability ?? CAP, storeId: extra.storeId === undefined ? f.storeAId : extra.storeId, reason: extra.reason ?? REASON }));
const allowedAt = (f: Fixture, who: Actor, storeId: string, capability: Capability = CAP) =>
  asOrg(f.orgId, (tx) => authorize(tx, who, capability, { storeId })).then(
    () => true,
    (e: unknown) => {
      if (e instanceof AuthorizationError) return false;
      throw e;
    },
  );

describe('B1 - a blocked person is refused while another cashier at the same store is allowed (kills: block ignored)', () => {
  it('X is refused at A after the block; Y, the same position at the same store, still does it; the refusal names the block', async () => {
    const f = await fixture('b1');
    expect(await allowedAt(f, f.x, f.storeAId), 'sanity: X holds it through the position before the block').toBe(true);
    await block(f, f.admin, f.xId);
    expect(await allowedAt(f, f.x, f.storeAId)).toBe(false);
    expect(await allowedAt(f, f.y, f.storeAId)).toBe(true);
    await expect(asOrg(f.orgId, (tx) => authorize(tx, f.x, CAP, { storeId: f.storeAId }))).rejects.toThrow(/blocked/);
    const refusal = await asOrg(f.orgId, (tx) => authorize(tx, f.x, CAP, { storeId: f.storeAId })).catch((e: AuthorizationError) => e);
    expect((refusal as AuthorizationError).userMessage ?? (refusal as Error).message).toMatch(/turned off/i);
    // can() (the non-logging yes/no used for menus and probes) agrees with authorize().
    expect(await asOrg(f.orgId, (tx) => can(tx, f.x, CAP, { storeId: f.storeAId }))).toBe(false);
  }, 60000);
});

describe('B2 - a block at store A does not touch store B (kills: block not store-scoped)', () => {
  it('X is refused at A but still allowed at B', async () => {
    const f = await fixture('b2');
    await block(f, f.admin, f.xId, { storeId: f.storeAId });
    expect(await allowedAt(f, f.x, f.storeAId)).toBe(false);
    expect(await allowedAt(f, f.x, f.storeBId)).toBe(true);
  }, 60000);
});

describe('B3 - lifting the block restores access with no re-grant', () => {
  it('after Unblock X is allowed at A again, and the row stays (lifted, not deleted)', async () => {
    const f = await fixture('b3');
    await block(f, f.admin, f.xId);
    const [row] = await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${f.xId} and lifted_at is null`;
    const grantsBefore = await sql`select count(*)::int as n from person_grants where person_id = ${f.xId} and revoked_at is null`;
    await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: row!.id, reason: 'Retrained, trusted again' }));
    expect(await allowedAt(f, f.x, f.storeAId)).toBe(true);
    const grantsAfter = await sql`select count(*)::int as n from person_grants where person_id = ${f.xId} and revoked_at is null`;
    expect(grantsAfter[0]!.n).toBe(grantsBefore[0]!.n);
    const kept = await sql<{ lifted_by: string; lift_reason: string }[]>`select lifted_by, lift_reason from person_capability_blocks where id = ${row!.id}`;
    expect(kept[0]!.lifted_by).toBe(f.adminId);
    expect(kept[0]!.lift_reason).toBe('Retrained, trusted again');
    // a second block after a lift is allowed (the unique index is on ACTIVE rows only)
    expect((await block(f, f.admin, f.xId)).wrote).toBe(true);
  }, 60000);
});

describe('B4 - the position reconcile after a job change does not undo the block (kills: the reconcile undoes the block)', () => {
  it('the position default is switched off and on again (which reconciles every holder and re-materialises the grant), and X is STILL refused at A', async () => {
    const f = await fixture('b4');
    await block(f, f.admin, f.xId);
    await asOrg(f.orgId, (tx) => setPositionDefault(tx, f.admin, { positionId: f.cashierId, storeId: f.storeAId, capability: CAP, on: false }));
    await asOrg(f.orgId, (tx) => setPositionDefault(tx, f.admin, { positionId: f.cashierId, storeId: f.storeAId, capability: CAP, on: true }));
    const held = await sql`select 1 from person_grants where person_id = ${f.xId} and grant_name = ${CAP} and grant_source = 'position' and revoked_at is null`;
    expect(held.length, 'sanity: the position grant is back, and only the block stops it').toBeGreaterThan(0);
    expect(await allowedAt(f, f.x, f.storeAId)).toBe(false);
    const active = await sql`select 1 from person_capability_blocks where person_id = ${f.xId} and lifted_at is null`;
    expect(active.length).toBe(1);
    expect(await allowedAt(f, f.y, f.storeAId)).toBe(true);
  }, 60000);
});

describe('B5 - who may block whom (kills: an admin blockable by a non-super actor; a super_admin blockable)', () => {
  it('an admin cannot block another admin; a super_admin can; nobody can block a super_admin', async () => {
    const f = await fixture('b5');
    await expect(block(f, f.admin, f.otherAdminId)).rejects.toThrow(/super_admin/);
    expect((await block(f, f.superAdmin, f.otherAdminId)).wrote).toBe(true);
    await expect(block(f, f.admin, f.superId, { capability: CAP })).rejects.toThrow(/never blockable/);
    // lifting a block on an admin needs a super admin too
    const [row] = await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${f.otherAdminId} and lifted_at is null`;
    await expect(asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: row!.id, reason: 'changed my mind' }))).rejects.toThrow(/super_admin/);
    await expect(asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.superAdmin, { blockId: row!.id, reason: 'changed my mind' }))).resolves.toEqual({ wrote: true });
  }, 60000);

  it('a stray block row on a super_admin never denies them (the read side cannot lock the owner out)', async () => {
    const f = await fixture('b5b');
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${f.orgId}, ${f.superId}, ${CAP}, ${f.storeAId}, 'inserted by hand', ${f.adminId})`;
    expect(await allowedAt(f, f.superAdmin, f.storeAId)).toBe(true);
  }, 60000);

  it('an admin target that is blocked IS denied (the block is real for an admin)', async () => {
    const f = await fixture('b5c');
    await block(f, f.superAdmin, f.otherAdminId, { capability: CAP });
    expect(await allowedAt(f, actor(f.orgId, f.otherAdminId), f.storeAId)).toBe(false);
    expect(await allowedAt(f, f.admin, f.storeAId)).toBe(true);
  }, 60000);
});

describe('B6 - nobody blocks or unblocks themselves (kills: self-block allowed)', () => {
  it('an admin may not block themselves, and may not lift a block on themselves', async () => {
    const f = await fixture('b6');
    await expect(block(f, f.admin, f.adminId)).rejects.toThrow(/themselves|your own/i);
    await block(f, f.superAdmin, f.adminId);
    const [row] = await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${f.adminId} and lifted_at is null`;
    await expect(asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: row!.id, reason: 'letting myself off' }))).rejects.toThrow(/themselves|your own/i);
    const stillBlocked = await sql`select 1 from person_capability_blocks where id = ${row!.id} and lifted_at is null`;
    expect(stillBlocked.length).toBe(1);
  }, 60000);
});

describe('B7 - audit rows (kills: no audit)', () => {
  it('one capability.blocked and one capability.unblocked row, each with before and after, naming the person', async () => {
    const f = await fixture('b7');
    await block(f, f.admin, f.xId);
    // a repeat is not an event
    expect((await block(f, f.admin, f.xId)).wrote).toBe(false);
    const [row] = await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${f.xId} and lifted_at is null`;
    await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: row!.id, reason: 'Back on the till' }));
    const rows = await sql<{ action: string; entity_id: string; actor_person_id: string; before: Record<string, unknown>; after: Record<string, unknown> }[]>`
      select action, entity_id, actor_person_id, before, after from audit_log where org_id = ${f.orgId} and action in ('capability.blocked', 'capability.unblocked') order by occurred_at`;
    expect(rows.map((r) => r.action)).toEqual(['capability.blocked', 'capability.unblocked']);
    expect(rows[0]!.entity_id).toBe(f.xId);
    expect(rows[0]!.actor_person_id).toBe(f.adminId);
    expect(rows[0]!.before).toMatchObject({ blocked: false, capability: CAP, atStoreId: f.storeAId });
    expect(rows[0]!.after).toMatchObject({ blocked: true, capability: CAP, atStoreId: f.storeAId, reason: REASON });
    expect(rows[1]!.before).toMatchObject({ blocked: true });
    expect(rows[1]!.after).toMatchObject({ blocked: false, reason: 'Back on the till' });
  }, 60000);
});

describe('B8 - the mirror (heldCapabilities, which feeds the menus and the POS tabs) agrees with authorize (kills: mirror not updated)', () => {
  it('a store block removes the capability at that store only; an org-wide block removes it everywhere', async () => {
    const f = await fixture('b8');
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x, f.storeAId))).has(CAP)).toBe(true);
    await block(f, f.admin, f.xId, { capability: CAP, storeId: f.storeAId });
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x, f.storeAId))).has(CAP)).toBe(false);
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x, f.storeBId))).has(CAP), 'store B is untouched').toBe(true);
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.y, f.storeAId))).has(CAP), 'Y is untouched').toBe(true);
    // with no store named the page stays openable (the action is refused at its own store)
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x))).has(CAP)).toBe(true);

    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x))).has(ORG_CAP), 'sanity: X holds the org-scoped one').toBe(true);
    await block(f, f.admin, f.xId, { capability: ORG_CAP, storeId: null });
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x))).has(ORG_CAP)).toBe(false);
    expect(await allowedAt(f, f.x, f.storeAId, ORG_CAP)).toBe(false);
    expect((await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.y))).has(ORG_CAP)).toBe(true);
  }, 60000);
});

describe('B9 - the write rules', () => {
  it('a short reason, a missing store for a store-scoped permission, a store for an org-scoped one, an unknown permission and a platform one are all refused', async () => {
    const f = await fixture('b9');
    await expect(block(f, f.admin, f.xId, { reason: 'too bad' })).rejects.toThrow(/too short/);
    await expect(block(f, f.admin, f.xId, { storeId: null })).rejects.toThrow(/needs a store/);
    await expect(block(f, f.admin, f.xId, { capability: ORG_CAP, storeId: f.storeAId })).rejects.toThrow(/org-scoped/);
    await expect(block(f, f.admin, f.xId, { capability: 'not_a_capability' as Capability })).rejects.toThrow(/not a known capability/);
    const platform = CAPABILITIES.find((c) => CAPABILITY_SCOPE[c] === 'platform')!;
    await expect(block(f, f.admin, f.xId, { capability: platform, storeId: null })).rejects.toThrow(/platform/);
    // a person with only a cashier's access cannot block anyone (grant_capability is the gate)
    await expect(block(f, f.y, f.xId)).rejects.toBeInstanceOf(AuthorizationError);
    expect(await sql`select 1 from person_capability_blocks where org_id = ${f.orgId}`).toHaveLength(0);
  }, 60000);

  it('a second active block for the same person, permission and store writes nothing; a block in another org is invisible', async () => {
    const f = await fixture('b9b');
    expect((await block(f, f.admin, f.xId)).wrote).toBe(true);
    expect((await block(f, f.admin, f.xId)).wrote).toBe(false);
    expect(await sql`select 1 from person_capability_blocks where person_id = ${f.xId}`).toHaveLength(1);
    const [row] = await sql<{ id: string }[]>`select id from person_capability_blocks where person_id = ${f.xId}`;
    const g = await fixture('b9c');
    await expect(asOrg(g.orgId, (tx) => unblockCapabilityAsActor(tx, g.admin, { blockId: row!.id, reason: 'not my organisation' }))).rejects.toThrow(/does not exist/);
    expect(await allowedAt(f, f.x, f.storeAId)).toBe(false);
  }, 60000);
});

describe('B10 - the per-transaction memo of a person\'s blocks is dropped by the two writers (kills: a stale memo)', () => {
  it('in ONE transaction: allowed, then blocked (refused at once), then unblocked (allowed at once)', async () => {
    const f = await fixture('b10');
    const results = await asOrg(f.orgId, async (tx) => {
      const check = () => authorize(tx, f.x, CAP, { storeId: f.storeAId }).then(() => true, (e: unknown) => (e instanceof AuthorizationError ? false : Promise.reject(e)));
      const first = await check();
      await blockCapabilityAsActor(tx, f.admin, { personId: f.xId, capability: CAP, storeId: f.storeAId, reason: REASON });
      const blocked = await check();
      const [row] = await tx.execute<{ id: string }>(dsql`select id from person_capability_blocks where person_id = ${f.xId} and lifted_at is null`);
      await unblockCapabilityAsActor(tx, f.admin, { blockId: row!.id, reason: 'Back on the till' });
      const after = await check();
      return { first, blocked, after };
    });
    expect(results).toEqual({ first: true, blocked: false, after: true });
  }, 60000);
});
