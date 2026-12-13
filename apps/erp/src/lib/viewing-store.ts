/**
 * T-711 - the store a store-scoped page shows when it does not go through `storePageScope`: the URL's `?store=` when it names one of `stores`, else the store
 * the top bar remembers (cookie `shareat_store`), else the first. The top bar is the only viewing-store switcher; pages read what it set.
 */
import { cookies } from 'next/headers';
import { ACTIVE_STORE_COOKIE } from './active-store';

export async function viewingStoreId(requested: string | undefined, stores: readonly { id: string }[]): Promise<string | undefined> {
  if (requested && stores.some((s) => s.id === requested)) return requested;
  const remembered = (await cookies()).get(ACTIVE_STORE_COOKIE)?.value;
  return stores.find((s) => s.id === remembered)?.id ?? stores[0]?.id;
}
