/**
 * T-695 - the writers behind the two permission screens (the person table and the job table's "Apply to everyone"): one switch, a hand grant taken off, a batch "Reset to job defaults",
 * and a store added later inheriting the "All stores" turn-offs.
 *
 * NO new authorization logic. Every write goes through the functions that already own their rules - `grantCapabilityAsActor`, `blockCapabilityAsActor`, `unblockCapabilityAsActor` and
 * `assertMayChangeBlocksOn` (self refused, a super_admin never changed, an admin only by a super-admin authority) - and the one new writer, `revokeHandGrant`, applies the same four
 * checks. Nothing here touches position defaults, employments or roles. The caller's transaction is the unit: a refusal anywhere throws and nothing is kept.
 */
import {
  assertMayChangeBlocksOn,
  authorize,
  AuthorizationError,
  blockCapabilityAsActor,
  bumpTabletsFor,
  CAPABILITIES,
  CAPABILITY_SCOPE,
  grantCapabilityAsActor,
  unblockCapabilityAsActor,
  BLOCK_REASON_MIN_LENGTH,
  type Actor,
  type Capability,
} from '@shareat/auth';
import { accessRepo, auditLogRepo, goneSentence, personCapabilityBlocksRepo, personsRepo, posV2Repo, refuse, type Tx } from '@shareat/db';
import { ALL_STORES_PREFIX, jobGives, loadPersonPermissionState, personHolds } from './permission-rows';

export const STALE_BATCH = 'Someone changed these permissions while the window was open — reopen and try again.';
const REASON_SHORT = `Give a reason of at least ${BLOCK_REASON_MIN_LENGTH} characters.`;
/** The reason written when a change only puts a permission back to what the job gives: no reason is asked for, this is what the trail says. */
const BACK_TO_JOB = "Back to the job's setting";

function cleanReason(raw: string | undefined): string {
  return (raw ?? '').trim();
}
function needReason(raw: string | undefined): string {
  const r = cleanReason(raw);
  if (r.length < BLOCK_REASON_MIN_LENGTH) throw refuse('permission change: the reason is too short.', REASON_SHORT);
  return r;
}

function selfRefusal(sentence: string): AuthorizationError {
  return new AuthorizationError('permission change: an actor may not change their own permissions', 'grant_capability', sentence);
}

async function assertMayChange(tx: Tx, actor: Actor, personId: string, selfSentence: string, what: string): Promise<void> {
  if (actor.personId === personId) throw selfRefusal(selfSentence);
  const target = await personsRepo.getPersonById(tx, actor.orgId, personId);
  if (!target) throw new AuthorizationError(`${what}: person ${personId} does not exist in org ${actor.orgId}`, 'grant_capability', goneSentence('person'));
  if (target.kind === 'terminal') throw refuse(`${what}: a terminal credential is not a person.`, 'A terminal credential is not a person and holds no permissions.');
  await assertMayChangeBlocksOn(tx, actor, personId, what);
}

/** Takes one hand-given grant off a person, with a reason and its audit row (`capability.grant_revoked`). The reverse of `grantCapabilityAsActor`. */
async function revokeHandGrant(tx: Tx, actor: Actor, input: { grantId: string; reason: string; batchId?: string }): Promise<void> {
  await authorize(tx, actor, 'grant_capability', {});
  const reason = needReason(input.reason);
  const [grant] = await accessRepo.lockGrantsByIds(tx, [input.grantId]);
  if (!grant || grant.revokedAt !== null || grant.grantSource !== 'grant') {
    throw refuse(`revokeHandGrant: grant ${input.grantId} is gone, or is not a hand-given grant.`, STALE_BATCH);
  }
  await assertMayChange(tx, actor, grant.personId, 'You cannot change your own permissions. Ask another admin.', 'revokeHandGrant');
  await accessRepo.revokeGrantById(tx, grant.id, reason);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'capability.grant_revoked',
    storeId: null,
    entityId: grant.personId,
    before: { granted: true, capability: grant.grantName, atStoreId: grant.storeId },
    after: { granted: false, capability: grant.grantName, atStoreId: grant.storeId, reason, ...(input.batchId ? { batchId: input.batchId } : {}) },
    source: 'web',
  });
  await bumpTabletsFor(tx, actor.orgId, grant.personId, grant.storeId);
}

export interface SetPersonPermissionInput {
  readonly personId: string;
  /** The store the table is looking at. Required for a store-level permission switched "here". */
  readonly storeId: string | null;
  readonly capability: Capability;
  readonly where: 'here' | 'all';
  readonly on: boolean;
  readonly reason?: string;
}

/**
 * One switch on the person table. Off something the job gives -> a block; on something the job does not give -> a hand grant; back to the job's value -> the exception goes (no
 * reason asked). "All stores" on a store-level permission writes one block per assigned store (marked with the `[all stores] ` reason prefix so a store added later inherits it) or ONE
 * person-level grant, which already reaches every store the person is assigned to, now and later.
 */
