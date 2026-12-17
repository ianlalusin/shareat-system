import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-695 - the writers behind the two permission screens (C:\shareat\695-spec.md), against real Postgres and real `authorize()`:
 * the person switch rules, "All stores" and the store added later, the batch "Reset to job defaults" (all or nothing, stale, self, rank, reason, audit with one batchId, POS refresh),
 * the job's "All stores" default, and the gate (a person without grant_capability is refused everywhere). Each leg names the mutant it kills.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { transaction, APP_ROLE, accessRepo, personCapabilityBlocksRepo, type Tx } from '@shareat/db';
import {
  authorize,
  AuthorizationError,
  assignRole,
  blockCapabilityAsActor,
  grantCapabilityAsActor,
  unblockCapabilityAsActor,
  CAPABILITY_MATRIX,
  CAPABILITY_SCOPE,
  grantsConfer,
  heldCapabilities,
  type Actor,
  type Capability,
} from '@shareat/auth';
import {
  ALL_STORES_PREFIX,
  applyPermissionReset,
  computePermissionRows,
  createEmployment,
  loadPersonPermissionState,
  OFFERABLE_TO_POSITIONS,
  seedCanonicalPositions,
  setPersonPermission,
  setPositionDefault,
  setPositionDefaultAllStores,
  STALE_BATCH,
} from '@shareat/domain';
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
const STORE_CAPS = OFFERABLE_TO_POSITIONS.filter((c) => CAPABILITY_SCOPE[c] === 'store' && grantsConfer(c) && !CAPABILITY_MATRIX[c].staff && !CAPABILITY_MATRIX[c].manager);
const CAP = 'confirm_receipt' as Capability; // job gives it (Cashier default at A and B)
const CAP2 = STORE_CAPS.find((c) => c !== CAP)!; // Server default at A only
const CAP3 = STORE_CAPS.find((c) => c !== CAP && c !== CAP2)!; // no job gives it
const CAP4 = STORE_CAPS.find((c) => c !== CAP && c !== CAP2 && c !== CAP3)!;
const ORG_CAP: Capability = OFFERABLE_TO_POSITIONS.find((c) => CAPABILITY_SCOPE[c] === 'org' && grantsConfer(c) && !CAPABILITY_MATRIX[c].staff && !CAPABILITY_MATRIX[c].manager)!;
const WHY = 'Handled the cash drawer badly';

async function person(orgId: string, name: string, role: string | null, storeIds: string[]): Promise<string> {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
  if (role) await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
  for (const s of storeIds) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${s}, 'manual')`;
  await sql`update persons set account_status = 'active' where id = ${p!.id}`;
  return p!.id;
}

async function fixture(hint: string) {
  const code = uid(`t695-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`T695 Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [a] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}a`)}, 'Lipa') returning id`;
  const [b] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}b`)}, 'Malvar') returning id`;
  const [c] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}c`)}, 'Batangas') returning id`;
  const A = a!.id;
  const B = b!.id;
  const C = c!.id;
  const superId = await person(orgId, 'Owner', 'super_admin', [A, B, C]);
  const adminId = await person(orgId, 'Admin', 'admin', [A, B, C]);
  const admin2Id = await person(orgId, 'Other Admin', 'admin', [A, B, C]);
  const admin = actor(orgId, adminId);
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  const pos = async (name: string) => (await sql<{ id: string }[]>`select id from positions where org_id = ${orgId} and store_id is null and name = ${name}`)[0]!.id;
  const cashierId = await pos('Cashier');
  const serverId = await pos('Server');
  for (const storeId of [A, B]) {
    for (const capability of [CAP, ORG_CAP]) await asOrg(orgId, (tx) => setPositionDefault(tx, admin, { positionId: cashierId, storeId, capability, on: true }));
  }
  await asOrg(orgId, (tx) => setPositionDefault(tx, admin, { positionId: serverId, storeId: A, capability: CAP2, on: true }));
  for (const s of [A, B]) await sql`insert into pos_stores (org_id, store_id, mode, changed_by) values (${orgId}, ${s}, 'off', ${adminId})`;

  const hire = async (name: string, jobs: Array<{ storeId: string; positionIds: string[] }>) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${uid(name)}) returning id`;
    for (const j of jobs) {
      await asOrg(orgId, (tx) =>
        createEmployment(tx, admin, { storeId: j.storeId, personId: p!.id, employmentStatus: 'probationary', startedOn: '2026-01-05', positionIds: j.positionIds, primaryPositionId: j.positionIds[0]! }),
      );
    }
    await sql`update persons set account_status = 'active' where id = ${p!.id}`;
    return p!.id;
  };
  const xId = await hire('cashierX', [{ storeId: A, positionIds: [cashierId, serverId] }, { storeId: B, positionIds: [cashierId] }]);
  const yId = await hire('cashierY', [{ storeId: A, positionIds: [cashierId] }]);
  return { orgId, A, B, C, cashierId, serverId, superId, adminId, admin2Id, admin, superAdmin: actor(orgId, superId), x: actor(orgId, xId), xId, yId, hire };
}
type F = Awaited<ReturnType<typeof fixture>>;

