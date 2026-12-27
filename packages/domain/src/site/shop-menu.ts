/**
 * T-778 WO-3 — public online shop menu (`GET /api/site/menu`).
 *
 * Uses the ONE menu projection (`loadStoreMenu(..., { forDiner: true })`) on the `online` channel:
 *   - ONLY items with `itemType === 'a_la_carte'` (packages, refills, and flavour lists never appear),
 *     sold a la carte and routed to a kitchen station (the till could not ticket one without).
 *   - ONLY variants with a live, unwithdrawn `online` offer (`channels.online.orderable === true`).
 *   - Option values ONLY if `channels.online.orderable === true`; if a required option group
 *     (`minSelections > 0`) has fewer than `minSelections` online-offered values, that variant is
 *     dropped (and if all variants are dropped, the item is dropped).
 *   - Sold-out-today items/variants stay in the list with `soldOut: true` (greyed out; refused at quote/order).
 *   - Photo pointer matches the diner menu (`photoVersion` = updated_at epoch ms string, or null).
 *   - Prices are ALWAYS the `online` channel resolved price, never `store`.
 */
import { createHash } from 'node:crypto';
import { daypartsRepo, dinerMenuRepo, menuRepo, siteOrdersRepo, soldOutRepo, type SiteLiveStoreRow, type Tx } from '@shareat/db';
import { loadStoreMenu } from '../menu/load-store-menu';
import {
  canonicalJson,
  type ProjectedItem,
  type ProjectedOptionGroup,
  type ProjectedStoreMenu,
  type ProjectedVariant,
} from '../menu/project';
import { businessDateOf } from '../pos/shared';
import { isStoreOpenNow } from './hours';
import type { SiteProjectedMenu } from './packages-feed';

export interface SiteShopOption {
  readonly id: string;
  readonly name: string;
  /** Signed decimal text ('0.00' for no delta), from the online channel. */
  readonly priceDelta: string;
}

export interface SiteShopOptionGroup {
  readonly id: string;
  readonly name: string;
  readonly mode: 'single' | 'multi';
  readonly min: number;
  readonly max: number;
  readonly values: readonly SiteShopOption[];
}

export interface SiteShopVariant {
  readonly id: string;
  readonly label: string | null;
  readonly isDefault: boolean;
  /** Online channel resolved peso amount ('199.00'). */
  readonly price: string;
  readonly soldOut: boolean;
  readonly optionGroups: readonly SiteShopOptionGroup[];
}

export interface SiteShopItem {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly categoryId: string;
  readonly soldOut: boolean;
  /** Milliseconds since epoch as string of the photo's last change, or null when no photo exists. */
  readonly photoVersion: string | null;
  readonly variants: readonly SiteShopVariant[];
}

export interface SiteShopCategory {
  readonly id: string;
  readonly name: string;
  readonly items: readonly SiteShopItem[];
}

/** Storefront config fields matching v1 `getStorefrontCatalog.config`. */
export interface SiteShopConfig {
  readonly pickupEnabled: boolean;
  readonly deliveryEnabled: boolean;
  readonly deliveryFee: string | null;
  readonly deliveryRadiusKm: string | null;
  readonly minOrder: string | null;
  readonly prepEtaMinutes: number;
  readonly contactPhone: string | null;
  readonly serviceAreaNote: string;
  readonly walletEnabled: boolean;
}

export interface SiteShopMenu {
  readonly ok: true;
  readonly open: boolean;
  readonly storeId: string;
  readonly storeCode: string;
  readonly storeName: string;
  readonly currency: 'PHP';
  readonly hash: string;
  readonly categories: readonly SiteShopCategory[];
  readonly items: readonly SiteShopItem[];
  readonly config: SiteShopConfig;
}

const hashOf = (body: unknown): string => createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');

/**
 * Filter a variant's option groups to online-orderable values.
 * Returns `null` if ANY required option group (`minSelections > 0`) cannot be satisfied
 * (`values.length < minSelections`), signaling that the variant must be dropped.
 */
function onlineGroupsOf(v: ProjectedVariant): SiteShopOptionGroup[] | null {
  const out: SiteShopOptionGroup[] = [];
  for (const g of v.optionGroups as readonly ProjectedOptionGroup[]) {
    const values: SiteShopOption[] = [];
    for (const val of g.values) {
      if (!val.channels.online.orderable) continue;
      values.push({ id: val.id, name: val.name, priceDelta: val.channels.online.priceDelta });
    }
    if (g.minSelections > 0 && values.length < g.minSelections) {
      return null;
    }
    if (values.length > 0) {
      out.push({
        id: g.id,
        name: g.name,
        mode: g.selectionMode,
        min: g.minSelections,
        max: Math.min(g.maxSelections, values.length),
        values,
      });
    }
  }
  return out;
}

