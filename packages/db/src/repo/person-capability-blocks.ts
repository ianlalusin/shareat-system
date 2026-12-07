/**
 * The only place SQL is written for `person_capability_blocks` (T-688, migration 0313). One ACTIVE row = this person may not use this capability (at this store for a store-scoped
 * capability; store_id NULL for an org-scoped one). Append-and-lift: a lift sets lifted_*, the row stays. The rules (who may block whom, self-block, reasons) live in `@shareat/auth`'s
 * `blockCapabilityAsActor` / `unblockCapabilityAsActor`; this file only reads and writes rows.
 */
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../client';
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
const blocksMemo = new WeakMap<object, Map<string, Promise<ReadonlyArray<{ capability: string; storeId: string | null }>>>>();

function activePairsFor(tx: Tx, personId: string) {
  let perPerson = blocksMemo.get(tx);
  if (!perPerson) blocksMemo.set(tx, (perPerson = new Map()));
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
): Promise<{ id: string; personId: string; capability: string; storeId: string | null; liftedAt: Date | null } | undefined> {
  const [row] = await tx
    .select({
      id: personCapabilityBlocks.id,
      personId: personCapabilityBlocks.personId,
      capability: personCapabilityBlocks.capability,
      storeId: personCapabilityBlocks.storeId,
      liftedAt: personCapabilityBlocks.liftedAt,
    })
    .from(personCapabilityBlocks)
    .where(eq(personCapabilityBlocks.id, blockId))
    .limit(1);
  return row;
}

/** Insert an active block. Returns `wrote: false` when one is already active for the same (person, capability, store) - the partial unique index decides, never a read-then-write race. */
export async function insertBlock(
  tx: Tx,
  input: { orgId: string; personId: string; capability: string; storeId: string | null; reason: string; blockedBy: string },
): Promise<{ wrote: boolean; id: string | null }> {
  const rows = await tx
    .insert(personCapabilityBlocks)
    .values({
      orgId: input.orgId,
      personId: input.personId,
      capability: input.capability,
      storeId: input.storeId,
      reason: input.reason,
      blockedBy: input.blockedBy,
    })
    .onConflictDoNothing()
    .returning({ id: personCapabilityBlocks.id });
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
