/**
 * T-603 - store gates for the screens that pick a store (and for single records that belong to one).
 *
 * Keyed on the route map, so the nav, the route gate and the store filter read ONE list of capabilities and cannot disagree.
 * A page asks `storePageScope(route, sp.store)`; a `[id]` page asks `recordInScope(actor, route, record.storeId)` and calls
 * `notFound()` on false (T-577: a record outside the viewer's stores is the same page as a forged id).
 */
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { ALL_STORES, isAllStoresValue, rememberedStoreChoice, topBarStoreIdFromJar } from './active-store';
import { asc, eq } from 'drizzle-orm';
import type { Actor } from '@shareat/auth';
import { schema } from '@shareat/db';
import { withOrgPrincipal } from '../app/expenses/lib';
import type { StoreOption } from '../app/reports/lib';
import { blockedAtStore, canReadAtStore, isOrgWideRole } from './can-read-at-store';
import { heldStoreIdsOrAll, heldStoresFor } from './held-stores';
import { headerStoresFor } from './header-stores';
import { requirePageAccess, StoreNotAvailable, StoreNotOpenableHere } from './page-access';
import { capabilitiesForRoute } from './route-capability';

export type StorePageScope = { actor: Actor; stores: StoreOption[]; storeId: string } | { refusal: ReactNode };

/** The route gate, then the stores where the actor holds one of the route's words (closed stores included) and which of them are open. Shared by the one-store and the list scope. */
async function routeStores(route: string): Promise<{ actor: Actor; stores: StoreOption[]; activeIds: Set<string>; headerStores: { id: string; name: string; isActive: boolean }[] } | { refusal: ReactNode }> {
  const { actor, refusal } = await requirePageAccess(route);
  if (refusal) return { refusal };
  const capabilities = capabilitiesForRoute(route);
  // Closed (retired) stores stay pickable where the viewer holds them: cash, stock and money screens still have to be worked for a closed branch.
  // An org-wide role (admin, super_admin) is never store-filtered on a read, whatever its scope rows say (T-577 round 3), so it gets every store;
  // anyone else gets the stores where one of the route's words is held (`includeRetired`: only where they have a scope row, as `can()` does).
  const { stores, activeIds, headerStores } = await withOrgPrincipal(actor.orgId, async (tx) => {
    const all = await tx
      .select({ id: schema.stores.id, name: schema.stores.name, code: schema.stores.code, isActive: schema.stores.isActive })
      .from(schema.stores)
      .where(eq(schema.stores.orgId, actor.orgId))
      .orderBy(asc(schema.stores.name));
    // T-688 audit M2: an org-wide role sees every store EXCEPT one where a per-person block removes every word of this route.
    const held: StoreOption[] = [];
    if (await isOrgWideRole(tx, actor)) {
      for (const st of all) if (!(await blockedAtStore(tx, actor, st.id, capabilities))) held.push(st);
    } else held.push(...(await heldStoresFor(tx, actor, capabilities, { includeRetired: true })));
    // T-771 S1: the stores the top bar offers, so a store page and the header name the same store.
    return { stores: held.map(({ id, name, code }) => ({ id, name, code })), activeIds: new Set(all.filter((r) => r.isActive).map((r) => r.id)), headerStores: await headerStoresFor(tx, actor) };
  });
  return { actor, stores, activeIds, headerStores };
}

/**
 * The route gate, then the stores where the actor holds one of the route's words. A requested store outside that list is one sentence, never a quiet fallback (T-435).
 * T-764: this answers ONE store, always. `all` / `all:...` in the URL is refused like any other store the viewer does not hold; a remembered "All stores" choice
 * gives the last single store when this viewer holds it on this route, else today's default.
 */
export async function storePageScope(route: string, requested: string | undefined): Promise<StorePageScope> {
  const base = await routeStores(route);
  if ('refusal' in base) return base;
  const { actor, stores, headerStores } = base;
  if (isAllStoresValue(requested)) return { refusal: <StoreNotAvailable /> };
  // T-771 S1: with no store in the URL the page shows the store the TOP BAR shows (`topBarStoreId`). When the viewer does not hold this page's words there,
  // that is one honest sentence naming the store - never a quiet switch to another one.
  const storeId = requested ?? topBarStoreIdFromJar(await cookies(), headerStores);
  if (!storeId) return { refusal: <StoreNotAvailable /> };
  if (!stores.some((s) => s.id === storeId)) {
    const name = requested ? undefined : headerStores.find((h) => h.id === storeId)?.name;
    return { refusal: name ? <StoreNotOpenableHere storeName={name} canPickAnother={headerStores.length >= 2} /> : <StoreNotAvailable /> };
  }
  return { actor, stores, storeId };
}

export type StoreListScope =
  | { actor: Actor; stores: StoreOption[]; all: boolean; storeId: string | undefined; storeIds: readonly string[] | undefined }
  | { refusal: ReactNode };

/**
 * T-764 - the scope of a screen that CAN show several stores (a route in `ALL_STORES_ROUTES`). Same gate and same stores as `storePageScope`.
 * `?store=<id>` wins (a store the viewer does not hold on this route is the one-sentence refusal, never a quiet fallback), `?store=all` asks for every store,
 * else the remembered choice: "All stores", or the last single store when this viewer holds it. A viewer who never chose gets every store (what these lists
 * always showed). `storeIds` is exactly what `listStoreIds` gives (`undefined` = no store limit), narrowed to the one store when one is chosen: hand it to the repo as is.
 */
export async function storeListScope(route: string, requested: string | undefined): Promise<StoreListScope> {
  const base = await routeStores(route);
  if ('refusal' in base) return base;
  const { actor, stores } = base;
  let storeId: string | undefined;
  if (requested === ALL_STORES) storeId = undefined;
  else if (requested) {
    if (isAllStoresValue(requested) || !stores.some((s) => s.id === requested)) return { refusal: <StoreNotAvailable /> };
    storeId = requested;
  } else {
    const choice = rememberedStoreChoice(await cookies(), stores);
    storeId = choice.all ? undefined : choice.storeId;
  }
  const held = await listStoreIds(actor, route);
  return { actor, stores, all: storeId === undefined, storeId, storeIds: storeId ? [storeId] : held };
}

/** May `actor` read a record at `storeId` on `route`? (any of the route's words there; org-wide roles always). */
export function recordInScope(actor: Actor, route: string, storeId: string): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, (tx) => canReadAtStore(tx, actor, storeId, capabilitiesForRoute(route)));
}

/** The store ids a LIST may show on `route`; `undefined` = every store (the viewer is not store-limited). */
export function listStoreIds(actor: Actor, route: string): Promise<readonly string[] | undefined> {
  return withOrgPrincipal(actor.orgId, (tx) => heldStoreIdsOrAll(tx, actor, capabilitiesForRoute(route)));
}
