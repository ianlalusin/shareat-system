/**
 * T-778 WO-3 — read-only package price feed for the website `/menu` table (`GET /api/site/packages`).
 *
 * Reads the ONE store-menu projection (`loadStoreMenu(..., { forDiner: true })`) on the `store`
 * channel and exposes package names, per-head prices, and bundle prices. Packages are never
 * orderable in the online shop; this feed powers the public menu price display only, so a package
 * sold only at certain hours keeps its price outside them.
 */
import type { SiteLiveStoreRow } from '@shareat/db';
import type { ChannelOffer, ProjectedItem, ProjectedStoreMenu, ProjectedVariant } from '../menu/project';

export interface SitePackageHours {
  /** The window's name ('Lunch'), or '' when the caller gave none. */
  readonly name: string;
  /** 0 = Sunday. */
  readonly days: readonly number[];
  /** Store-local 'HH:MM'. */
  readonly start: string;
  readonly end: string;
  readonly price: string;
}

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
  /** The windows that carry their own price; empty for a package with no hours. */
  readonly hours: readonly SitePackageHours[];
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

/** The projection carries no window names (the till's menu does not need them), so the site loader adds them here. */
export type SiteProjectedMenu = ProjectedStoreMenu & { readonly daypartNames?: ReadonlyMap<string, string> };

type PricedOffer = Extract<ChannelOffer, { orderable: true }> & { amount: string };
const isPriced = (o: ChannelOffer): o is PricedOffer => o.orderable && o.amount !== null;

/** The store price to show now (outside its hours, its first window's), and every priced window. */
function publicPriceOf(
  v: ProjectedVariant,
  dayparts: ReadonlyMap<string, { days: number[]; start: string; end: string }>,
  names: ReadonlyMap<string, string> | undefined,
): { offer: PricedOffer; hours: SitePackageHours[] } | null {
  const now = v.channels.store;
  if (!now.orderable && now.notOffered !== 'outside_hours') return null;
  const windows = (v.slots ?? [])
    .flatMap((s) => {
      const d = dayparts.get(s.daypartId);
      return d && isPriced(s.store) ? [{ name: names?.get(s.daypartId) ?? '', offer: s.store, days: d.days, start: d.start, end: d.end }] : [];
    })
    .sort((a, b) => a.start.localeCompare(b.start));
  const offer = isPriced(now) ? now : windows[0]?.offer;
  if (!offer) return null;
  return { offer, hours: windows.map((w) => ({ name: w.name, days: w.days, start: w.start, end: w.end, price: w.offer.amount })) };
}

/** Pure: extract store-channel package prices from a projected store menu. */
export function buildPackagesFeedFromProjection(projected: SiteProjectedMenu): SitePackageEntry[] {
  const catNameById = new Map(projected.menu.categories.map((c) => [c.id, c.name]));
  const dayparts = new Map((projected.menu.hours?.dayparts ?? []).map((d) => [d.id, d]));
  const out: SitePackageEntry[] = [];
  for (const item of projected.menu.items as readonly ProjectedItem[]) {
    if (item.itemType !== 'package') continue;
    const variants: SitePackageVariant[] = [];
    for (const v of item.variants) {
      const priced = publicPriceOf(v, dayparts, projected.daypartNames);
      if (!priced) continue;
      const { offer, hours } = priced;
      variants.push({
        id: v.id,
        label: v.label,
        isDefault: v.isDefault,
        pricingMode: offer.bundleHeads !== null ? 'bundle' : 'per_head',
        price: offer.amount,
        bundleHeads: offer.bundleHeads,
        extraHeadAmount: offer.extraHeadAmount,
        hours,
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

export function sitePackagesFeedOf(store: SiteLiveStoreRow, projected: SiteProjectedMenu): SitePackagesFeed {
  return {
    ok: true,
    storeId: store.storeId,
    storeCode: store.code,
    storeName: store.name,
    currency: 'PHP',
    packages: buildPackagesFeedFromProjection(projected),
  };
}