const setP = (f: F, by: Actor, personId: string, a: { capability?: Capability; where?: 'here' | 'all'; on: boolean; reason?: string; storeId?: string | null }) =>
  asOrg(f.orgId, (tx) => setPersonPermission(tx, by, { personId, storeId: a.storeId === undefined ? f.A : a.storeId, capability: a.capability ?? CAP, where: a.where ?? 'here', on: a.on, ...(a.reason ? { reason: a.reason } : {}) }));
const allowedAt = (f: F, who: Actor, storeId: string, capability: Capability = CAP) =>
  asOrg(f.orgId, (tx) => authorize(tx, who, capability, { storeId })).then(
    () => true,
    (e: unknown) => {
      if (e instanceof AuthorizationError) return false;
      throw e;
    },
  );
const blocks = (personId: string, capability: Capability = CAP) =>
  sql<{ id: string; store_id: string | null; reason: string }[]>`select id, store_id, reason from person_capability_blocks where person_id = ${personId} and capability = ${capability} and lifted_at is null order by store_id nulls first`;
const grants = (personId: string, capability: Capability) =>
  sql<{ id: string; store_id: string | null; grant_source: string }[]>`select id, store_id, grant_source from person_grants where person_id = ${personId} and grant_name = ${capability} and revoked_at is null`;
const auditRows = (orgId: string, action: string) => sql<{ entity_id: string; after: Record<string, unknown> }[]>`select entity_id, after from audit_log where org_id = ${orgId} and action = ${action} order by occurred_at, id`;
const msg = (e: unknown) => (e as { userMessage?: string }).userMessage ?? (e as Error).message;
const stateVersion = async (s: string) => (await sql<{ v: number }[]>`select state_version::int as v from pos_stores where store_id = ${s}`)[0]!.v;

describe('P2 - personHere equals heldCapabilities for role + two jobs + a grant + a block (kills: personHere computed without blocks / without grants / without jobs)', () => {
  it('every offerable permission agrees at Lipa; at Malvar too apart from the one store-level grant', async () => {
    const f = await fixture('p2');
    await setP(f, f.admin, f.xId, { capability: CAP3, on: true, reason: WHY }); // hand grant at Lipa (store-level)
    await setP(f, f.admin, f.xId, { capability: CAP4, where: 'all', on: true, reason: WHY }); // person-level grant (all stores)
    await setP(f, f.admin, f.xId, { capability: CAP, on: false, reason: WHY }); // block at Lipa (the job gives it)
    const state = await asOrg(f.orgId, (tx) => loadPersonPermissionState(tx, f.orgId, f.xId));
    // heldCapabilities is deliberately permissive about WHICH store a grant is for, so at Malvar the rows whose grants sit at Lipa are not compared
    const atLipa = new Set<string>(state.grants.filter((g) => g.storeId === f.A).map((g) => g.grantName));
    for (const store of [f.A, f.B]) {
      const rows = computePermissionRows(state, OFFERABLE_TO_POSITIONS, store);
      const held = await asOrg(f.orgId, (tx) => heldCapabilities(tx, f.x, store));
      for (const r of rows) {
        if (store === f.B && atLipa.has(r.capability)) continue;
        expect(r.personHere, `${r.capability} at ${store === f.A ? 'Lipa' : 'Malvar'}`).toBe(held.has(r.capability));
      }
    }
    const rowsA = computePermissionRows(state, [CAP, CAP2, CAP3, CAP4], f.A);
    expect(rowsA.map((r) => r.personHere)).toEqual([false, true, true, true]); // blocked, Server job, hand grant, person-level grant
  }, 120000);
});

describe('P3 - switch rules (kills: off writes a grant / on writes a block / back-to-job keeps the exception / reason not required / reason required for back-to-job)', () => {
  it('off what the job gives is a block; back to the job removes it with no reason; the reason is required only for the exception', async () => {
    const f = await fixture('p3a');
    await expect(setP(f, f.admin, f.xId, { on: false })).rejects.toThrow(/reason/i);
    await expect(setP(f, f.admin, f.xId, { on: false, reason: 'short' })).rejects.toThrow();
    expect(await blocks(f.xId)).toHaveLength(0);
    await setP(f, f.admin, f.xId, { on: false, reason: WHY });
    const b = await blocks(f.xId);
    expect(b.map((r) => r.store_id)).toEqual([f.A]);
    expect(await allowedAt(f, f.x, f.A)).toBe(false);
    expect(await allowedAt(f, f.x, f.B)).toBe(true);
    expect(await grants(f.xId, CAP).then((g) => g.filter((x) => x.grant_source === 'grant'))).toHaveLength(0);
    await setP(f, f.admin, f.xId, { on: true }); // back to the job: no reason
    expect(await blocks(f.xId)).toHaveLength(0);
    expect(await allowedAt(f, f.x, f.A)).toBe(true);
  }, 120000);

  it('on what the job does not give is a hand grant at that store; back to the job revokes it with no reason; audited', async () => {
    const f = await fixture('p3b');
    await expect(setP(f, f.admin, f.xId, { capability: CAP3, on: true })).rejects.toThrow(/reason/i);
    await setP(f, f.admin, f.xId, { capability: CAP3, on: true, reason: WHY });
    expect((await grants(f.xId, CAP3)).map((g) => [g.store_id, g.grant_source])).toEqual([[f.A, 'grant']]);
    expect(await allowedAt(f, f.x, f.A, CAP3)).toBe(true);
    expect(await allowedAt(f, f.x, f.B, CAP3)).toBe(false);
    expect((await auditRows(f.orgId, 'capability.granted')).some((r) => r.after.reason === WHY)).toBe(true);
    await setP(f, f.admin, f.xId, { capability: CAP3, on: false });
    expect(await grants(f.xId, CAP3)).toHaveLength(0);
    expect(await allowedAt(f, f.x, f.A, CAP3)).toBe(false);
    expect((await auditRows(f.orgId, 'capability.grant_revoked')).length).toBe(1);
  }, 120000);

  it('an organisation-level permission has ONE switch: off is an org-wide block, on lifts it', async () => {
    const f = await fixture('p3c');
    await setP(f, f.admin, f.xId, { capability: ORG_CAP, on: false, reason: WHY, storeId: null });
    expect((await blocks(f.xId, ORG_CAP)).map((r) => r.store_id)).toEqual([null]);
    await setP(f, f.admin, f.xId, { capability: ORG_CAP, on: true, storeId: null });
    expect(await blocks(f.xId, ORG_CAP)).toHaveLength(0);
  }, 120000);
});

