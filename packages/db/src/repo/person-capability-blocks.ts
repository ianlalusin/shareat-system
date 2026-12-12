/**
 * The only place SQL is written for `person_capability_blocks` (T-688, migration 0313). One ACTIVE row = this person may not use this capability (at this store for a store-scoped
 * capability; store_id NULL for an org-scoped one). Append-and-lift: a lift sets lifted_*, the row stays. The rules (who may block whom, self-block, reasons) live in `@shareat/auth`'s
 * `blockCapabilityAsActor` / `unblockCapabilityAsActor`; this file only reads and writes rows.
 */
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { refuse } from '../refusal';
import * as auditLogRepo from './audit-log';
import { personCapabilityBlocks } from '../../schema/person-capability-blocks';
import { personGrants } from '../../schema/access';
import { positionCapabilityDefaults } from '../../schema/position-capability-defaults';
import { persons } from '../../schema/persons';

export interface ActiveBlockRow {
  id: string;
  personId: string;
  capability: string;
  storeId: string | null;
  reason: string;
  blockedBy: string;
  blockedByName: string;
  blockedAt: Date;
}

/**
 * One person's active blocks as (capability, store) pairs, memoised PER TRANSACTION: `authorize()` is called many times in one request and one transaction, and a block changes rarely, so the
 * first call reads every active block of that person (a handful of rows, one indexed query) and the rest answer from memory. The memo lives on the transaction object (a WeakMap, so it dies with it)
 * and is dropped by `insertBlock` / `liftBlock`, the only writers, so a block written or lifted in this transaction is seen by the next check in it. A rejected read is not kept.
 */
const blocksMemo = new WeakMap<object, { generation: number; byPerson: Map<string, Promise<ReadonlyArray<{ capability: string; storeId: string | null }>>> }>();

/**
 * T-688 audit L6: the memo is per transaction OBJECT, but `authorize()` also runs inside savepoint children (`tx.transaction()`), which are different objects: a block written or lifted in a child (or
 * the root) used to leave the OTHER object's memo stale. Every write now bumps this counter, and a memo made under an older number is thrown away on its next read, whichever transaction holds it
 * (over-invalidating is safe: it costs one re-read). A child that later rolls back also just causes one re-read.
 */
let writeGeneration = 0;

function activePairsFor(tx: Tx, personId: string) {
  let entry = blocksMemo.get(tx);
  if (!entry || entry.generation !== writeGeneration) blocksMemo.set(tx, (entry = { generation: writeGeneration, byPerson: new Map() }));
  const perPerson = entry.byPerson;
  let pending = perPerson.get(personId);
  if (!pending) {
    pending = tx
      .select({ capability: personCapabilityBlocks.capability, storeId: personCapabilityBlocks.storeId })
      .from(personCapabilityBlocks)
      .where(and(eq(personCapabilityBlocks.personId, personId), isNull(personCapabilityBlocks.liftedAt)));
    const kept = Promise.resolve(pending);
    kept.catch(() => perPerson!.delete(personId));
    perPerson.set(personId, kept);
    pending = kept;
  }
  return pending;
}

/** Is there an ACTIVE block for (person, capability) at `storeId` (a store-scoped capability) or org-wide (`storeId` null, an org-scoped one)? Memoised per transaction (see above). */
export async function hasActiveBlock(tx: Tx, personId: string, capability: string, storeId: string | null): Promise<boolean> {
  const pairs = await activePairsFor(tx, personId);
  return pairs.some((b) => b.capability === capability && b.storeId === storeId);
}

/** T-688 audit M4: is there an active block for this capability at ANY store (or org-wide)? For the founder's super-admin-authority equivalence, which has no single store. Memoised per transaction. */
export async function hasAnyActiveBlock(tx: Tx, personId: string, capability: string): Promise<boolean> {
  return (await activePairsFor(tx, personId)).some((b) => b.capability === capability);
}

