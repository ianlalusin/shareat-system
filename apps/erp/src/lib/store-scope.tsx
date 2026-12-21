/**
 * T-603 - store gates for the screens that pick a store (and for single records that belong to one).
 *
 * Keyed on the route map, so the nav, the route gate and the store filter read ONE list of capabilities and cannot disagree.
 * A page asks `storePageScope(route, sp.store)`; a `[id]` page asks `recordInScope(actor, route, record.storeId)` and calls
 * `notFound()` on false (T-577: a record outside the viewer's stores is the same page as a forged id).
 */
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { ALL_STORES, cookieNamesAStore, isAllStoresValue, rememberedStoreChoice, topBarStoreIdFromJar } from './active-store';
import type { Actor } from '@shareat/auth';
import { withOrgPrincipal } from '../app/expenses/lib';
import type { StoreOption } from '../app/reports/lib';
import { canReadAtStore } from './can-read-at-store';
import { heldStoreIdsOrAll, heldStoresIncludingClosed } from './held-stores';
import { headerStoresFor } from './header-stores';
import { requirePageAccess, StoreNotAvailable, StoreNotOpenableHere } from './page-access';
import { capabilitiesForRoute } from './route-capability';

export type StorePageScope = { actor: Actor; stores: StoreOption[]; storeId: string } | { refusal: ReactNode };

/** The route gate, then the stores where the actor holds one of the route's words (closed stores included). Shared by the one-store and the list scope. */
async function routeStores(route: string, withHeader: boolean): Promise<{ actor: Actor; stores: StoreOption[]; headerStores: { id: string; name: string; isActive: boolean }[] } | { refusal: ReactNode }> {
  const { actor, refusal } = await requirePageAccess(route);
  if (refusal) return { refusal };
  const capabilities = capabilitiesForRoute(route);
  // Closed (retired) stores stay pickable where the viewer holds them: cash, stock and money screens still have to be worked for a closed branch.
  const { stores, headerStores } = await withOrgPrincipal(actor.orgId, async (tx) => ({
    stores: (await heldStoresIncludingClosed(tx, actor, capabilities)).map(({ id, name, code }) => ({ id, name, code })),
    // T-771 S1: the stores the top bar offers, so a store page and the header name the same store (only the one-store scope needs it).
    headerStores: withHeader ? await headerStoresFor(tx, actor) : [],
  }));
  return { actor, stores, headerStores };
}

/**
 * The route gate, then the stores where the actor holds one of the route's words. A requested store outside that list is one sentence, never a quiet fallback (T-435).
 * T-764: this answers ONE store, always. `all` / `all:...` in the URL is refused like any other store the viewer does not hold; a remembered "All stores" choice
 * gives the last single store when this viewer holds it on this route, else today's default.
 */
export async function storePageScope(route: string, requested: string | undefined): Promise<StorePageScope> {
  const base = await routeStores(route, true);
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
 * always showed), except one who holds exactly one store here: that store. `storeIds` is exactly what `listStoreIds` gives (`undefined` = no store limit), narrowed to the one store when one is chosen: hand it to the repo as is.
 */
export async function storeListScope(route: string, requested: string | undefined): Promise<StoreListScope> {
  const base = await routeStores(route, false);
  if ('refusal' in base) return base;
  const { actor, stores } = base;
  let storeId: string | undefined;
  if (requested === ALL_STORES) storeId = undefined;
  else if (requested) {
    if (isAllStoresValue(requested) || !stores.some((s) => s.id === requested)) return { refusal: <StoreNotAvailable /> };
    storeId = requested;
  } else {
    const jar = await cookies();
    const choice = rememberedStoreChoice(jar, stores);
    storeId = choice.all ? undefined : choice.storeId;
    // T-771 S4: the top bar is on a single store the viewer holds in the header but not on this route: the one-sentence refusal (as `storePageScope`), never a disabled form.
    if (!choice.all && !choice.storeId && cookieNamesAStore(jar)) {
      const headerStores = await withOrgPrincipal(actor.orgId, (tx) => headerStoresFor(tx, actor));
      const top = topBarStoreIdFromJar(jar, headerStores);
      const name = headerStores.find((h) => h.id === top)?.name;
      if (name && !stores.some((s) => s.id === top)) return { refusal: <StoreNotOpenableHere storeName={name} canPickAnother={headerStores.length >= 2} /> };
    }
  }
  // T-771 S4: a viewer with exactly one store here is never offered "All stores", so "no choice yet" means that store (their Add form works).
  if (storeId === undefined && requested !== ALL_STORES && stores.length === 1) storeId = stores[0]!.id;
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
