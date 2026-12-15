/**
 * T-672 S1 - what the one-page menu (/menu?store=&tab=) draws for ONE store. A plain read that COMPOSES the loaders the older pages already use
 * (`loadStoreSells`, `listOverviewItems`, `listKitchenSetup`, `allowedFlavoursOf`, the store's menu hours) and runs every row through the pure `needsSetup`.
 * No authorization here: the page gates the store, and every write is gated again in the domain.
 */
import { can, type Actor } from '@shareat/auth';
import { daypartsRepo, menuRepo, type Tx } from '@shareat/db';
import { allowedFlavoursOf, builtInCategoryKind, listKitchenSetup, loadStoreSells, saleStockStatus, type SaleStockStatus, type SellsItem, type SellsSlot } from '@shareat/domain';
import { compareMenuOrder } from '@shareat/domain/menu/order';
import { routingOrder } from './hours-kitchen-helpers';
import { listOverviewItems } from './lib';
import { loadFlavours, loadItems, type FlavourRow, type ItemRow } from './items-data';
import { onlineViewOf, type OnlineView } from './online-data';
import { customersWillSee, needsSetup, needsSetupCount, rowStatus, type HiddenRefill, type RefillHere, type RowStatus, type SetupProblem, type SetupRow, type WillSee } from './setup-helpers';

export const TABS = ['packages', 'refills', 'flavours', 'items', 'hours', 'kitchen', 'categories'] as const;
export type MenuTab = (typeof TABS)[number];
export const TAB_LABEL: Record<MenuTab, string> = {
  packages: 'Packages',
  refills: 'Refills',
  flavours: 'Flavours',
  items: 'À la carte & add-ons',
  hours: 'Hours',
  kitchen: 'Kitchen stations',
  categories: 'Categories',
};
export const readTab = (v: string | undefined): MenuTab => TABS.find((t) => t === v) ?? 'packages';

/** One menu hour of this store for the Hours tab (the store's own clock, 'HH:MM'; days 0 = Sunday). */
export interface HourRow {
  id: string;
  name: string;
  start: string;
  end: string;
  days: number[];
  /** Items with a store price in this slot. */
  pricedItems: number;
}
export interface RetiredHour {
  id: string;
  name: string;
  start: string;
  end: string;
  days: number[];
}
/** One item of this store's kitchen routing. */
export interface RoutingRow {
  itemId: string;
  name: string;
  categoryId: string;
  categoryName: string;
  /** null = no station (the item stays off the POS). */
  stationId: string | null;
}
export interface StationRow {
  id: string;
  name: string;
  slaMinutes: number;
  printOnOutage: boolean;
  sortOrder: number;
  /** Items that cook here. */
  itemCount: number;
}

export interface StationChoice {
  id: string;
  name: string;
}
export interface RefillChoice {
  id: string;
  name: string;
  isSide: boolean;
  sortOrder: number;
  /** Words for a refill that cannot be served here ("No station at Lipa"); null when it can. */
  blockedHere: string | null;
  /** Why the tablet will not show it here: off, or no kitchen station. Null when it can be served. */
  blockedKind: HiddenRefill['kind'] | null;
}
export interface FlavourChoice {
  id: string;
  name: string;
}

export interface PackageRow {
  itemId: string;
  name: string;
  sortOrder: number;
  /** Every active variant (almost always one). Price edits go to the first; refills and flavours to all. */
  variantIds: string[];
  variantId: string;
  on: boolean;
  onStoreChannel: boolean;
  /** Which switch the person may flip (the store's rules: a dayparted price is a super admin's). */
  mayFlip: boolean;
  isBundle: boolean;
  slots: SellsSlot[];
  /** Every slot has a price, so the switch can turn it on without asking. */
  allSlotsPriced: boolean;
  hoursText: string;
  stationId: string | null;
  refillItemIds: string[];
  flavourIds: string[];
  /** A flavour link with no value rows allows EVERY flavour: then `flavourIds` holds them all and this is true. */
  flavoursEvery: boolean;
  flavourMin: number | null;
  flavourMax: number | null;
  problems: SetupProblem[];
  status: RowStatus;
  /** What the tablet will actually show at this store (active refills that are on and have a station here). */
  willSee: WillSee;
  /** Active refills the package lists that the tablet hides here, with why. */
  hidden: HiddenRefill[];
  /** The online price: its rule in words and the peso amount (T-672 S4: two prices on every screen). */
  online: OnlineView;
}