/** Every active block for the person (all stores), oldest first, with who set it. For the person's access screen and for `heldCapabilities`. */
export async function activeBlocksForPerson(tx: Tx, personId: string): Promise<ActiveBlockRow[]> {
  return tx
    .select({
      id: personCapabilityBlocks.id,
      personId: personCapabilityBlocks.personId,
      capability: personCapabilityBlocks.capability,
      storeId: personCapabilityBlocks.storeId,
      reason: personCapabilityBlocks.reason,
      blockedBy: personCapabilityBlocks.blockedBy,
      blockedByName: persons.displayName,
      blockedAt: personCapabilityBlocks.blockedAt,
    })
    .from(personCapabilityBlocks)
    .innerJoin(persons, eq(persons.id, personCapabilityBlocks.blockedBy))
    .where(and(eq(personCapabilityBlocks.personId, personId), isNull(personCapabilityBlocks.liftedAt)))
    .orderBy(asc(personCapabilityBlocks.blockedAt), asc(personCapabilityBlocks.id));
}

/** One block by id (active or lifted), for the unblock gate. RLS is the org boundary. */
export async function blockById(
  tx: Tx,
  blockId: string,
): Promise<{ id: string; personId: string; capability: string; storeId: string | null; blockedBy: string; liftedAt: Date | null } | undefined> {
  const [row] = await tx
    .select({
      id: personCapabilityBlocks.id,
      personId: personCapabilityBlocks.personId,
      capability: personCapabilityBlocks.capability,
      storeId: personCapabilityBlocks.storeId,
      blockedBy: personCapabilityBlocks.blockedBy,
      liftedAt: personCapabilityBlocks.liftedAt,
    })
    .from(personCapabilityBlocks)
    .where(eq(personCapabilityBlocks.id, blockId))
    .limit(1);
  return row;
}

/**
 * T-688 audit L5: a block's `store_id` must follow the capability's scope - a STORE-scoped capability is blocked AT a store (store_id set), an ORG-scoped one org-wide (store_id NULL). `authorize()` looks the
 * pair up by exactly that shape, so a mismatched row would silently never match (a "block" that blocks nothing) or, worse, look like a block in the UI. The scope lives in `@shareat/auth` (this package cannot
 * import it), so EVERY writer states it and this repo refuses the mismatch before the insert; `insertBlock` is the only writer of the table (a guard test scans for a second one, ETL included).
 */
