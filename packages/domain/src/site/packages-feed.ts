/**
 * T-778 WO-3 — read-only package price feed for the website `/menu` table (`GET /api/site/packages`).
 *
 * Reads the ONE store-menu projection (`loadStoreMenu(..., { forDiner: true })`) on the `store`
 * channel and exposes package names, per-head prices, and bundle prices. Packages are never
 * orderable in the online shop; this feed powers the public menu price display only.
 */
import { menuRepo, type SiteLiveStoreRow, type Tx } from '@shareat/db';
import { loadStoreMenu } from '../menu/load-store-menu';
import type { ProjectedItem, ProjectedStoreMenu } from '../menu/project';

export interface SitePackageVariant {
  readonly id: string;
  readonly label: string | null;
  readonly isDefault: boolean;
  readonly pricingMode: 'per_head' | 'bundle';
  /** Store-channel price as exact decimal text ('599.00'). */
  readonly price: string;
  /** Heads included in a bundle price, or null for per-head pricing. */
  readonly bundleHeads: number | null;
  /** Extra-head price on a bundle, or null. */
  readonly extraHeadAmount: string | null;
}

export interface SitePackageEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly categoryName: string | null;
  readonly variants: readonly SitePackageVariant[];
}

export interface SitePackagesFeed {
  readonly ok: true;
  readonly storeId: string;
  readonly storeCode: string;
  readonly storeName: string;
  readonly currency: 'PHP';
  readonly packages: readonly SitePackageEntry[];
}

/** Pure: extract store-channel package prices from a projected store menu. */
export function buildPackagesFeedFromProjection(projected: ProjectedStoreMenu): SitePackageEntry[] {
  const catNameById = new Map(projected.menu.categories.map((c) => [c.id, c.name]));
  const out: SitePackageEntry[] = [];
  for (const item of projected.menu.items as readonly ProjectedItem[]) {
    if (item.itemType !== 'package') continue;
    const variants: SitePackageVariant[] = [];
    for (const v of item.variants) {
      const offer = v.channels.store;
      if (!offer.orderable || offer.amount === null) continue;
      variants.push({
        id: v.id,
        label: v.label,
        isDefault: v.isDefault,
        pricingMode: offer.bundleHeads !== null ? 'bundle' : 'per_head',
        price: offer.amount,
        bundleHeads: offer.bundleHeads,
        extraHeadAmount: offer.extraHeadAmount,
      });
    }
    if (variants.length === 0) continue;
    out.push({
      id: item.id,
      name: item.name,
      description: item.description,
      categoryName: catNameById.get(item.categoryId) ?? null,
      variants,
    });
  }
  return out;
}

/**
 * Load the public package price feed for one live store.
 * Must run inside `withSitePrincipal(orgId, { storeId: store.storeId })`.
 */
export async function loadSitePackagesFeed(
  tx: Tx,
  orgId: string,
  store: SiteLiveStoreRow,
  opts?: { readonly now?: Date },
): Promise<SitePackagesFeed> {
  const at = opts?.now ?? (await menuRepo.dbNow(tx));
  const projected = await loadStoreMenu(tx, orgId, store.storeId, at, { forDiner: true });
  return {
    ok: true,
    storeId: store.storeId,
    storeCode: store.code,
    storeName: store.name,
    currency: 'PHP',
    packages: buildPackagesFeedFromProjection(projected),
  };
}
