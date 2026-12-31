/**
 * T-672 S4 - what the Flavours and À la carte & add-ons tabs draw for ONE store. A plain read that composes what the one-page loader already holds (`loadStoreSells`, the
 * catalogue, the kitchen routes) with the four things only these tabs need: the stock link's "Sold à la carte" answer per store (`itemsRepo.sellabilityAt`), stock on hand
 * (`stockLedgerRepo.onHandByItemInStore`), today's sold-out marks, and the online rows (`menuRepo.offersInForce`). No authorization here: the page gates the store and
 * every write is gated again in the domain.
 */
import { itemsRepo, listPricingRulesForStore, menuRepo, soldOutRepo, stockLedgerRepo, variantCostsFor, type Tx } from '@shareat/db';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { counterPriceOf, isSoldOut, loadOffPrices, resolveItemPricing, sizeFollowsMain, sizeLinkInput, soldOutToday, type SellsItem, type StoreSells } from '@shareat/domain';
import { describeOnlineRule } from '@shareat/domain/menu/online-price-rule';
import { compareMenuOrder } from '@shareat/domain/menu/order';
import { flavourSetupWords, listScope, type StockSellability } from './items-helpers';
import { onlineViewOf, type OfferRow, type OnlineView } from './online-data';
import { byHourOrBundle, costWords, isBundle, onlineView, peso, storeView, type PriceView } from './row-price';
import { needsSetup, noMenuRowProblems, rowStatus, type RowStatus, type SetupContext, type SetupProblem, type SetupRow } from './setup-helpers';

type Catalog = Awaited<ReturnType<typeof menuRepo.catalogOfOrg>>;

export interface ItemRow {
  /** The variant: a row is one thing a guest can order (a size of a dish is its own row). */
  key: string;
  itemId: string;
  variantId: string;
  name: string;
  /** The item’s own name, without a size label: what /prices is searched by. */
  itemName: string;
  categoryId: string;
  categoryName: string;
  on: boolean;
  slots: SellsItem['variants'][number]['formSlots'];
  /** First store price (first menu hour); null = none here. */
  storePrice: string | null;
  online: OnlineView;
  /** T-794: on sale at the counter now. */
  storeLive: boolean;
  /** T-794: what the two price columns draw. */
  price: { store: PriceView; online: PriceView };
  /** On hand at this store in the stock item's base unit; null = not tracked (a recipe dish, or never counted). */
  onHand: string | null;
  /** The stock item's base unit ("kg", "pcs"): the number above is in it. Null when stock is not tracked. */
  onHandUnit: string | null;
  stationId: string | null;
  soldOut: boolean;
  /** T-673 S3: WHY it is sold out. 'auto' = the system marked it at zero stock; otherwise a person did, with their name and the time. Null when not sold out. */
  soldOutWhy: { auto: boolean; by: string; at: string } | null;
  /** The sold-out mark's size: set only when the dish has several sizes, so marking one size never greys another. */
  soldOutVariantId: string | null;
  /** Prices are a super admin's at a store that prices by menu hours: the cell says so. */
  mayFlip: boolean;
  /** T-696 R5: the stock item is not sold à la carte at this store. The default list hides it; the "Not sold here" chip shows it. */
  notSoldHere: boolean;
  /**
   * T-696 R4: a "Not on the menu yet" row: a stock item ticked à la carte here that no variant depletes. There is NO menu item behind it (`itemId` is the STOCK item's id, `variantId`
   * is ''), so every control keyed by a variant must skip it. `canAdd` = the viewer holds `set_menu_price` here (the domain checks again).
   */
  virtual: { stockItemId: string; code: string | null; canAdd: boolean } | null;
  problems: SetupProblem[];
  status: RowStatus;
}

export interface FlavourRow {
  id: string;
  name: string;
  sortOrder: number;
  on: boolean;
  /** Signed 2-decimal text when on here. */
  priceDelta: string | null;
  refills: number;
  packages: number;
  /** Words naming the fix when a package that is on here ticks a flavour that is off here; null when fine. */
  setupWords: string | null;
}

export interface ItemsData {
  items: ItemRow[];
  categories: { id: string; name: string }[];
  /** À la carte ITEMS left off the list on purpose (wholesale-only, no stock link at all, or off and not sold here), so the page can say so. */
  leftOut: number;
}

export interface ItemsInput {
  tx: Tx;
  orgId: string;
  store: { id: string; name: string };
  sells: StoreSells;
  catalog: Catalog;
  stationOf: (itemId: string) => string | null;
  missingRule: ReadonlyMap<string, boolean>;
  retiredCategory: ReadonlySet<string>;
  offers: readonly OfferRow[];
  ctx: SetupContext;
  canPair: boolean;
  canPrice: boolean;
  /** manage_store_settings at this store: only they see WHO marked an item sold out. */
  canSeeWho?: boolean;
}