describe('P4 - "All stores" writes one row per assigned store, and a store added later inherits it (kills: all-stores writes only the picked store; new-store inheritance skipped)', () => {
  it('OFF writes a marked block at every assigned store; ON lifts them all', async () => {
    const f = await fixture('p4a');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    const b = await blocks(f.xId);
    expect(b.map((r) => r.store_id).sort()).toEqual([f.A, f.B].sort());
    expect(b.every((r) => r.reason.startsWith(ALL_STORES_PREFIX))).toBe(true);
    await setP(f, f.admin, f.xId, { where: 'all', on: true });
    expect(await blocks(f.xId)).toHaveLength(0);
  }, 120000);

  it('a block set with All stores reaches a store assigned later (manual scope and a new hire there)', async () => {
    const f = await fixture('p4b');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    await asOrg(f.orgId, async (tx) => {
      await accessRepo.grantStoreScope(tx, { personId: f.xId, storeId: f.C, grantedBy: f.adminId, source: 'manual' });
    });
    expect((await blocks(f.xId)).map((r) => r.store_id).sort()).toEqual([f.A, f.B, f.C].sort());
    // a one-store block is NOT inherited
    const g = await fixture('p4b2');
    await setP(g, g.admin, g.xId, { on: false, reason: WHY });
    await asOrg(g.orgId, async (tx) => {
      await accessRepo.grantStoreScope(tx, { personId: g.xId, storeId: g.C, grantedBy: g.adminId, source: 'manual' });
    });
    expect((await blocks(g.xId)).map((r) => r.store_id)).toEqual([g.A]);
    // hiring them at a new store runs the same inheritance
    const h = await fixture('p4b3');
    await setP(h, h.admin, h.xId, { where: 'all', on: false, reason: WHY });
    await asOrg(h.orgId, (tx) => createEmployment(tx, h.admin, { storeId: h.C, personId: h.xId, employmentStatus: 'probationary', startedOn: '2026-02-01', positionIds: [h.cashierId], primaryPositionId: h.cashierId }));
    expect((await blocks(h.xId)).map((r) => r.store_id)).toContain(h.C);
  }, 180000);

  it('ON for all stores is one person-level grant that already holds at a store assigned later', async () => {
    const f = await fixture('p4c');
    await setP(f, f.admin, f.xId, { capability: CAP3, where: 'all', on: true, reason: WHY });
    expect((await grants(f.xId, CAP3)).map((g) => g.store_id)).toEqual([null]);
    expect(await allowedAt(f, f.x, f.A, CAP3)).toBe(true);
    expect(await allowedAt(f, f.x, f.B, CAP3)).toBe(true);
    await asOrg(f.orgId, async (tx) => {
      await accessRepo.grantStoreScope(tx, { personId: f.xId, storeId: f.C, grantedBy: f.adminId, source: 'manual' });
    });
    expect(await allowedAt(f, f.x, f.C, CAP3)).toBe(true);
  }, 120000);
});

/** X with a block (CAP at Lipa) and a hand grant (CAP3 at Lipa); returns their item descriptors. */
async function twoExceptions(f: F, personId = f.xId) {
  await setP(f, f.admin, personId, { on: false, reason: WHY });
  await setP(f, f.admin, personId, { capability: CAP3, on: true, reason: WHY });
  const [bl] = await blocks(personId);
  const [gr] = await grants(personId, CAP3);
  return { block: { personId, kind: 'block' as const, id: bl!.id }, grant: { personId, kind: 'grant' as const, id: gr!.id } };
}
const reset = (f: F, by: Actor, items: Array<{ personId: string; kind: 'grant' | 'block'; id: string }>, reason = 'Back to the job defaults', storeId = f.A) =>
  asOrg(f.orgId, (tx) => applyPermissionReset(tx, by, { storeId, items, reason }));