/** One refill item at this store (Refills tab). A refill is free: it has no price, so "no price here" cannot apply to it. */
export interface RefillRow {
  itemId: string;
  name: string;
  sortOrder: number;
  isSide: boolean;
  /** The one variant a store switches on or off. */
  variantId: string;
  on: boolean;
  stationId: string | null;
  /** The flavours this refill offers (a meat only). Empty with `flavoursLinked` false = a plain refill. */
  flavourIds: string[];
  flavoursLinked: boolean;
  /** How many active packages list it. */
  packageCount: number;
  problems: SetupProblem[];
  status: RowStatus;
}

export interface OnePageData {
  storeId: string;
  storeName: string;
  hasDayparts: boolean;
  stations: StationChoice[];
  canPrice: boolean;
  canPair: boolean;
  canKitchen: boolean;
  canManage: boolean;
  /** `record_sale` at this store: may mark an item sold out today. */
  canSell: boolean;
  /** T-673 S3: does a sale at this store lower stock itself today, and if the setting is On but this store is not covered, why. */
  saleStock: SaleStockStatus;
  /** manage_stores (org): may follow the "Go live" link to the store page. */
  canManageStores: boolean;
  otherStores: { id: string; name: string }[];
  packages: PackageRow[];
  refills: RefillRow[];
  refillChoices: RefillChoice[];
  flavourChoices: FlavourChoice[];
  items: ItemRow[];
  itemCategories: { id: string; name: string }[];
  /** À la carte dishes left off the Items list on purpose (wholesale-only or no stock link). */
  itemsLeftOut: number;
  flavours: FlavourRow[];
  flavourGroupId: string | null;
  /** The Hours tab: this store's active menu hours, newest rule last as the clock runs; retired ones are listed apart. */
  hourRows: HourRow[];
  retiredHours: RetiredHour[];
  /** The Kitchen stations tab: the stations and every priced item with its station, items with NO station first. */
  stationRows: StationRow[];
  routing: RoutingRow[];
  counts: Record<MenuTab, number | null>;
  setupCounts: Record<MenuTab, number>;
}

const first = <T>(xs: readonly T[]): T | undefined => xs[0];

