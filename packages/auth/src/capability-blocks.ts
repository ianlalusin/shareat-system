/**
 * T-688 - the gated entry points for BLOCKING one permission for ONE person and giving it back. C:\shareat\688-spec.md.
 *
 * Ian, 5 Dec 2026: give a permission to every cashier, later decide one cashier must not have it, and untick it for that person alone while every other cashier is unaffected.
 * A block is one `person_capability_blocks` row; `authorize()` denies on it before the role/grant OR (authorize.ts header). These two functions are the only writers.
 *
 * ## The checks, in order (the sibling of `grantCapabilityAsActor`, DEF-223)
 * 1. `authorize(grant_capability)` - the same word that grants decides who may take away. Org-scoped; matrix-true for admin and super_admin only.
 * 2. **Self** - nobody blocks (or unblocks) themselves. Blocking yourself would let one admin lock the org out of user management by a mis-click; unblocking yourself would widen your own
 *    authority past what another admin decided. Bible section 7 rule 5 style: ask another admin.
 * 3. A real capability, not platform-scoped (platform capabilities belong to super_admin, who is never blockable).
 * 4. A reason of at least 8 characters, trimmed (the audit trail says WHY a permission was taken).
 * 5. The target is a real person in this org, not a terminal credential.
 * 6. **Who may block whom.** A `super_admin` is never blockable. Blocking (or unblocking) an `admin` needs the actor to hold super-admin authority (`holdsSuperAdminAuthority`), the same bar as appointing one.
 * 7. A store-scoped capability needs a store that belongs to this org; an org-scoped one takes none.
 *
 * Every write goes through the caller's transaction, with its `audit_log` row (`capability.blocked` / `capability.unblocked`, before/after) - no change without its row.
 */
import { accessRepo, auditLogRepo, goneSentence, personCapabilityBlocksRepo, personsRepo, posV2Repo, refuse, type Tx } from '@shareat/db';
import { CAPABILITIES, CAPABILITY_SCOPE, type Capability } from './capabilities';
import { authorize, AuthorizationError, type Actor } from './authorize';
import { holdsSuperAdminAuthority, roleRankOf } from './roles';

/**
 * T-688 audit M3 - a block or a lift changes what a POS tablet may show, so the store's polling counter moves and the tablet refreshes at its next poll (the same counter every other POS change bumps).
 * A store block touches that store; an org-wide block touches every store the person works at. A store with no POS switch row has no tablet and nothing to refresh.
 */
export async function bumpTabletsFor(tx: Tx, orgId: string, personId: string, storeId: string | null): Promise<void> {
  const stores = storeId ? [storeId] : await accessRepo.storeIdsForPerson(tx, personId);
  for (const id of stores) if (await posV2Repo.getPosStore(tx, orgId, id)) await posV2Repo.bumpStateVersion(tx, orgId, id);
}

/** The shortest reason that says anything. Mirrors the table's CHECK (`char_length(btrim(reason)) >= 8`). */
export const BLOCK_REASON_MIN_LENGTH = 8;

export interface BlockCapabilityInput {
  readonly personId: string;
  readonly capability: Capability;
  /** Required for a store-scoped capability (the store the block applies at); must be absent for an org-scoped one. */
  readonly storeId?: string | null;
  readonly reason: string;
}

export interface UnblockCapabilityInput {
  readonly blockId: string;
  readonly reason: string;
  /** T-695 - set by a batch "Reset to job defaults"; written into the audit row's `after` so every row of one batch can be found together. */
  readonly batchId?: string;
}

function selfRefusal(what: string): AuthorizationError {
  return new AuthorizationError(
    `${what}: an actor may not change a block on themselves - ask another admin`,
    'grant_capability',
    'You cannot block or unblock a permission on your own account. Ask another admin, so nobody can lock themselves out or widen their own authority.',
  );
}

/** Rule 6, shared by block and unblock: a super_admin is never blockable; an admin needs a super-admin actor. */
export async function assertMayChangeBlocksOn(tx: Tx, actor: Actor, personId: string, what: string): Promise<void> {
  const target = await accessRepo.activeRoleForPerson(tx, personId, actor.orgId);
  if (target?.role === 'super_admin') {
    throw refuse(`${what}: a super_admin is never blockable`, 'A Super admin can never be blocked from a permission.');
  }
  if (target?.role === 'admin') {
    const actorRole = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
    if (!(await holdsSuperAdminAuthority(tx, actor, actorRole))) {
      throw new AuthorizationError(
        `${what}: changing a block on an admin needs the super_admin role`,
        'grant_capability',
        'Only a Super admin can block or unblock a permission for an Admin.',
      );
    }
  }
}