describe('P5 - person reset: the batch', () => {
  it('resets the ticked rows, keeps the unticked, audits one reset_applied + one row per item with ONE batchId, bumps POS for each store (kills: batchId missing; POS not bumped)', async () => {
    const f = await fixture('p5a');
    const { block, grant } = await twoExceptions(f);
    // a person-wide grant too, so the batch touches every store X works at
    await setP(f, f.admin, f.xId, { capability: CAP4, where: 'all', on: true, reason: WHY });
    const [wide] = await grants(f.xId, CAP4);
    const before = [await stateVersion(f.A), await stateVersion(f.B)];
    const r = await reset(f, f.admin, [grant, { personId: f.xId, kind: 'grant', id: wide!.id }]); // the block is left unticked
    expect(r.applied).toBe(2);
    expect(await grants(f.xId, CAP3)).toHaveLength(0);
    expect(await grants(f.xId, CAP4)).toHaveLength(0);
    expect(await blocks(f.xId)).toHaveLength(1); // unticked block kept
    const after = [await stateVersion(f.A), await stateVersion(f.B)];
    expect(after[0]! > before[0]!, 'Lipa refreshed').toBe(true);
    expect(after[1]! > before[1]!, 'Malvar refreshed (the person-wide grant reaches it)').toBe(true);
    const done = await auditRows(f.orgId, 'permissions.reset_applied');
    expect(done).toHaveLength(1);
    expect(done[0]!.after.batchId).toBe(r.batchId);
    const revoked = (await auditRows(f.orgId, 'capability.grant_revoked')).filter((x) => x.after.batchId === r.batchId);
    expect(revoked).toHaveLength(2);
    // now the block, in a second batch: unblocked row carries ITS batchId
    const r2 = await reset(f, f.admin, [block]);
    const lifted = (await auditRows(f.orgId, 'capability.unblocked')).filter((x) => x.after.batchId === r2.batchId);
    expect(lifted).toHaveLength(1);
    expect(r2.batchId).not.toBe(r.batchId);
  }, 180000);

  it('all or nothing: when the last item is refused (a block a Super admin set), the first item is NOT applied (kills: reset not atomic)', async () => {
    const f = await fixture('p5b');
    const { grant } = await twoExceptions(f);
    await asOrg(f.orgId, (tx) => blockCapabilityAsActor(tx, f.superAdmin, { personId: f.yId, capability: CAP, storeId: f.A, reason: WHY }));
    const [yb] = await blocks(f.yId);
    await expect(reset(f, f.admin, [grant, { personId: f.yId, kind: 'block', id: yb!.id }])).rejects.toThrow(/senior/i);
    expect(await grants(f.xId, CAP3), 'the grant is still there').toHaveLength(1);
    expect(await blocks(f.yId)).toHaveLength(1);
    expect(await auditRows(f.orgId, 'permissions.reset_applied')).toHaveLength(0);
    expect((await auditRows(f.orgId, 'capability.grant_revoked')).length).toBe(0);
  }, 180000);

  it('a stale item (already lifted) refuses the WHOLE batch with the exact sentence and saves nothing (kills: stale check removed)', async () => {
    const f = await fixture('p5c');
    const { block, grant } = await twoExceptions(f);
    await setP(f, f.admin, f.xId, { on: true }); // someone lifts the block while the window is open
    const err = await reset(f, f.admin, [grant, block]).catch((e: unknown) => e);
    expect(msg(err)).toBe(STALE_BATCH);
    expect(msg(err)).toBe('Someone changed these permissions while the window was open — reopen and try again.');
    expect(await grants(f.xId, CAP3), 'nothing saved').toHaveLength(1);
    // a fabricated id and an id belonging to another person are stale too
    await expect(reset(f, f.admin, [{ personId: f.xId, kind: 'grant', id: '00000000-0000-4000-8000-000000000000' }])).rejects.toThrow();
    await expect(reset(f, f.admin, [{ personId: f.yId, kind: 'grant', id: grant.id }])).rejects.toThrow();
  }, 180000);

  it('self is refused; a super_admin target is refused; an admin target needs a super_admin; the reason needs 8 characters (kills each check removed)', async () => {
    const f = await fixture('p5d');
    const { grant } = await twoExceptions(f);
    // self: the admin has their own exception (given by the super admin)
    await asOrg(f.orgId, (tx) => blockCapabilityAsActor(tx, f.superAdmin, { personId: f.adminId, capability: CAP3, storeId: f.A, reason: WHY }));
    const [own] = await blocks(f.adminId, CAP3);
    expect(msg(await reset(f, f.admin, [{ personId: f.adminId, kind: 'block', id: own!.id }]).catch((e: unknown) => e))).toBe('You cannot reset your own permissions.');
    expect(await blocks(f.adminId, CAP3)).toHaveLength(1);
    // admin target: an admin actor is refused, the super admin may
    await expect(reset(f, f.admin, [{ personId: f.adminId, kind: 'block', id: own!.id }])).rejects.toThrow();
    await expect(reset(f, { orgId: f.orgId, personId: f.admin2Id }, [{ personId: f.adminId, kind: 'block', id: own!.id }])).rejects.toThrow(/Super admin|super_admin/);
    await reset(f, f.superAdmin, [{ personId: f.adminId, kind: 'block', id: own!.id }]);
    expect(await blocks(f.adminId, CAP3)).toHaveLength(0);
    // a super_admin target (a grant row written directly: no screen can create one)
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${f.superId}, ${CAP4}, ${f.superId}, 'grant', ${f.A})`;
    const [sg] = await grants(f.superId, CAP4);
    await expect(reset(f, f.admin, [{ personId: f.superId, kind: 'grant', id: sg!.id }])).rejects.toThrow(/never|Super admin/i);
    // reason
    expect(msg(await reset(f, f.admin, [grant], 'short').catch((e: unknown) => e))).toBe('Give a reason of at least 8 characters.');
    expect(await grants(f.xId, CAP3)).toHaveLength(1);
    await expect(reset(f, f.admin, [])).rejects.toThrow();
  }, 240000);
});

describe('P6 - job reset: holders x exceptions, one batch across people', () => {
  it('two holders, an exception each: unticking one person keeps theirs; the other is reset; one batchId across both people', async () => {
    const f = await fixture('p6');
    const a = await twoExceptions(f, f.xId);
    await setP(f, f.admin, f.yId, { on: false, reason: WHY });
    const [yb] = await blocks(f.yId);
    const r = await reset(f, f.admin, [a.block, a.grant]); // Y unticked
    expect((await blocks(f.xId)).length + (await grants(f.xId, CAP3)).length).toBe(0);
    expect(await blocks(f.yId)).toHaveLength(1);
    const done = await auditRows(f.orgId, 'permissions.reset_applied');
    expect(done[0]!.after.personIds).toEqual([f.xId]);
    // both people in one batch
    const r2 = await reset(f, f.admin, [{ personId: f.yId, kind: 'block', id: yb!.id }]);
    expect(r2.batchId).not.toBe(r.batchId);
  }, 180000);
});

describe('P7 - the job All stores switch (kills: only the picked store written; not audited; store-made allowed)', () => {
  it('sets the default at every active store in one transaction, reconciles holders, and audits position_default.set per store', async () => {
    const f = await fixture('p7');
    await asOrg(f.orgId, (tx) => setPositionDefaultAllStores(tx, f.admin, { positionId: f.cashierId, capability: CAP3, on: true }));
    const rows = await sql<{ store_id: string }[]>`select store_id from position_capability_defaults where position_id = ${f.cashierId} and capability = ${CAP3} and revoked_at is null`;
    expect(rows.map((r) => r.store_id).sort()).toEqual([f.A, f.B, f.C].sort());
    expect(await allowedAt(f, f.x, f.A, CAP3)).toBe(true); // holders reconciled
    expect(await allowedAt(f, f.x, f.B, CAP3)).toBe(true);
    const audit = (await auditRows(f.orgId, 'position_default.set')).filter((r) => (r.after as { capability?: string }).capability === CAP3);
    expect(audit).toHaveLength(3);
    await asOrg(f.orgId, (tx) => setPositionDefaultAllStores(tx, f.admin, { positionId: f.cashierId, capability: CAP3, on: false }));
    expect(await allowedAt(f, f.x, f.A, CAP3)).toBe(false);
    // a position made for one store has no all-stores
    const [own] = await sql<{ id: string }[]>`insert into positions (org_id, store_id, name, is_canonical, is_active) values (${f.orgId}, ${f.A}, 'Barista', false, true) returning id`;
    await expect(asOrg(f.orgId, (tx) => setPositionDefaultAllStores(tx, f.admin, { positionId: own!.id, capability: CAP3, on: true }))).rejects.toThrow(/one store/);
  }, 180000);
});

describe('P8 - the gate: a person without grant_capability is refused on every writer', () => {
  it('a cashier cannot switch, reset, or set a default; nothing changes', async () => {
    const f = await fixture('p8');
    const { block, grant } = await twoExceptions(f);
    const cashier = f.x; // holds no grant_capability
    await expect(setP(f, cashier, f.yId, { on: false, reason: WHY })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(reset(f, cashier, [block, grant])).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => setPositionDefaultAllStores(tx, cashier, { positionId: f.cashierId, capability: CAP3, on: true }))).rejects.toBeInstanceOf(AuthorizationError);
    expect(await blocks(f.yId)).toHaveLength(0);
    expect(await blocks(f.xId)).toHaveLength(1);
  }, 120000);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// FIX JOB (BOSS rulings from the audit): escalation guard, the missing refusals, one-place "[all stores]" inheritance with marker stripping, the no-store sentence.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const CANNOT_GIVE = 'You cannot give a permission you do not have yourself.';
const SAO = 'post_journal_entry' as Capability; // super-admin-only (an organisation-level permission an admin does not hold)

describe('F1 - escalation guard (kills: guard removed from setPersonPermission; guard removed from grantCapabilityAsActor; super-admin-only check removed)', () => {
  it('an admin cannot turn on a super-admin-only permission for anyone; a super admin can', async () => {
    const f = await fixture('f1a');
    const e = await setP(f, f.admin, f.yId, { capability: SAO, on: true, reason: WHY }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AuthorizationError);
    expect(msg(e)).toBe(CANNOT_GIVE);
    expect(await grants(f.yId, SAO)).toHaveLength(0);
    await setP(f, f.superAdmin, f.yId, { capability: SAO, on: true, reason: WHY });
    expect(await grants(f.yId, SAO)).toHaveLength(1);
  }, 120000);

  it('the same through grantCapabilityAsActor directly (the other door)', async () => {
    const f = await fixture('f1b');
    const e = await asOrg(f.orgId, (tx) => grantCapabilityAsActor(tx, f.admin, { personId: f.yId, capability: SAO })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AuthorizationError);
    expect(msg(e)).toBe(CANNOT_GIVE);
    expect(await grants(f.yId, SAO)).toHaveLength(0);
  }, 120000);

  it('an admin cannot give a permission they are blocked from themselves; the owner can', async () => {
    const f = await fixture('f1c');
    await asOrg(f.orgId, (tx) => blockCapabilityAsActor(tx, f.superAdmin, { personId: f.adminId, capability: CAP3, storeId: f.A, reason: WHY }));
    const e = await setP(f, f.admin, f.yId, { capability: CAP3, on: true, reason: WHY }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AuthorizationError);
    expect(msg(e)).toBe(CANNOT_GIVE);
    const e2 = await asOrg(f.orgId, (tx) => grantCapabilityAsActor(tx, f.admin, { personId: f.yId, capability: CAP3, atStoreId: f.A })).catch((x: unknown) => x);
    expect(msg(e2)).toBe(CANNOT_GIVE);
    expect(await grants(f.yId, CAP3)).toHaveLength(0);
    await setP(f, f.superAdmin, f.yId, { capability: CAP3, on: true, reason: WHY });
    expect(await grants(f.yId, CAP3)).toHaveLength(1);
  }, 120000);
});

describe('F2 - refusals that were allowed paths without a test (kills: each check removed)', () => {
  it("another organisation's person and store are refused by setPersonPermission", async () => {
    const f = await fixture('f2a');
    const g = await fixture('f2b');
    await expect(setP(f, f.admin, g.xId, { on: false, reason: WHY })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(setP(f, f.admin, f.xId, { on: false, reason: WHY, storeId: g.A })).rejects.toThrow(/not part of this organisation|not in this org/i);
    expect(await blocks(f.xId)).toHaveLength(0);
    expect(await blocks(g.xId)).toHaveLength(0);
  }, 120000);

  it("another organisation's store is refused by applyPermissionReset and setPositionDefault", async () => {
    const f = await fixture('f2c');
    const g = await fixture('f2d');
    const { block } = await twoExceptions(f);
    await expect(reset(f, f.admin, [block], 'Back to the job defaults', g.A)).rejects.toThrow(/not part of this organisation|not in this org/i);
    expect(await blocks(f.xId)).toHaveLength(1);
    await expect(asOrg(f.orgId, (tx) => setPositionDefault(tx, f.admin, { positionId: f.cashierId, storeId: g.A, capability: CAP3, on: true }))).rejects.toThrow();
  }, 120000);

  it('nobody changes their own permissions; an admin cannot change another admin; a manager with manage_users but no grant_capability is refused', async () => {
    const f = await fixture('f2e');
    const self = await setP(f, f.admin, f.adminId, { on: false, reason: WHY }).catch((x: unknown) => x);
    expect(self).toBeInstanceOf(AuthorizationError);
    expect(msg(self)).toMatch(/own permissions/i);
    const peer = await setP(f, f.admin, f.admin2Id, { on: false, reason: WHY }).catch((x: unknown) => x);
    expect(peer).toBeInstanceOf(AuthorizationError);
    expect(await blocks(f.admin2Id)).toHaveLength(0);
    const mgrId = await person(f.orgId, 'Mgr', 'manager', [f.A]);
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${mgrId}, 'manage_users', ${f.superId}, 'grant')`;
    const mgr = actor(f.orgId, mgrId);
    await expect(setP(f, mgr, f.yId, { on: false, reason: WHY })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => grantCapabilityAsActor(tx, mgr, { personId: f.yId, capability: CAP3 }))).rejects.toBeInstanceOf(AuthorizationError);
    expect(await blocks(f.yId)).toHaveLength(0);
  }, 120000);
});