/** Pure: filter a projected store menu down to online-orderable a-la-carte items. */
export function buildShopMenuFromProjection(
  projected: ProjectedStoreMenu,
  marks: readonly { readonly menuItemId: string; readonly variantId: string | null }[],
  photos: ReadonlyMap<string, Date>,
): { categories: SiteShopCategory[]; items: SiteShopItem[] } {
  const items: SiteShopItem[] = [];
  for (const i of projected.menu.items as readonly ProjectedItem[]) {
    if (i.itemType !== 'a_la_carte' || !i.soldALaCarte || i.stationId === null) continue;
    const variants: SiteShopVariant[] = [];
    for (const v of i.variants) {
      const offer = v.channels.online;
      if (!offer.orderable || offer.amount === null) continue;
      const groups = onlineGroupsOf(v);
      if (groups === null) continue; // required option group has insufficient online values
      const soldOut = marks.some((m) => m.menuItemId === i.id && (m.variantId === null || m.variantId === v.id));
      variants.push({
        id: v.id,
        label: v.label,
        isDefault: v.isDefault,
        price: offer.amount,
        soldOut,
        optionGroups: groups,
      });
    }
    if (variants.length === 0) continue;
    const taken = photos.get(i.id);
    items.push({
      id: i.id,
      name: i.name,
      description: i.description,
      categoryId: i.categoryId,
      soldOut: variants.every((v) => v.soldOut),
      photoVersion: taken ? String(taken.getTime()) : null,
      variants,
    });
  }

  const byCat = new Map<string, SiteShopItem[]>();
  for (const item of items) {
    const list = byCat.get(item.categoryId);
    if (list) list.push(item);
    else byCat.set(item.categoryId, [item]);
  }
  const categories: SiteShopCategory[] = [];
  for (const c of projected.menu.categories) {
    const catItems = byCat.get(c.id);
    if (catItems && catItems.length > 0) {
      categories.push({ id: c.id, name: c.name, items: catItems });
    }
  }
  return { categories, items };
}

export function shopConfigFromStore(store: SiteLiveStoreRow, walletEnabled = false): SiteShopConfig {
  return {
    pickupEnabled: store.pickupOn,
    deliveryEnabled: store.deliveryOn && store.deliveryFee !== null,
    deliveryFee: store.deliveryFee,
    deliveryRadiusKm: store.deliveryRadiusKm,
    minOrder: store.minOrder,
    prepEtaMinutes: store.prepMinutes,
    contactPhone: store.contactPhone,
    serviceAreaNote: store.serviceNote ?? '',
    walletEnabled,
  };
}

/** What one store's public pages are built from. The customer app may reuse it for a few seconds; an order never does. */
export interface SiteMenuSource {
  readonly projected: SiteProjectedMenu;
  readonly marks: readonly { readonly menuItemId: string; readonly variantId: string | null }[];
  readonly photos: ReadonlyMap<string, Date>;
  readonly walletEnabled?: boolean;
}

/** Must run inside `withSitePrincipal(orgId, { storeId })`. */
export async function loadSiteMenuSource(tx: Tx, orgId: string, storeId: string, at?: Date): Promise<SiteMenuSource> {
  const when = at ?? (await menuRepo.dbNow(tx));
  const projected = await loadStoreMenu(tx, orgId, storeId, when, { forDiner: true });
  const businessDate = await businessDateOf(tx, orgId, storeId, undefined, when);
  const [marks, photos, windows, contact] = await Promise.all([
    soldOutRepo.activeMarks(tx, orgId, storeId, businessDate),
    dinerMenuRepo.photoVersions(tx, orgId),
    daypartsRepo.listDaypartWindowsAsOf(tx, orgId, storeId, when),
    siteOrdersRepo.storeContact(tx, orgId, storeId),
  ]);
  const daypartNames = new Map(windows.map((w) => [w.daypartId, w.name]));
  const walletEnabled = Boolean(contact?.walletName?.trim() && contact.walletNumber?.trim());
  return { projected: { ...projected, daypartNames }, marks, photos, walletEnabled };
}

/** The shop menu at `at`. A closed store is answered empty and `load` is never called. */
export async function siteShopMenuAt(
  store: SiteLiveStoreRow,
  at: Date,
  load: () => Promise<SiteMenuSource>,
): Promise<SiteShopMenu> {
  const open = isStoreOpenNow(store, at);
  const source = open ? await load() : null;
  const config = shopConfigFromStore(store, source?.walletEnabled ?? false);
  const { categories, items } = source
    ? buildShopMenuFromProjection(source.projected, source.marks, source.photos)
    : { categories: [], items: [] };

  const body = { storeId: store.storeId, open, categories, items, config };
  return {
    ok: true,
    open,
    storeId: store.storeId,
    storeCode: store.code,
    storeName: store.name,
    currency: 'PHP',
    hash: hashOf(body),
    categories,
    items,
    config,
  };
}

/**
 * Load the public online shop menu for one live store, never reused.
 * Must run inside `withSitePrincipal(orgId, { storeId: store.storeId })`.
 */
export async function loadSiteShopMenu(
  tx: Tx,
  orgId: string,
  store: SiteLiveStoreRow,
  opts?: { readonly now?: Date },
): Promise<SiteShopMenu> {
  const at = opts?.now ?? (await menuRepo.dbNow(tx));
  return siteShopMenuAt(store, at, () => loadSiteMenuSource(tx, orgId, store.storeId, at));
}