/** Insert an active block. Returns `wrote: false` when one is already active for the same (person, capability, store) - the partial unique index decides, never a read-then-write race. */
export async function insertBlock(
  tx: Tx,
  input: { orgId: string; personId: string; capability: string; scope: 'store' | 'org'; storeId: string | null; reason: string; blockedBy: string; blockedAt?: Date },
): Promise<{ wrote: boolean; id: string | null }> {
  if ((input.scope === 'store') !== (input.storeId !== null)) {
    throw refuse(`insertBlock: '${input.capability}' is ${input.scope}-scoped, so its block ${input.scope === 'store' ? 'needs a store' : 'takes no store'}`, 'That permission cannot be turned off that way: a store permission is turned off at a store, an organisation-wide one for the whole organisation.');
  }
  const rows = await tx
    .insert(personCapabilityBlocks)
    .values({
      orgId: input.orgId,
      personId: input.personId,
      capability: input.capability,
      storeId: input.storeId,
      reason: input.reason,
      blockedBy: input.blockedBy,
      ...(input.blockedAt ? { blockedAt: input.blockedAt } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: personCapabilityBlocks.id });
  writeGeneration += 1;
  blocksMemo.delete(tx);
  return { wrote: rows.length > 0, id: rows[0]?.id ?? null };
}

/** Lift one active block. Returns false when it was already lifted (or is not visible to this org). */
export async function liftBlock(tx: Tx, blockId: string, liftedBy: string, liftReason: string): Promise<boolean> {
  const rows = await tx
    .update(personCapabilityBlocks)
    .set({ liftedAt: sql`now()`, liftedBy, liftReason })
    .where(and(eq(personCapabilityBlocks.id, blockId), isNull(personCapabilityBlocks.liftedAt)))
    .returning({ id: personCapabilityBlocks.id });
  writeGeneration += 1;
  blocksMemo.delete(tx);
  return rows.length > 0;
}

/**
 * R5 - at one store, the people who would hold a capability through a position default but are blocked from it: for each ACTIVE default (position, capability) the people whose 'position'
 * grant came from it and who have an active block for that capability at the grant's store (or an org-wide block, for an org-scoped capability). Keyed `positionId|capability`.
 */
export async function blockedPeopleForStore(
  tx: Tx,
  storeId: string,
): Promise<Map<string, Array<{ personId: string; displayName: string }>>> {
  const rows = await tx
    .selectDistinct({
      positionId: positionCapabilityDefaults.positionId,
      capability: positionCapabilityDefaults.capability,
      personId: personGrants.personId,
      displayName: persons.displayName,
    })
    .from(positionCapabilityDefaults)
    .innerJoin(
      personGrants,
      and(eq(personGrants.sourceRef, positionCapabilityDefaults.id), eq(personGrants.grantSource, 'position'), isNull(personGrants.revokedAt)),
    )
    .innerJoin(
      personCapabilityBlocks,
      and(
        eq(personCapabilityBlocks.personId, personGrants.personId),
        eq(personCapabilityBlocks.capability, personGrants.grantName),
        isNull(personCapabilityBlocks.liftedAt),
        or(isNull(personCapabilityBlocks.storeId), eq(personCapabilityBlocks.storeId, personGrants.storeId)),
      ),
    )
    .innerJoin(persons, eq(persons.id, personGrants.personId))
    .where(and(eq(positionCapabilityDefaults.storeId, storeId), isNull(positionCapabilityDefaults.revokedAt)))
    .orderBy(asc(persons.displayName));
  const out = new Map<string, Array<{ personId: string; displayName: string }>>();
  for (const r of rows) {
    const key = `${r.positionId}|${r.capability}`;
    const list = out.get(key) ?? [];
    list.push({ personId: r.personId, displayName: r.displayName });
    out.set(key, list);
  }
  return out;
}

/** T-695. Locks (`FOR UPDATE`) and returns the named blocks (active or lifted), so a batch re-reads exactly what it is about to change. A missing id is absent from the result. */
export async function lockBlocksByIds(
  tx: Tx,
  ids: readonly string[],
): Promise<Array<{ id: string; personId: string; capability: string; storeId: string | null; liftedAt: Date | null }>> {
  if (ids.length === 0) return [];
  return tx
    .select({
      id: personCapabilityBlocks.id,
      personId: personCapabilityBlocks.personId,
      capability: personCapabilityBlocks.capability,
      storeId: personCapabilityBlocks.storeId,
      liftedAt: personCapabilityBlocks.liftedAt,
    })
    .from(personCapabilityBlocks)
    .where(inArray(personCapabilityBlocks.id, [...ids]))
    .for('update');
}

/** The reason prefix that marks a block written by an "All stores" switch, so a store newly added to the person's scope inherits it. */
export const ALL_STORES_PREFIX = '[all stores] ';

/**
 * Ruling 3+4: a block stops being an "all stores" block the moment the switch is off, or the permission is back on at any one store. The reason column is immutable by design (the app role may
 * only lift), so each remaining marked block is LIFTED ("no longer an all-stores block") and written again with the same setter and the reason minus the marker. Returns how many were rewritten.
 */
export async function stripAllStoresMarker(tx: Tx, orgId: string, personId: string, capability: string, liftedBy: string): Promise<number> {
  const live = (await activeBlocksForPerson(tx, personId)).filter((b) => b.capability === capability && b.reason.startsWith(ALL_STORES_PREFIX));
  for (const b of live) {
    await liftBlock(tx, b.id, liftedBy, 'No longer an all-stores setting');
    // Fix ruling 3: the re-written row keeps the ORIGINAL date and setter; nothing written means the whole change is undone (this runs in the caller's transaction, so the throw rolls the lift back).
    const r = await insertBlock(tx, {
      orgId,
      personId,
      capability,
      scope: b.storeId === null ? 'org' : 'store',
      storeId: b.storeId,
      reason: b.reason.slice(ALL_STORES_PREFIX.length),
      blockedBy: b.blockedBy,
      blockedAt: b.blockedAt,
    });
    if (!r.wrote) throw refuse(`stripAllStoresMarker: the block for ${capability} at ${b.storeId ?? 'the organisation'} could not be written again`, 'That change could not be saved. Nothing was changed - please try again.');
    await auditLogRepo.append(tx, orgId, {
      actorPersonId: liftedBy,
      action: 'capability.blocked',
      storeId: null,
      entityId: personId,
      before: { blocked: true, capability, atStoreId: b.storeId, reason: b.reason },
      after: { blocked: true, capability, atStoreId: b.storeId, reason: b.reason.slice(ALL_STORES_PREFIX.length), blockedAt: b.blockedAt.toISOString(), blockedBy: b.blockedBy },
      source: 'web',
    });
  }
  return live.length;
}