describe('F3 - "[all stores]" blocks follow ONE rule: copied only to a store NEWLY added to the scope, from the store-scope grant itself (kills: copy removed; copy not conditional on new; fan_out path skipped)', () => {
  it('promote to admin: the new store gets the block, through the fan_out in assignRole', async () => {
    const f = await fixture('f3a');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    expect((await blocks(f.xId)).map((r) => r.store_id).sort()).toEqual([f.A, f.B].sort());
    await asOrg(f.orgId, (tx) => assignRole(tx, { personId: f.xId, orgId: f.orgId, role: 'admin', grantedBy: f.superId }));
    expect((await blocks(f.xId)).map((r) => r.store_id).sort()).toEqual([f.A, f.B, f.C].sort());
  }, 120000);

  it('a store the person already has in scope copies nothing: a block lifted there is not re-created (re-hire)', async () => {
    const f = await fixture('f3b');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    const atA = (await blocks(f.xId)).find((r) => r.store_id === f.A)!;
    await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: atA.id, reason: 'Back to the job defaults' }));
    await asOrg(f.orgId, (tx) => accessRepo.grantStoreScope(tx, { personId: f.xId, storeId: f.A, grantedBy: f.adminId, source: 'employment' }));
    await asOrg(f.orgId, (tx) => accessRepo.grantStoreScope(tx, { personId: f.xId, storeId: f.A, grantedBy: f.adminId, source: 'manual' }));
    expect((await blocks(f.xId)).map((r) => r.store_id)).toEqual([f.B]);
  }, 120000);

  it('a manual scope inherits; a one-store block is not inherited', async () => {
    const f = await fixture('f3c');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    await asOrg(f.orgId, (tx) => accessRepo.grantStoreScope(tx, { personId: f.xId, storeId: f.C, grantedBy: f.adminId, source: 'manual' }));
    expect((await blocks(f.xId)).map((r) => r.store_id)).toContain(f.C);
    const g = await fixture('f3d');
    await setP(g, g.admin, g.xId, { on: false, reason: WHY });
    await asOrg(g.orgId, (tx) => accessRepo.grantStoreScope(tx, { personId: g.xId, storeId: g.C, grantedBy: g.adminId, source: 'manual' }));
    expect((await blocks(g.xId)).map((r) => r.store_id)).toEqual([g.A]);
  }, 120000);

  it('the marker is stripped from the remaining blocks when the permission goes back on at one store, after a reset of one of them, and after all-stores ON', async () => {
    const f = await fixture('f3e');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    await setP(f, f.admin, f.xId, { where: 'here', on: true }); // back on at Lipa
    const left = await blocks(f.xId);
    expect(left.map((r) => r.store_id)).toEqual([f.B]);
    expect(left[0]!.reason.startsWith(ALL_STORES_PREFIX)).toBe(false);
    // so a store added later does NOT inherit it
    await asOrg(f.orgId, (tx) => accessRepo.grantStoreScope(tx, { personId: f.xId, storeId: f.C, grantedBy: f.adminId, source: 'manual' }));
    expect((await blocks(f.xId)).map((r) => r.store_id)).toEqual([f.B]);

    const h = await fixture('f3f');
    await setP(h, h.admin, h.xId, { where: 'all', on: false, reason: WHY });
    const bs = await blocks(h.xId);
    await reset(h, h.admin, [{ personId: h.xId, kind: 'block', id: bs.find((r) => r.store_id === h.A)!.id }]);
    const rest = await blocks(h.xId);
    expect(rest.map((r) => r.store_id)).toEqual([h.B]);
    expect(rest[0]!.reason.startsWith(ALL_STORES_PREFIX)).toBe(false);

    const k = await fixture('f3g');
    await setP(k, k.admin, k.xId, { where: 'all', on: false, reason: WHY });
    await setP(k, k.admin, k.xId, { where: 'all', on: true });
    expect(await blocks(k.xId)).toHaveLength(0);
  }, 180000);
});