/** Takes one permission away from one person (at one store, or org-wide for an org-scoped permission). Returns `wrote: false` when it was already blocked there. */
export async function blockCapabilityAsActor(tx: Tx, actor: Actor, input: BlockCapabilityInput): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'grant_capability', {});
  if (actor.personId === input.personId) throw selfRefusal('blockCapabilityAsActor');

  if (!CAPABILITIES.includes(input.capability)) {
    throw refuse(`blockCapabilityAsActor: '${input.capability}' is not a known capability.`, "That isn't a permission this system knows.");
  }
  const scope = CAPABILITY_SCOPE[input.capability];
  if (scope === 'platform') {
    throw refuse(`blockCapabilityAsActor: '${input.capability}' is platform-scoped and cannot be blocked.`, 'That permission works across organizations and cannot be turned off for one person here.');
  }
  const reason = input.reason.trim();
  if (reason.length < BLOCK_REASON_MIN_LENGTH) {
    throw refuse('blockCapabilityAsActor: the reason is too short.', `Say why in at least ${BLOCK_REASON_MIN_LENGTH} characters, so the next admin can see the reason.`);
  }

  const target = await personsRepo.getPersonById(tx, actor.orgId, input.personId);
  if (!target) {
    throw new AuthorizationError(`blockCapabilityAsActor: person ${input.personId} does not exist in org ${actor.orgId}`, 'grant_capability', goneSentence('person'));
  }
  if (target.kind === 'terminal') {
    throw refuse('blockCapabilityAsActor: a terminal credential is not a person.', 'A terminal credential is not a person and holds no permissions to turn off.');
  }
  await assertMayChangeBlocksOn(tx, actor, input.personId, 'blockCapabilityAsActor');

  let storeId: string | null = null;
  if (scope === 'store') {
    if (!input.storeId) throw refuse('blockCapabilityAsActor: a store-scoped capability needs a store.', 'Pick the store this permission is turned off at.');
    if (!(await accessRepo.storeBelongsToOrg(tx, input.storeId, actor.orgId))) {
      throw refuse('blockCapabilityAsActor: that store is not in this organisation.', 'That store is not part of this organisation.');
    }
    storeId = input.storeId;
  } else if (input.storeId) {
    throw refuse('blockCapabilityAsActor: an org-scoped capability takes no store.', 'That permission works across the whole organisation, so it cannot be turned off for one store.');
  }

  const result = await personCapabilityBlocksRepo.insertBlock(tx, {
    orgId: actor.orgId,
    personId: input.personId,
    capability: input.capability,
    scope: scope === 'store' ? 'store' : 'org',
    storeId,
    reason,
    blockedBy: actor.personId,
  });
  if (!result.wrote) return { wrote: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'capability.blocked',
    storeId: null,
    entityId: input.personId,
    before: { blocked: false, capability: input.capability, atStoreId: storeId },
    after: { blocked: true, capability: input.capability, atStoreId: storeId, reason },
    source: 'web',
  });
  await bumpTabletsFor(tx, actor.orgId, input.personId, storeId);
  return { wrote: true };
}

/** Gives the permission back: lifts one active block, with a reason. Returns `wrote: false` when it was already lifted. */
export async function unblockCapabilityAsActor(tx: Tx, actor: Actor, input: UnblockCapabilityInput): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'grant_capability', {});
  const block = await personCapabilityBlocksRepo.blockById(tx, input.blockId);
  if (!block) {
    throw new AuthorizationError(`unblockCapabilityAsActor: block ${input.blockId} does not exist in org ${actor.orgId}`, 'grant_capability', goneSentence('block'));
  }
  if (actor.personId === block.personId) throw selfRefusal('unblockCapabilityAsActor');
  const reason = input.reason.trim();
  // T-688 audit L7: the same bar as setting one (8 characters), so the trail says why.
  if (reason.length < BLOCK_REASON_MIN_LENGTH) {
    throw refuse('unblockCapabilityAsActor: the reason is too short.', `Say why you are turning it back on, in at least ${BLOCK_REASON_MIN_LENGTH} characters.`);
  }
  await assertMayChangeBlocksOn(tx, actor, block.personId, 'unblockCapabilityAsActor');
  if (block.liftedAt !== null) return { wrote: false };
  // T-688 audit L7: a block can be lifted only by someone of at least the rank of whoever set it (an admin's block on a manager is not undone by a lower role that holds the grant word).
  const actorRole = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
  const setterRole = (await accessRepo.activeRoleForPerson(tx, block.blockedBy, actor.orgId))?.role;
  if ((await roleRankOf(tx, actor, actorRole)) < (await roleRankOf(tx, { personId: block.blockedBy, orgId: actor.orgId }, setterRole))) {
    throw new AuthorizationError(
      'unblockCapabilityAsActor: the block was set by a more senior role',
      'grant_capability',
      'This block was set by someone more senior than you. Ask them, or a Super admin, to turn it back on.',
    );
  }

  const lifted = await personCapabilityBlocksRepo.liftBlock(tx, block.id, actor.personId, reason);
  if (!lifted) return { wrote: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'capability.unblocked',
    storeId: null,
    entityId: block.personId,
    before: { blocked: true, capability: block.capability, atStoreId: block.storeId },
    after: { blocked: false, capability: block.capability, atStoreId: block.storeId, reason, ...(input.batchId ? { batchId: input.batchId } : {}) },
    source: 'web',
  });
  await bumpTabletsFor(tx, actor.orgId, block.personId, block.storeId);
  return { wrote: true };
}
