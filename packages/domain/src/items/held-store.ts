/**
 * T-696 R9 - "the actor must hold the store". `manage_items` is an org capability, so `authorize()` alone lets a manager of
 * Lipa write Batangas's tick. Same rule as `authorize()` axis 2 for a store-scoped capability: the store is in the actor's org
 * AND the actor holds it (person_store_scope). One sentence for both failures, so a foreign store id is not confirmed.
 */
import type { Actor } from '@shareat/auth';
import { accessRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';

export const NOT_YOUR_STORE = "You don't work at this store.";

export async function assertHoldsStore(tx: Tx, actor: Actor, storeId: string, rawLabel: string): Promise<void> {
  const inOrg = await accessRepo.storeBelongsToOrg(tx, storeId, actor.orgId);
  const held = inOrg && (await accessRepo.personHasStoreScope(tx, actor.personId, storeId));
  if (!held) throw refuse(`${rawLabel}: person ${actor.personId} does not hold store ${storeId}.`, NOT_YOUR_STORE);
}