describe('F8 - a person with no store is refused in words (kills: raw error / silent no-op)', () => {
  it('"All stores" and a reset for a person who works at no store say so', async () => {
    const f = await fixture('f8');
    const nobody = await person(f.orgId, 'Nowhere', 'staff', []);
    const e = await setP(f, f.admin, nobody, { where: 'all', on: false, reason: WHY }).catch((x: unknown) => x);
    expect(msg(e)).toBe('This person works at no store yet.');
    const [bl] = await sql<{ id: string }[]>`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${f.orgId}, ${nobody}, ${CAP}, ${f.A}, ${WHY}, ${f.superId}) returning id`;
    const e2 = await reset(f, f.admin, [{ personId: nobody, kind: 'block', id: bl!.id }]).catch((x: unknown) => x);
    expect(msg(e2)).toBe('This person works at no store yet.');
  }, 120000);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// SECOND FIX JOB. Ruling 1: the job table is a door to the same escalation - switching a job default ON gives the permission to every holder of the job.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe('G1 - job-table escalation (kills: assertMayGiveCapability removed from setPositionDefault; removed from the all-stores form)', () => {
  const defaults = (f: F, capability: Capability) =>
    sql<{ id: string }[]>`select id from position_capability_defaults where position_id = ${f.cashierId} and capability = ${capability} and revoked_at is null`;

  it('a manager hand-given grant_capability cannot turn ON, for a job, a permission they lack: refused, nothing written, no person_grants rows', async () => {
    const f = await fixture('g1a');
    const mgrId = await person(f.orgId, 'Mgr', 'manager', [f.A, f.B]);
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${mgrId}, 'grant_capability', ${f.superId}, 'grant')`;
    const mgr = actor(f.orgId, mgrId);
    expect(await asOrg(f.orgId, (tx) => heldCapabilities(tx, mgr, f.A)).then((h) => h.has(CAP3))).toBe(false);

    const e = await asOrg(f.orgId, (tx) => setPositionDefault(tx, mgr, { positionId: f.cashierId, storeId: f.A, capability: CAP3, on: true })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AuthorizationError);
    expect(msg(e)).toBe(CANNOT_GIVE);
    expect(await defaults(f, CAP3)).toHaveLength(0);
    expect(await grants(f.yId, CAP3)).toHaveLength(0);
    expect(await grants(f.xId, CAP3)).toHaveLength(0);

    const e2 = await asOrg(f.orgId, (tx) => setPositionDefaultAllStores(tx, mgr, { positionId: f.cashierId, capability: CAP3, on: true })).catch((x: unknown) => x);
    expect(e2).toBeInstanceOf(AuthorizationError);
    expect(msg(e2)).toBe(CANNOT_GIVE);
    expect(await defaults(f, CAP3)).toHaveLength(0);
    expect(await grants(f.yId, CAP3)).toHaveLength(0);

    // the admin (who holds it) still can; and switching OFF is never gated by this
    await asOrg(f.orgId, (tx) => setPositionDefault(tx, f.admin, { positionId: f.cashierId, storeId: f.A, capability: CAP3, on: true }));
    expect(await defaults(f, CAP3)).toHaveLength(1);
  }, 120000);
});

// Ruling 3: stripAllStoresMarker rewrites a block - the original date and setter stay, a write that did not happen is a throw (and a rollback), and the rewrite leaves an audit row.
describe('G3 - stripAllStoresMarker keeps the original blocked_at and setter, throws on a missed write, audits (kills: blockedAt/blockedBy not passed; wrote check removed; audit removed)', () => {
  it('the remaining marked block keeps its date and setter, and one capability.blocked audit row says it was unmarked', async () => {
    const f = await fixture('g3a');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    const before = await sql<{ store_id: string; blocked_at: Date; blocked_by: string }[]>`select store_id, blocked_at, blocked_by from person_capability_blocks where person_id = ${f.xId} and capability = ${CAP} and lifted_at is null and store_id = ${f.B}`;
    const auditBefore = (await auditRows(f.orgId, 'capability.blocked')).length;
    await setP(f, f.admin, f.xId, { where: 'here', on: true }); // back on at Lipa: Malvar's block is rewritten without the marker
    const after = await sql<{ store_id: string; blocked_at: Date; blocked_by: string; reason: string }[]>`select store_id, blocked_at, blocked_by, reason from person_capability_blocks where person_id = ${f.xId} and capability = ${CAP} and lifted_at is null and store_id = ${f.B}`;
    expect(after).toHaveLength(1);
    expect(after[0]!.reason.startsWith(ALL_STORES_PREFIX)).toBe(false);
    expect(after[0]!.blocked_at.getTime()).toBe(before[0]!.blocked_at.getTime());
    expect(after[0]!.blocked_by).toBe(before[0]!.blocked_by);
    const rows = (await auditRows(f.orgId, 'capability.blocked')).slice(auditBefore);
    expect(rows.some((r) => r.entity_id === f.xId && (r.after as { atStoreId?: string }).atStoreId === f.B && (r.after as { reason?: string }).reason === WHY)).toBe(true);
  }, 120000);

  it('a rewrite that writes nothing throws, and the lift is rolled back with it', async () => {
    const f = await fixture('g3b');
    const fn = `t695_skip_${Date.now()}`;
    await sql.unsafe(`create function ${fn}() returns trigger language plpgsql as $$ begin if new.reason like '%SKIPME%' and new.reason not like '[all stores]%' then return null; end if; return new; end $$`);
    await sql.unsafe(`create trigger ${fn} before insert on person_capability_blocks for each row execute function ${fn}()`);
    try {
      await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${f.orgId}, ${f.xId}, ${CAP}, ${f.B}, ${ALL_STORES_PREFIX + 'Handled the drawer SKIPME'}, ${f.superId})`;
      const e = await asOrg(f.orgId, (tx) => personCapabilityBlocksRepo.stripAllStoresMarker(tx, f.orgId, f.xId, CAP, f.adminId)).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(Error);
      expect((e as Error).message).toMatch(/could not be written again/);
      const live = await blocks(f.xId);
      expect(live).toHaveLength(1);
      expect(live[0]!.reason.startsWith(ALL_STORES_PREFIX)).toBe(true); // the lift rolled back
    } finally {
      await sql.unsafe(`drop trigger if exists ${fn} on person_capability_blocks`);
      await sql.unsafe(`drop function if exists ${fn}()`);
    }
  }, 120000);
});

// Ruling 4: only an ON that changed something strips the markers.
describe('G4 - a no-op ON here leaves the other stores\' marked blocks marked (kills: strip not conditional on changed > 0)', () => {
  it('Lipa already holds it; switching it on at Lipa again changes nothing, so Malvar stays an all-stores block', async () => {
    const f = await fixture('g4');
    await setP(f, f.admin, f.xId, { where: 'all', on: false, reason: WHY });
    const atA = (await blocks(f.xId)).find((r) => r.store_id === f.A)!;
    await asOrg(f.orgId, (tx) => unblockCapabilityAsActor(tx, f.admin, { blockId: atA.id, reason: 'Back to the job defaults' })); // lifted by hand: no strip
    const r = await setP(f, f.admin, f.xId, { where: 'here', on: true });
    expect(r.changed).toBe(0);
    const left = await blocks(f.xId);
    expect(left.map((b) => b.store_id)).toEqual([f.B]);
    expect(left[0]!.reason.startsWith(ALL_STORES_PREFIX)).toBe(true);
  }, 120000);
});
