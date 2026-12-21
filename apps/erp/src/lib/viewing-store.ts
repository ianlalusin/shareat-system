/**
 * T-711 - the store a store-scoped page shows when it does not go through `storePageScope`: the URL's `?store=` when it names one of `stores`, else the store
 * the top bar shows. The top bar is the only viewing-store switcher; pages read what it set.
 *
 * T-764: this always answers ONE store id, never "all". An `all` / `all:...` value in the URL is never taken as a store id, and a remembered "All stores"
 * choice gives the last single store. The cookie is read only through `topBarStoreId`, so what is behind `all:` is checked against the list like a plain id.
 *
 * T-771 S1: no `stores[0]` fallback. When the top-bar store is not one of `stores` the answer is `undefined` and the page must say so - it never quietly
 * shows a different store than the header. `headerStores` is what the top bar offers (it decides which store the header shows); omitted, `stores` stands in
 * for it, which is right for a one-store or org-wide viewer.
 */
import { cookies } from 'next/headers';
import { cookieNamesAStore, isAllStoresValue, rememberedStoreChoice, topBarStoreIdFromJar } from './active-store';

export async function viewingStoreId(
  requested: string | undefined,
  stores: readonly { id: string }[],
  headerStores?: readonly { id: string; isActive?: boolean }[],
): Promise<string | undefined> {
  if (requested && !isAllStoresValue(requested) && stores.some((s) => s.id === requested)) return requested;
  const jar = await cookies();
  if (!headerStores) {
    // No header list: the cookie is judged against `stores` alone. A remembered store that is not one of them is not replaced by another.
    const choice = rememberedStoreChoice(jar, stores);
    if (choice.storeId) return choice.storeId;
    if (cookieNamesAStore(jar)) return undefined;
  }
  const header = ((headerStores ?? stores) as readonly { id: string; isActive?: boolean }[]).map((s) => ({ id: s.id, isActive: s.isActive ?? true }));
  const top = topBarStoreIdFromJar(jar, header);
  return top !== undefined && stores.some((s) => s.id === top) ? top : undefined;
}