export async function loadItems(i: ItemsInput): Promise<ItemsData> {
  const { tx, orgId, store, sells, catalog } = i;
  const alacarte = sells.items.filter((x) => x.itemType === 'a_la_carte');
  const variantIds = alacarte.flatMap((x) => x.variants.map((v) => v.variantId));
  const rules = await menuRepo.rulesInForce(tx, orgId, variantIds);
  const { marks, businessDate } = await soldOutToday(tx, orgId, store.id);
  const whyMarks = await soldOutRepo.activeWhy(tx, orgId, store.id, businessDate);
  const catalogItem = new Map(catalog.items.map((c) => [c.id, c]));
  const categoryName = new Map(sells.categories.map((c) => [c.id, c.name]));
  // Two batched reads for every stock item a "direct" rule links to (was one query per dish).
  const directItemIds = [...new Set([...rules.values()].filter((r) => r.mode === 'direct' && r.itemId).map((r) => r.itemId as string))];
  const sellability = await itemsRepo.sellabilityAtMany(tx, orgId, directItemIds, store.id);
  const onHandOf = await stockLedgerRepo.onHandByItemsInStore(tx, store.id, directItemIds);
  const stockSellability = (itemId: string): StockSellability | null => {
    const r = sellability.get(itemId);
    return r ? { sellableRetail: r.sellableRetail, sellableWholesale: r.sellableWholesale } : null;
  };

  const storeRules = await listPricingRulesForStore(tx, orgId, store.id, variantIds);
  const offPrices = await loadOffPrices(tx, orgId, store.id, variantIds);
  const lastLive = new Map((await menuRepo.lastLiveOffers(tx, store.id, variantIds)).map((r) => [`${r.variantId}|${r.channel}`, r]));
  const waiting = await menuRepo.scheduledOffers(tx, store.id, variantIds);
  const costs = await variantCostsFor(tx, orgId, variantIds.filter((id) => storeRules.get(id)?.activeSource === 'cost_rule'));
  const defaultVariantOf = new Map(catalog.variants.filter((v) => v.isDefault).map((v) => [v.menuItemId, v.id]));
  const isDefault = new Set(defaultVariantOf.values());

  const scheduledWords = (variantId: string, channel: 'store' | 'online'): string | null => {
    const r = waiting.find((w) => w.variantId === variantId && w.channel === channel);
    if (!r) return null;
    const what = r.amount !== null ? peso(r.amount) : describeOnlineRule({ ...r, withdrawn: false });
    return `${what} from ${formatBusinessDateTime(r.effectiveFrom, { month: 'short', day: 'numeric' })}`;
  };

  const pricesOf = (itemId: string, v: SellsItem['variants'][number], online: OnlineView): ItemRow['price'] => {
    const id = v.variantId;
    const live = i.offers.filter((o) => o.variantId === id && o.channel === 'store' && !o.withdrawn).map((o) => ({ ...o, daypartName: v.formSlots.find((s) => s.daypartId === o.daypartId)?.daypartName ?? null }));
    const rule = storeRules.get(id);
    const last = lastLive.get(`${id}|store`);
    const lastByHour = last !== undefined && (last.daypartId !== null || last.bundleHeads !== null);
    const main = defaultVariantOf.get(itemId);
    const copiesMain =
      live.length > 0 && !isDefault.has(id) && main !== undefined && sizeFollowsMain(sizeLinkInput(rule, counterPriceOf(i.offers, id)), counterPriceOf(i.offers, main).amount);
    let cost: { words: string; newCost: boolean } | null = null;
    if (rule?.activeSource === 'cost_rule') {
      const priced = resolveItemPricing({
        lastDeliveryCost: costs.get(id)?.cost ?? null,
        manualCost: rule.manualCost,
        costRule: rule.costRuleMode && rule.costRuleValue ? { mode: rule.costRuleMode, value: rule.costRuleValue } : null,
        activeSource: 'cost_rule',
        livePrice: counterPriceOf(i.offers, id).amount,
        manualPrice: null,
      });
      cost = { words: costWords(rule.costRuleMode, rule.costRuleValue), newCost: priced.costChanged };
    }
    const suggestion = v.prefill?.from === 'other_store' && v.formSlots[0]?.amount != null ? { amount: v.formSlots[0].amount, store: v.prefill.storeName ?? '' } : null;
    const off = offPrices.get(id);
    return {
      store: storeView({ live, slots: v.formSlots, offPrice: off?.store ?? null, lastByHour, scheduled: scheduledWords(id, 'store'), cost, copiesMain, suggestion }),
      online: onlineView({
        on: online.kind !== 'none',
        amount: online.amount,
        rule: { words: online.text, own: online.kind === 'own' },
        offPrice: off?.online ?? null,
        scheduled: scheduledWords(id, 'online'),
        counterByHour: byHourOrBundle({ live, slots: v.formSlots, lastByHour }),
        bundle: isBundle(live.length > 0 ? live : v.formSlots),
      }),
    };
  };

  const rows: ItemRow[] = [];
  // Left out is counted in ITEMS (an item with sizes is one item), and only an item with no listed size at all counts.
  const notListed = new Set<string>();
  const listed = new Set<string>();
  for (const it of alacarte) {
    const meta = catalogItem.get(it.itemId);
    if (!meta) continue;
    const many = it.variants.length > 1;
    for (const v of it.variants) {
      const rule = rules.get(v.variantId) ?? null;
      const stock = rule?.mode === 'direct' && rule.itemId ? stockSellability(rule.itemId) : undefined;
      const scope = listScope(rule ? { mode: rule.mode, ...(stock ? { stock } : {}) } : null);
      if (!scope.listed) {
        notListed.add(it.itemId);
        continue;
      }
      listed.add(it.itemId);
      const hoursWithoutPrice = v.on && sells.hasDayparts ? v.formSlots.filter((s) => s.amount === null).map((s) => s.daypartName ?? 'All day') : [];
      const setup: SetupRow = {
        itemId: it.itemId,
        itemType: 'a_la_carte',
        on: v.on,
        onStoreChannel: v.on && !v.onlineOnly,
        hasStation: i.stationOf(it.itemId) !== null,
        missingRule: i.missingRule.get(it.itemId) ?? false,
        categoryRetired: i.retiredCategory.has(meta.categoryId),
        refillItemIds: [],
        flavoursTicked: 0,
        hoursWithoutPrice,
        notSoldHere: scope.notSoldHere && rule?.itemId ? { stockItemId: rule.itemId } : null,
      };
      const problems = needsSetup(setup, i.ctx);
      const onHand = rule?.mode === 'direct' && rule.itemId ? (onHandOf.get(rule.itemId) ?? null) : null;
      const unit = rule?.mode === 'direct' && rule.itemId ? (sellability.get(rule.itemId)?.baseUnit ?? null) : null;
      const structural = v.on ? v.dayparted : v.formSlots.some((s) => s.daypartId !== null);
      const online = onlineViewOf(i.offers, v.variantId, v.formSlots);
      rows.push({
        key: v.variantId,
        itemId: it.itemId,
        variantId: v.variantId,
        name: v.label ? `${it.name} (${v.label})` : it.name,
        itemName: it.name,
        categoryId: it.categoryId,
        categoryName: categoryName.get(it.categoryId) ?? '',
        on: v.on,
        slots: v.formSlots,
        storePrice: v.formSlots[0]?.amount ?? null,
        online,
        storeLive: i.offers.some((o) => o.variantId === v.variantId && o.channel === 'store' && !o.withdrawn),
        price: pricesOf(it.itemId, v, online),
        onHand,
        onHandUnit: unit,
        stationId: i.stationOf(it.itemId),
        soldOut: isSoldOut(marks, it.itemId, v.variantId),
        soldOutWhy: soldOutWhyOf(whyMarks, it.itemId, v.variantId, i.canSeeWho ?? false),
        soldOutVariantId: many ? v.variantId : null,
        mayFlip: i.canPrice && (i.canPair || !structural),
        notSoldHere: scope.notSoldHere,
        virtual: null,
        problems,
        status: rowStatus(v.on, problems),
      });
    }
  }
  rows.sort((a, b) => {
    const ca = sells.categories.findIndex((c) => c.id === a.categoryId);
    const cb = sells.categories.findIndex((c) => c.id === b.categoryId);
    const ma = catalogItem.get(a.itemId);
    const mb = catalogItem.get(b.itemId);
    return ca - cb || (ma && mb ? compareMenuOrder(ma, mb) : 0) || a.name.localeCompare(b.name);
  });
  const leftOut = [...notListed].filter((id) => !listed.has(id)).length;
  // T-696 R4: stock items ticked "Sold à la carte" HERE that no variant depletes yet. The repo read applies the store override and skips services and inactive items.
  const unplaced = await menuRepo.retailItemsWithoutDirectVariant(tx, orgId, store.id);
  const notYet: ItemRow[] = unplaced.map((s) => {
    const problems = noMenuRowProblems();
    return {
      key: `stock:${s.id}`,
      itemId: s.id,
      variantId: '',
      name: s.name,
      itemName: s.name,
      categoryId: '',
      categoryName: '',
      on: false,
      slots: [],
      storePrice: null,
      online: { text: '', amount: null, kind: 'same', figure: '' },
      storeLive: false,
      price: { store: { kind: 'text', text: '', title: null, badge: null }, online: { kind: 'text', text: '', title: null, badge: null } },
      onHand: null,
      onHandUnit: s.baseUnit,
      stationId: null,
      soldOut: false,
      soldOutWhy: null,
      soldOutVariantId: null,
      mayFlip: false,
      notSoldHere: false,
      virtual: { stockItemId: s.id, code: s.code, canAdd: i.canPrice },
      problems,
      status: rowStatus(false, problems),
    };
  });
  return { items: [...notYet, ...rows], categories: sells.categories, leftOut };
}

