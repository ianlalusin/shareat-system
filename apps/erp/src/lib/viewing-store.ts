/**
 * T-711 - the store a store-scoped page shows when it does not go through `storePageScope`: the URL's `?store=` when it names one of `stores`, else the store
 * the top bar remembers, else the first. The top bar is the only viewing-store switcher; pages read what it set.
 *
 * T-764: this always answers ONE store id, never "all". An `all` / `all:...` value in the URL is never taken as a store id (it falls through to the remembered
 * single store, then the first), and a remembered "All stores" choice gives the last single store when this viewer still holds it. The cookie is read only
 * through `rememberedStoreChoice`, so what is behind `all:` is checked against `stores` exactly like a plain id.
 */
import { cookies } from 'next/headers';
import { isAllStoresValue, rememberedStoreChoice } from './active-store';

export async function viewingStoreId(requested: string | undefined, stores: readonly { id: string }[]): Promise<string | undefined> {
  if (requested && !isAllStoresValue(requested) && stores.some((s) => s.id === requested)) return requested;
  return rememberedStoreChoice(await cookies(), stores).storeId ?? stores[0]?.id;
}