export async function setPersonPermission(tx: Tx, actor: Actor, input: SetPersonPermissionInput): Promise<{ changed: number }> {
  await authorize(tx, actor, 'grant_capability', {});
  if (!CAPABILITIES.includes(input.capability)) throw refuse(`setPersonPermission: '${input.capability}' is not a known capability.`, "That isn't a permission this system knows.");
  const scope = CAPABILITY_SCOPE[input.capability];
  if (scope === 'platform') throw refuse('setPersonPermission: platform-scoped.', 'That permission works across organizations and cannot be changed for one person here.');
  await assertMayChange(tx, actor, input.personId, 'You cannot change your own permissions. Ask another admin.', 'setPersonPermission');
  if (scope === 'store' && input.where === 'here') {
    if (!input.storeId) throw refuse('setPersonPermission: a store-level permission needs a store.', 'Pick a store first.');
    if (!(await accessRepo.storeBelongsToOrg(tx, input.storeId, actor.orgId))) throw refuse('setPersonPermission: store not in this org.', 'That store is not part of this organisation.');
  }
  const cap = input.capability;
  const state = await loadPersonPermissionState(tx, actor.orgId, input.personId);
  const targets: Array<string | null> = scope === 'store' ? (input.where === 'here' ? [input.storeId] : state.stores.map((s) => s.id)) : [null];
  const marked = scope === 'store' && input.where === 'all';
  const blockAt = (s: string | null) => state.blocks.filter((b) => b.capability === cap && b.storeId === s);
  const handGrants = state.grants.filter((g) => g.grantSource === 'grant' && g.grantName === cap);

  const lifts: string[] = [];
  const revokes: string[] = [];
  const blocksTo: Array<string | null> = [];
  let grantAt: { storeId: string | null } | null = null;
  const gone = new Set<string>();

  if (input.on) {
    for (const s of targets) for (const b of blockAt(s)) { lifts.push(b.id); gone.add(b.id); }
    const unmet = targets.filter((s) => !personHolds(state, cap, s, gone));
    if (unmet.length > 0) grantAt = { storeId: scope === 'store' && input.where === 'here' ? input.storeId : null };
  } else {
    // Off: take away a store-level hand grant at each target (a person-level one only when switching every store), then block wherever the person would still hold it.
    for (const g of handGrants) {
      if (g.storeId === null ? input.where === 'all' || scope !== 'store' : targets.includes(g.storeId)) { revokes.push(g.id); gone.add(g.id); }
    }
    // "All stores" off is a standing decision (a store added later inherits it), so it blocks every assigned store once the job gives the permission anywhere.
    const jobGivesAnywhere = targets.some((s) => jobGives(state, cap, s));
    for (const s of targets) {
      if (blockAt(s).length > 0) continue;
      if (marked ? jobGivesAnywhere : personHolds(state, cap, s, gone)) blocksTo.push(s);
    }
  }
  const writesException = grantAt !== null || blocksTo.length > 0;
  const reason = writesException ? needReason(input.reason) : cleanReason(input.reason).length >= BLOCK_REASON_MIN_LENGTH ? cleanReason(input.reason) : BACK_TO_JOB;
  const stamped = (marked ? ALL_STORES_PREFIX : '') + reason;

  for (const id of lifts) await unblockCapabilityAsActor(tx, actor, { blockId: id, reason });
  for (const id of revokes) await revokeHandGrant(tx, actor, { grantId: id, reason });
  for (const s of blocksTo) await blockCapabilityAsActor(tx, actor, { personId: input.personId, capability: cap, storeId: s, reason: stamped });
  if (grantAt) {
    await grantCapabilityAsActor(tx, actor, {
      personId: input.personId,
      capability: cap,
      reason: stamped,
      ...(grantAt.storeId ? { atStoreId: grantAt.storeId } : {}),
    });
    await bumpTabletsFor(tx, actor.orgId, input.personId, grantAt.storeId);
  }
  return { changed: lifts.length + revokes.length + blocksTo.length + (grantAt ? 1 : 0) };
}

export interface ResetItem {
  readonly personId: string;
  readonly kind: 'grant' | 'block';
  readonly id: string;
}

/**
 * The batch behind both "Reset to job defaults" modals. All or nothing: every named exception is locked and re-read first; if any is gone, belongs to someone else, or is not an exception
 * this store may reset, the WHOLE batch is refused and nothing is saved. Then each hand grant is revoked and each block lifted with the one reason. One `permissions.reset_applied` row
 * and one per-item row, all carrying the same `after.batchId`; the POS refresh counter moves once per affected store.
 */
