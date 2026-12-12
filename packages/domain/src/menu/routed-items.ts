/**
 * T-702 - THE definition of "an item has a kitchen at a store": it has a route to an ACTIVE station of that store.
 * The POS menu projection (`project.ts`), the ERP "What this store sells" read (`store-menu.ts`) and the switch-on gate
 * (`kitchen-route.ts`) all use it, so they can never disagree about which items the tablet will show. Pure: no database.
 */

/** The menu items that have a route to one of the given ACTIVE stations. `routes` may hold other stores' rows: only a route to a listed station counts. */
export function routedItemIds(activeStationIds: Iterable<string>, routes: readonly { menuItemId: string; stationId: string }[]): Set<string> {
  const active = new Set(activeStationIds);
  const routed = new Set<string>();
  for (const r of routes) if (active.has(r.stationId)) routed.add(r.menuItemId);
  return routed;
}