export async function loadOnePage(tx: Tx, actor: Actor, store: { id: string; name: string }, stores: { id: string; name: string }[]): Promise<OnePageData> {
  const [sells, overview, kitchen, catalog, daypartRows, canPrice, canKitchen, canManage, canSell] = await Promise.all([
    loadStoreSells(tx, actor.orgId, store.id, stores),
    listOverviewItems(tx, actor.orgId, store.id),
    listKitchenSetup(tx, actor, { storeId: store.id }),
    menuRepo.catalogOfOrg(tx, actor.orgId),
    daypartsRepo.listDaypartsOfStore(tx, actor.orgId, store.id),
    can(tx, actor, 'set_menu_price', { storeId: store.id }),
    can(tx, actor, 'manage_store_settings', { storeId: store.id }),
    can(tx, actor, 'manage_menu', {}),
    can(tx, actor, 'record_sale', { storeId: store.id }),
  ]);
  const saleStock = await saleStockStatus(tx, actor.orgId, store.id);
  const canManageStores = await can(tx, actor, 'manage_stores', {});
  const offers = await menuRepo.offersInForce(tx, store.id, await menuRepo.dbNow(tx));
  const canPair = canPrice && (await can(tx, actor, 'pair_menu_dayparts', {}));
  const hours = daypartRows.filter((d) => d.status === 'active');
  const hm = (t: string): string => t.slice(0, 5);
  const hourRows: HourRow[] = hours.map((d) => ({
    id: d.id,
    name: d.name,
    start: hm(d.startTime),
    end: hm(d.endTime),
    days: [...d.days],
    pricedItems: sells.items.filter((i) => i.variants.some((v) => v.formSlots.some((sl) => sl.daypartId === d.id && sl.amount !== null))).length,
  }));
  const retiredHours: RetiredHour[] = daypartRows.filter((d) => d.status === 'retired').map((d) => ({ id: d.id, name: d.name, start: hm(d.startTime), end: hm(d.endTime), days: [...d.days] }));

  const missingRule = new Map(overview.map((o) => [o.id, o.missingRule]));
  const catalogItem = new Map(catalog.items.map((i) => [i.id, i]));
  const retiredCategory = new Set(catalog.categories.filter((c) => c.status !== 'active').map((c) => c.id));
  const routeOf = new Map(kitchen.routes.map((r) => [r.menuItemId, r.stationId]));
  const stationIds = new Set(kitchen.stations.map((s) => s.id));
  const stationOf = (itemId: string): string | null => {
    const s = routeOf.get(itemId);
    return s && stationIds.has(s) ? s : null;
  };
  const routing: RoutingRow[] = routingOrder(
    kitchen.offeredItems.map((i) => ({ itemId: i.itemId, name: i.name, categoryId: i.categoryId, categoryName: i.categoryName, stationId: i.stationId && stationIds.has(i.stationId) ? i.stationId : null })),
  );
  const stationRows: StationRow[] = kitchen.stations.map((st) => ({ id: st.id, name: st.name, slaMinutes: st.slaMinutes, printOnOutage: st.printOnOutage, sortOrder: st.sortOrder, itemCount: routing.filter((r) => r.stationId === st.id).length }));

  // Refills at this store, for "refill_not_here" and the window's ticked-but-blocked marks.
  const refills = new Map<string, RefillHere>();
  for (const i of sells.items) {
    if (i.itemType === 'refill') refills.set(i.itemId, { name: i.name, on: i.on, hasStation: stationOf(i.itemId) !== null });
  }
  const refillChoices: RefillChoice[] = catalog.items
    .filter((i) => i.itemType === 'refill' && i.status === 'active')
    .sort(compareMenuOrder)
    .map((i) => {
      const here = refills.get(i.id);
      let blockedHere: string | null = null;
      let blockedKind: HiddenRefill['kind'] | null = null;
      if (!here || !here.on) {
        blockedHere = `Not on at ${store.name}`;
        blockedKind = 'off';
      } else if (!here.hasStation) {
        blockedHere = `No station at ${store.name}`;
        blockedKind = 'no_station';
      }
      return { id: i.id, name: i.name, isSide: i.refillIsSide, sortOrder: i.sortOrder, blockedHere, blockedKind };
    });
  const flavourGroup = await menuRepo.getFlavoursGroup(tx, actor.orgId);
  const flavourChoices: FlavourChoice[] = flavourGroup
    ? catalog.optionValues
        .filter((v) => v.optionGroupId === flavourGroup.id && v.status === 'active')
        .sort(compareMenuOrder)
        .map((v) => ({ id: v.id, name: v.name }))
    : [];
  const activeRefill = new Set(catalog.items.filter((i) => i.itemType === 'refill' && i.status === 'active').map((i) => i.id));
  const willSeeItems = catalog.items.filter((i) => i.itemType === 'refill').map((i) => ({ id: i.id, name: i.name, sortOrder: i.sortOrder, refillIsSide: i.refillIsSide }));

  const baseRow = (i: SellsItem): Omit<SetupRow, 'refillItemIds' | 'flavoursTicked'> => ({
    itemId: i.itemId,
    itemType: i.itemType,
    on: i.on,
    onStoreChannel: i.variants.some((v) => v.on && !v.onlineOnly),
    hasStation: stationOf(i.itemId) !== null,
    missingRule: missingRule.get(i.itemId) ?? false,
    categoryRetired: retiredCategory.has(catalogItem.get(i.itemId)?.categoryId ?? ''),
    hoursWithoutPrice: [],
  });
  const ctx = { storeId: store.id, storeName: store.name, refills };

  const packages: PackageRow[] = [];
  for (const i of sells.items.filter((x) => x.itemType === 'package')) {
    const main = first(i.variants);
    if (!main) continue;
    const slots = main.formSlots;
    const hoursWithoutPrice = main.on && sells.hasDayparts ? slots.filter((s) => s.amount === null).map((s) => s.daypartName ?? 'All day') : [];
    // ACTIVE refills only: a retired refill (its link or the item) is not on the tablet and not in any count.
    const refillItemIds = catalog.packageRefills.filter((r) => r.packageVariantId === main.variantId && r.status === 'active' && activeRefill.has(r.refillItemId)).map((r) => r.refillItemId);
    const choiceOf = new Map(refillChoices.map((c) => [c.id, c]));
    const hidden: HiddenRefill[] = refillItemIds.flatMap((id) => {
      const c = choiceOf.get(id);
      return c?.blockedKind ? [{ name: c.name, kind: c.blockedKind }] : [];
    });
    const servable = refillItemIds.filter((id) => choiceOf.get(id)?.blockedKind === null);
    const flav = await allowedFlavoursOf(tx, actor.orgId, { variantId: main.variantId });
    const itemFlav = flav.linked ? flav : await allowedFlavoursOf(tx, actor.orgId, { menuItemId: i.itemId });
    // A link with NO value rows means every flavour (project.ts): it is linked, not "none".
    const flavoursEvery = itemFlav.linked && itemFlav.optionValueIds.length === 0;
    const flavourIds = flavoursEvery ? flavourChoices.map((f) => f.id) : itemFlav.optionValueIds;
    const row: SetupRow = { ...baseRow(i), refillItemIds, flavoursTicked: itemFlav.linked ? Math.max(1, flavourIds.length) : 0, hoursWithoutPrice };
    const problems = needsSetup(row, ctx);
    const structural = main.on ? main.dayparted : sells.hasDayparts;
    packages.push({
      itemId: i.itemId,
      name: i.name,
      sortOrder: catalogItem.get(i.itemId)?.sortOrder ?? 0,
      variantIds: i.variants.map((v) => v.variantId),
      variantId: main.variantId,
      on: i.on,
      onStoreChannel: row.onStoreChannel,
      mayFlip: canPrice && (canPair || !structural),
      isBundle: slots.some((s) => s.bundleHeads !== null),
      slots,
      allSlotsPriced: slots.every((s) => s.amount !== null),
      hoursText: slots.map((s) => s.daypartName ?? 'All day').join(', '),
      stationId: stationOf(i.itemId),
      refillItemIds,
      flavourIds,
      flavoursEvery,
      flavourMin: itemFlav.min,
      flavourMax: itemFlav.max,
      problems,
      status: rowStatus(i.on, problems),
      willSee: customersWillSee({ refillItemIds: servable }, willSeeItems),
      hidden,
      online: onlineViewOf(offers, main.variantId, slots),
    });
  }

  // Counts for the other tabs (their screens arrive in later slices): the same two rules, applied to their rows.
  const others = (type: SellsItem['itemType']) =>
    sells.items
      .filter((i) => i.itemType === type)
      .map((i) => {
        const hoursWithoutPrice = i.on && sells.hasDayparts && type !== 'refill' ? (first(i.variants)?.formSlots ?? []).filter((s) => s.amount === null).map((s) => s.daypartName ?? 'All day') : [];
        return { on: i.on, problems: needsSetup({ ...baseRow(i), refillItemIds: [], flavoursTicked: 0, hoursWithoutPrice }, ctx) };
      });
  const packagesOf = new Map<string, Set<string>>();
  for (const r of catalog.packageRefills) {
    if (r.status !== 'active') continue;
    const variant = catalog.variants.find((v) => v.id === r.packageVariantId);
    if (!variant) continue;
    const set = packagesOf.get(r.refillItemId) ?? new Set<string>();
    set.add(variant.menuItemId);
    packagesOf.set(r.refillItemId, set);
  }
  const refillRowsFull: RefillRow[] = [];
  for (const i of sells.items.filter((x) => x.itemType === 'refill')) {
    const main = first(i.variants);
    const meta = catalogItem.get(i.itemId);
    if (!main || !meta || meta.status !== 'active') continue;
    const flav = meta.refillIsSide ? { linked: false, optionValueIds: [] as string[] } : await allowedFlavoursOf(tx, actor.orgId, { menuItemId: i.itemId });
    const row: SetupRow = { ...baseRow(i), refillItemIds: [], flavoursTicked: flav.linked ? Math.max(1, flav.optionValueIds.length) : 0, refillIsSide: meta.refillIsSide, hoursWithoutPrice: [] };
    const problems = needsSetup(row, ctx);
    refillRowsFull.push({
      itemId: i.itemId,
      name: i.name,
      sortOrder: meta.sortOrder,
      isSide: meta.refillIsSide,
      variantId: main.variantId,
      on: i.on,
      stationId: stationOf(i.itemId),
      flavourIds: flav.optionValueIds,
      flavoursLinked: flav.linked,
      packageCount: packagesOf.get(i.itemId)?.size ?? 0,
      problems,
      status: rowStatus(i.on, problems),
    });
  }
  refillRowsFull.sort((a, b) => compareMenuOrder({ sortOrder: a.sortOrder, name: a.name, id: a.itemId }, { sortOrder: b.sortOrder, name: b.name, id: b.itemId }));
  const refillRows = refillRowsFull.map((r) => ({ on: r.on, problems: r.problems }));
  const itemsData = await loadItems({ tx, orgId: actor.orgId, store, sells, catalog, stationOf, missingRule, retiredCategory, offers, ctx, canPair, canPrice, canSeeWho: canKitchen });
  const itemRows = itemsData.items.map((r) => ({ on: r.on, problems: r.problems }));
  const flavourData = await loadFlavours(tx, actor.orgId, store, catalog, new Set(packages.filter((p) => p.on).map((p) => p.itemId)));
  const packageRows = packages.map((p) => ({ on: p.on, problems: p.problems }));

  return {
    storeId: store.id,
    storeName: store.name,
    hasDayparts: sells.hasDayparts,
    stations: kitchen.stations.map((s) => ({ id: s.id, name: s.name })),
    canPrice,
    canPair,
    canKitchen,
    canManage,
    canSell,
    saleStock,
    canManageStores,
    otherStores: stores.filter((x) => x.id !== store.id),
    packages,
    refills: refillRowsFull,
    refillChoices,
    flavourChoices,
    items: itemsData.items,
    itemCategories: itemsData.categories,
    itemsLeftOut: itemsData.leftOut,
    flavours: flavourData.rows,
    flavourGroupId: flavourData.groupId,
    hourRows,
    retiredHours,
    stationRows,
    routing,
    counts: { packages: packages.length, refills: refillRows.length, flavours: flavourChoices.length, items: itemRows.length, hours: hourRows.length, kitchen: stationRows.length, categories: catalog.categories.filter((c) => c.status === 'active' && !builtInCategoryKind(c.name)).length },
    setupCounts: { packages: needsSetupCount(packageRows), refills: needsSetupCount(refillRows), flavours: flavourData.rows.filter((f) => f.setupWords !== null).length, items: needsSetupCount(itemRows), hours: 0, kitchen: routing.filter((r) => r.stationId === null).length, categories: 0 },
  };
}