/** The one flavour list at one store: on/off and price change here, and who uses each. */
export async function loadFlavours(tx: Tx, orgId: string, store: { id: string; name: string }, catalog: Catalog, packagesOnHere: ReadonlySet<string>): Promise<{ groupId: string | null; rows: FlavourRow[] }> {
  const group = await menuRepo.getFlavoursGroup(tx, orgId);
  if (!group) return { groupId: null, rows: [] };
  const values = catalog.optionValues.filter((v) => v.optionGroupId === group.id && v.status === 'active').sort(compareMenuOrder);
  const offers = await menuRepo.optionOffersInForce(tx, store.id, await menuRepo.dbNow(tx));
  const live = new Map(offers.filter((o) => o.channel === 'store').map((o) => [o.optionValueId, o.priceDelta]));
  const itemOfVariant = new Map(catalog.variants.map((v) => [v.id, v.menuItemId]));
  const activeItem = new Map(catalog.items.filter((x) => x.status === 'active').map((x) => [x.id, x]));
  const explicit = new Map<string, Set<string>>();
  for (const r of catalog.optionLinkValues) {
    const s = explicit.get(r.linkId) ?? new Set<string>();
    s.add(r.optionValueId);
    explicit.set(r.linkId, s);
  }
  // Who offers each flavour: an item whose link names it, or whose link names none (that item offers every flavour).
  const refillsOf = new Map<string, Set<string>>();
  const packagesOf = new Map<string, Set<string>>();
  const packagesTicking = new Map<string, Set<string>>();
  for (const link of catalog.optionGroupLinks.filter((l) => l.optionGroupId === group.id)) {
    const itemId = link.menuItemId ?? (link.variantId ? itemOfVariant.get(link.variantId) : undefined);
    const item = itemId ? activeItem.get(itemId) : undefined;
    if (!item || (item.itemType !== 'refill' && item.itemType !== 'package')) continue;
    const named = explicit.get(link.id);
    for (const v of values) {
      if (named && !named.has(v.id)) continue;
      const bucket = item.itemType === 'refill' ? refillsOf : packagesOf;
      const set = bucket.get(v.id) ?? new Set<string>();
      set.add(item.id);
      bucket.set(v.id, set);
      if (item.itemType === 'package' && named && packagesOnHere.has(item.id)) {
        const t = packagesTicking.get(v.id) ?? new Set<string>();
        t.add(item.name);
        packagesTicking.set(v.id, t);
      }
    }
  }
  return {
    groupId: group.id,
    rows: values.map((v) => ({
      id: v.id,
      name: v.name,
      sortOrder: v.sortOrder,
      on: live.has(v.id),
      priceDelta: live.get(v.id) ?? null,
      refills: refillsOf.get(v.id)?.size ?? 0,
      packages: packagesOf.get(v.id)?.size ?? 0,
      setupWords: flavourSetupWords(store.name, live.has(v.id), [...(packagesTicking.get(v.id) ?? [])].sort()),
    })),
  };
}

/** The mark that sold this size out (its own size, else the whole item), as words for the row: who and when, and whether the system did it. A person's mark wins over an automatic one. */
export function soldOutWhyOf(marks: readonly soldOutRepo.SoldOutWhy[], itemId: string, variantId: string, canSeeWho = false): ItemRow['soldOutWhy'] {
  const mine = marks.filter((m) => m.menuItemId === itemId && (m.variantId === null || m.variantId === variantId));
  const m = mine.find((x) => x.reason !== 'auto_stock') ?? mine[0];
  if (!m) return null;
  return { auto: m.reason === 'auto_stock', by: canSeeWho ? m.setByName : 'staff', at: formatBusinessDateTime(m.setAt, { hour: 'numeric', minute: '2-digit' }) };
}