export async function applyPermissionReset(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; items: readonly ResetItem[]; reason: string },
): Promise<{ batchId: string; applied: number }> {
  if (!(await accessRepo.storeBelongsToOrg(tx, input.storeId, actor.orgId))) throw refuse('applyPermissionReset: store not in this org.', 'That store is not part of this organisation.');
  await authorize(tx, actor, 'grant_capability', { storeId: input.storeId });
  const reason = needReason(input.reason);
  const seen = new Set<string>();
  const items = input.items.filter((ent) => (seen.has(ent.id) ? false : (seen.add(ent.id), true)));
  if (items.length === 0) throw refuse('applyPermissionReset: nothing selected.', 'Tick at least one permission to reset.');
  for (const ent of items) if (ent.personId === actor.personId) throw selfRefusal('You cannot reset your own permissions.');

  // Lock and re-read every item. Anything that is not exactly what the window showed refuses the whole batch.
  const grants = await accessRepo.lockGrantsByIds(tx, items.filter((ent) => ent.kind === 'grant').map((ent) => ent.id));
  const blocks = await personCapabilityBlocksRepo.lockBlocksByIds(tx, items.filter((ent) => ent.kind === 'block').map((ent) => ent.id));
  const changes: Array<{ personId: string; kind: 'grant' | 'block'; capability: string; atStoreId: string | null }> = [];
  for (const ent of items) {
    const row = ent.kind === 'grant' ? grants.find((g) => g.id === ent.id) : blocks.find((b) => b.id === ent.id);
    const live = row && row.personId === ent.personId && (ent.kind === 'grant' ? (row as (typeof grants)[number]).revokedAt === null && (row as (typeof grants)[number]).grantSource === 'grant' : (row as (typeof blocks)[number]).liftedAt === null);
    const rowStore = row?.storeId ?? null;
    if (!row || !live || (rowStore !== null && rowStore !== input.storeId)) throw refuse(`applyPermissionReset: item ${ent.id} is gone or changed.`, STALE_BATCH);
    changes.push({ personId: ent.personId, kind: ent.kind, capability: ent.kind === 'grant' ? (row as (typeof grants)[number]).grantName : (row as (typeof blocks)[number]).capability, atStoreId: rowStore });
  }
  const personIds = [...new Set(items.map((ent) => ent.personId))];
  for (const p of personIds) await assertMayChange(tx, actor, p, 'You cannot reset your own permissions.', 'applyPermissionReset');

  const batchId = globalThis.crypto.randomUUID();
  await tx.transaction(async (sub) => {
    for (const ent of items) {
      if (ent.kind === 'grant') await revokeHandGrant(sub, actor, { grantId: ent.id, reason, batchId });
      else await unblockCapabilityAsActor(sub, actor, { blockId: ent.id, reason, batchId });
    }
    await auditLogRepo.append(sub, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'permissions.reset_applied',
      storeId: null,
      entityId: personIds[0]!,
      before: null,
      after: { batchId, reason, personIds, changes },
      source: 'web',
    });
    // One refresh per affected store: a store-level change touches its store; a person-wide one touches every store that person works at.
    const touched = new Set<string>();
    for (const c of changes) {
      if (c.atStoreId) touched.add(c.atStoreId);
      else for (const s of await accessRepo.storeIdsForPerson(sub, c.personId)) touched.add(s);
    }
    for (const s of touched) await bumpStore(sub, actor.orgId, s);
  });
  return { batchId, applied: items.length };
}

async function bumpStore(tx: Tx, orgId: string, storeId: string): Promise<void> {
  if (await posV2Repo.getPosStore(tx, orgId, storeId)) await posV2Repo.bumpStateVersion(tx, orgId, storeId);
}

/**
 * A store was added to a person's scope: copy their live "All stores" turn-offs to it (blocks whose reason starts `[all stores] `). Grants need nothing - an "All stores" grant is one
 * person-level row that already reaches every store they are assigned to. This applies a decision an admin already took, the same relationship a hire has to a position default, so it
 * calls no `authorize()` itself; the block is written by the repo with the original setter named, and the audit row says it was inherited.
 */
export async function inheritAllStoreExceptions(tx: Tx, actor: Actor, personId: string, newStoreId: string): Promise<{ copied: number }> {
  const live = await personCapabilityBlocksRepo.activeBlocksForPerson(tx, personId);
  const have = new Set(live.filter((b) => b.storeId === newStoreId).map((b) => b.capability));
  const done = new Set<string>();
  let copied = 0;
  for (const b of live) {
    if (b.storeId === null || b.storeId === newStoreId || !b.reason.startsWith(ALL_STORES_PREFIX)) continue;
    if (have.has(b.capability) || done.has(b.capability)) continue;
    done.add(b.capability);
    if (CAPABILITY_SCOPE[b.capability as Capability] !== 'store') continue;
    const r = await personCapabilityBlocksRepo.insertBlock(tx, { orgId: actor.orgId, personId, capability: b.capability, scope: 'store', storeId: newStoreId, reason: b.reason, blockedBy: b.blockedBy });
    if (!r.wrote) continue;
    copied++;
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'capability.blocked',
      storeId: null,
      entityId: personId,
      before: { blocked: false, capability: b.capability, atStoreId: newStoreId },
      after: { blocked: true, capability: b.capability, atStoreId: newStoreId, reason: b.reason, inheritedFrom: b.storeId },
      source: 'web',
    });
  }
  return { copied };
}
