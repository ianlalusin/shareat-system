/**
 * T-771 S1 - `viewingStoreId` for a page: asks the top bar's store list too, and when the page's own `stores` lacks the store the top bar shows, hands back the
 * one-sentence refusal instead of `undefined`. A page does `const v = await viewingStoreFor(actor, sp.store, stores); if ('refusal' in v) return v.refusal;`.
 */
import type { ReactNode } from 'react';
import type { Actor } from '@shareat/auth';
import { withOrgPrincipal } from '../app/expenses/lib';
import { topBarStoreIdFromJar } from './active-store';
import { headerStoresFor } from './header-stores';
import { StoreNotAvailable, StoreNotOpenableHere } from './page-access';
import { cookies } from 'next/headers';
import { viewingStoreId } from './viewing-store';

/** The store id alone (`undefined` when the top-bar store is not one of `stores`). */
export async function viewingStoreIdFor(actor: Actor, requested: string | undefined, stores: readonly { id: string }[]): Promise<string | undefined> {
  const headerStores = await withOrgPrincipal(actor.orgId, (tx) => headerStoresFor(tx, actor));
  return viewingStoreId(requested, stores, headerStores);
}

export async function viewingStoreFor(
  actor: Actor,
  requested: string | undefined,
  stores: readonly { id: string }[],
): Promise<{ storeId: string } | { refusal: ReactNode }> {
  const headerStores = await withOrgPrincipal(actor.orgId, (tx) => headerStoresFor(tx, actor));
  const storeId = await viewingStoreId(requested, stores, headerStores);
  if (storeId) return { storeId };
  const top = topBarStoreIdFromJar(await cookies(), headerStores);
  const name = headerStores.find((h) => h.id === top)?.name;
  return { refusal: name ? <StoreNotOpenableHere storeName={name} canPickAnother={headerStores.length >= 2} /> : <StoreNotAvailable /> };
}
