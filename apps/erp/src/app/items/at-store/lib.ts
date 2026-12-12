/** T-696 - server reads for "Items at this store". The page's gate and the store check live in page.tsx / the domain; this only reads. */
import { accessRepo, itemsRepo } from '@shareat/db';
import { expenseCategoryOptions, withOrgPrincipal } from '../lib';
import { buildTickItems, showMatches, statusMatches, type Show, type StatusFilter, type TickItem } from './rows';
import { matchesQuery } from '@/lib/search';
import type { Actor } from '@shareat/auth';

export type AtStoreData = { held: false } | { held: true; rows: TickItem[]; total: number };

/** Does the actor hold this store (person_store_scope, the rule the domain re-checks on every tick)? */
export async function holdsStore(actor: Actor, storeId: string): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, async (tx) => (await accessRepo.storeBelongsToOrg(tx, storeId, actor.orgId)) && (await accessRepo.personHasStoreScope(tx, actor.personId, storeId)));
}

/** The rows of one store, filtered. `total` is the count before the search and chip (so "3 of 120" can be said). An unheld store lists nothing. */
export async function loadItemsAtStore(
  actor: Actor,
  storeId: string,
  opts: { q: string; show: Show; status: StatusFilter },
): Promise<AtStoreData> {
  if (!(await holdsStore(actor, storeId))) return { held: false };
  const [items, overrides, categories] = await Promise.all([
    withOrgPrincipal(actor.orgId, (tx) => itemsRepo.listItems(tx, actor.orgId, { includeInactive: true })),
    withOrgPrincipal(actor.orgId, (tx) => itemsRepo.listStoreSellabilityOverridesAtStore(tx, actor.orgId, storeId)),
    expenseCategoryOptions(actor.orgId),
  ]);
  const all = buildTickItems(items, overrides, new Map(categories.map((c) => [c.id, c.label]))).filter((r) => statusMatches(r.status, opts.status));
  const rows = all.filter((r) => showMatches(r, opts.show) && matchesQuery(opts.q, r.name, r.code, r.categoryLabel));
  return { held: true, rows, total: all.length };
}
