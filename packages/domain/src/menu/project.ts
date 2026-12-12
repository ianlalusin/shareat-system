/**
 * T-401 S3 - the store-menu projection (pure). docs/tasks/401-erp-menu-catalog-master.md "S3 projection types".
 *
 * PURE and carrier-neutral (I14): no database, no clock, no Firestore, no network. It takes a plain snapshot and returns the menu
 * plus its content hash. Money is never computed here: every price comes from `resolveOfferPrice`.
 */
import { createHash } from 'node:crypto';
import { internalFault } from '../shared/refusal-leaf';
import { resolveOfferPrice, type ResolvableOffer } from './resolve-price';
import { compareMenuOrder, compareVariantOrder } from './order';
import { routedItemIds } from './routed-items';

type Status = 'active' | 'retired';
type Channel = 'store' | 'online';
type ItemType = 'a_la_carte' | 'package' | 'refill';

export interface MenuSnapshot {
  readonly categories: readonly { id: string; name: string; parentId: string | null; sortOrder: number; status: Status }[];
  readonly items: readonly {
    id: string; categoryId: string; name: string; description: string | null; itemType: ItemType;
    soldALaCarte: boolean; soldInPackageSession: boolean; dinerOrderable: boolean; sortOrder: number; status: Status;
    /** T-670: a refill item that is a side (keeps a quantity). Absent = false. */
    refillIsSide?: boolean;
  }[];
  readonly variants: readonly { id: string; menuItemId: string; label: string | null; isDefault: boolean; sortOrder: number; status: Status }[];
  readonly optionGroups: readonly { id: string; name: string; selectionMode: 'single' | 'multi'; minSelections: number; maxSelections: number; status: Status }[];
  readonly optionValues: readonly { id: string; optionGroupId: string; name: string; sortOrder: number; status: Status }[];
  readonly optionGroupLinks: readonly { id: string; optionGroupId: string; menuItemId: string | null; variantId: string | null; sortOrder: number; status: Status; /** T-653: this link's own min / max (null or absent = the group's). */ minSelections?: number | null; maxSelections?: number | null }[];
  /** T-653: the flavours a link is limited to. A link with NO rows allows every active value of its group. Absent = no link is limited. */
  readonly optionLinkValues?: readonly { linkId: string; optionValueId: string }[];
  readonly packageRefills: readonly { packageVariantId: string; refillItemId: string; status: Status }[];
  readonly stores: readonly StoreOffersAt[];
  /** T-508 R4/R11: live station rows of every store in `stores` (names and SLA are read here, never copied onto an item). */
  readonly stations: readonly { id: string; storeId: string; name: string; slaMinutes: number; printOnOutage: boolean; sortOrder: number; status: Status }[];
  /** T-508 R2/R5: one route per menu item per store. */
  readonly routes: readonly { storeId: string; menuItemId: string; stationId: string }[];
}

type OfferRow = ResolvableOffer & { variantId: string; channel: Channel; effectiveFrom: Date };

export interface StoreOffersAt {
  readonly storeId: string;
  /** The instant offersInForce / optionOffersInForce were read at. */
  readonly at: Date;
  readonly offers: readonly OfferRow[];
  readonly optionOffers: readonly { optionValueId: string; channel: Channel; priceDelta: string }[];
  /** effective_from of every offer and option-offer row of this store later than `at`, both channels. */
  readonly upcoming: readonly Date[];
  /** T-510 S4: variants with live dayparted offers whose window is closed now. `availableFrom` is the store-local 'HH:MM' it opens (no date, so the hash stays stable). */
  readonly notOfferedNow?: readonly { variantId: string; channel: Channel; availableFrom: string | null }[];
  /** T-510 S4: the next daypart opening or closing (only windows live offers use); folded into `nextChangeAt`. */
  readonly nextDaypartBoundary?: Date | null;
  /**
   * T-510 S4b: the store zone and the windows `slots` use (only these go on the wire). The two fields below are present only when the store has
   * live dayparted offers; without them the menu and its hash are exactly what they were before S4b.
   */
  readonly hours?: { readonly timeZone: string; readonly dayparts: readonly { id: string; days: readonly number[]; start: string; end: string }[] };
  /** T-510 S4b: the standing (not withdrawn) dayparted rows, any channel, at any time of day. Online rows carry the slot-matched `basis`. */
  readonly slots?: readonly (OfferRow & { daypartId: string })[];
}

export type MenuNotOfferedReason = 'no_offer' | 'withdrawn' | 'no_basis' | 'rule_below_zero' | 'outside_hours';
export type ChannelOffer =
  | { orderable: true; amount: string | null; bundleHeads: number | null; extraHeadAmount: string | null }
  | { orderable: false; notOffered: Exclude<MenuNotOfferedReason, 'outside_hours'> }
  | { orderable: false; notOffered: 'outside_hours'; availableFrom: string | null };
export type ChannelDelta = { orderable: true; priceDelta: string } | { orderable: false; notOffered: 'no_offer' };

export interface ProjectedStation { id: string; name: string; slaMinutes: number; printOnOutage: boolean }
/** R5: an item offered in the store channel here but routed to no station: left out of `items`, listed so the ERP can show it. */
export interface NotOnPosItem { itemId: string; name: string; reason: 'no_station' }
export interface ProjectedDaypart { id: string; days: number[]; start: string; end: string }
/** T-510 S4b: one daypart's priced offer of a variant, whatever the time. The tablet picks the slot whose window holds its own clock. */
export interface ProjectedSlot { daypartId: string; store: ChannelOffer; online: ChannelOffer }
export interface StoreMenuV2 {
  schemaVersion: 2; storeId: string; stations: ProjectedStation[]; categories: ProjectedCategory[]; items: ProjectedItem[]; notOnPos: NotOnPosItem[];
  /** T-510 S4b: only when some variant here has `slots`. Windows are store-local wall clock in `timeZone`. */
  hours?: { timeZone: string; dayparts: ProjectedDaypart[] };
}
export interface ProjectedCategory { id: string; name: string; parentId: string | null; sortOrder: number }
export interface ProjectedItem {
  id: string; categoryId: string; name: string; description: string | null; itemType: ItemType;
  soldALaCarte: boolean; soldInPackageSession: boolean; dinerOrderable: boolean; sortOrder: number; variants: ProjectedVariant[];
  /** T-670: a refill item that is a side (rice, cheese): keeps a quantity. A meat refill is always 1. Present only when true. */
  refillIsSide?: boolean;
  /** The station that cooks it (R2). Null only for an item with no store-channel offer (online only), which R5 does not touch. */
  stationId: string | null;
}
export interface ProjectedVariant {
  id: string; label: string | null; isDefault: boolean; sortOrder: number;
  channels: { store: ChannelOffer; online: ChannelOffer }; optionGroups: ProjectedOptionGroup[]; refillItemIds: string[];
  /** T-510 S4b: present only for a variant with standing dayparted offers. `channels` is still "live now". */
  slots?: ProjectedSlot[];
}
export interface ProjectedOptionGroup {
  id: string; name: string; selectionMode: 'single' | 'multi'; minSelections: number; maxSelections: number;
  values: { id: string; name: string; sortOrder: number; channels: { store: ChannelDelta; online: ChannelDelta } }[];
}
export interface ProjectedStoreMenu { menu: StoreMenuV2; contentHash: string; nextChangeAt: string | null }

/** UTF-16 code unit comparison, never localeCompare. */
const cmp = (a: string, b: string): number => (a === b ? 0 : [a, b].sort()[0] === a ? -1 : 1); // default sort = UTF-16 code units, no relational operator
const cmpNum = (a: number, b: number): number => a - b;
const key = (id: string, channel: Channel): string => `${id}|${channel}`;

/** Object keys sorted by code unit at every depth, no whitespace, undefined never emitted. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort(cmp);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

function channelOffer(row: OfferRow | undefined): ChannelOffer {
  if (!row) return { orderable: false, notOffered: 'no_offer' };
  const r = resolveOfferPrice(row);
  if ('notOffered' in r) return { orderable: false, notOffered: r.notOffered };
  return { orderable: true, amount: r.amount, bundleHeads: r.bundleHeads, extraHeadAmount: r.extraHeadAmount };
}

function channelDelta(delta: string | undefined): ChannelDelta {
  return delta === undefined ? { orderable: false, notOffered: 'no_offer' } : { orderable: true, priceDelta: delta };
}

/**
 * `showWithdrawnStore` is for the POS tablet only (T-527b, row 307): a variant whose STORE offer is withdrawn (sold out) is kept in `items` with
 * `channels.store = { orderable: false, notOffered: 'withdrawn' }` so the picker can show it greyed. Off by default: the server's own pricing,
 * the terminal feed and every content hash stay exactly what they were.
 */
export function projectStoreMenu(snapshot: MenuSnapshot, storeId: string, at: Date, opts: { showWithdrawnStore?: boolean } = {}): ProjectedStoreMenu {
  const entry = snapshot.stores.find((s) => s.storeId === storeId);
  if (!entry) throw internalFault(`projectStoreMenu: store ${storeId} is not in the snapshot`);
  if (entry.at.getTime() !== at.getTime()) {
    throw internalFault('projectStoreMenu: `at` differs from the instant the offers were read at');
  }

  const offerAt = new Map<string, OfferRow>();
  for (const o of entry.offers) offerAt.set(key(o.variantId, o.channel), o);
  const optAt = new Map<string, string>();
  for (const o of entry.optionOffers) optAt.set(key(o.optionValueId, o.channel), o.priceDelta);

  // T-510 S4: a variant whose daypart window is closed now has no offer row but still appears, saying when it opens.
  const closedFrom = new Map<string, string | null>();
  for (const n of entry.notOfferedNow ?? []) closedFrom.set(key(n.variantId, n.channel), n.availableFrom);
  const channelFor = (variantId: string, channel: Channel): ChannelOffer => {
    const k = key(variantId, channel);
    const row = offerAt.get(k);
    return !row && closedFrom.has(k) ? { orderable: false, notOffered: 'outside_hours', availableFrom: closedFrom.get(k)! } : channelOffer(row);
  };
  // T-510 S4b: standing dayparted rows per variant and daypart.
  const slotRows = new Map<string, Map<string, { store?: OfferRow; online?: OfferRow }>>();
  for (const r of entry.slots ?? []) {
    const byDaypart = slotRows.get(r.variantId) ?? new Map<string, { store?: OfferRow; online?: OfferRow }>();
    byDaypart.set(r.daypartId, { ...byDaypart.get(r.daypartId), [r.channel]: r });
    slotRows.set(r.variantId, byDaypart);
  }
  const usedDaypartIds = new Set<string>();
  const slotsOf = (variantId: string): ProjectedSlot[] | undefined => {
    const byDaypart = slotRows.get(variantId);
    if (!byDaypart) return undefined;
    return [...byDaypart.keys()].sort(cmp).map((daypartId) => {
      usedDaypartIds.add(daypartId);
      const s = byDaypart.get(daypartId)!;
      return { daypartId, store: channelOffer(s.store), online: channelOffer(s.online) };
    });
  };

  const shows = (c: ChannelOffer): boolean => c.orderable || c.notOffered === 'outside_hours';
  const showsStore = (c: ChannelOffer): boolean => shows(c) || (opts.showWithdrawnStore === true && !c.orderable && c.notOffered === 'withdrawn');

  const itemById = new Map(snapshot.items.map((i) => [i.id, i]));
  const groupById = new Map(snapshot.optionGroups.map((g) => [g.id, g]));
  const activeLinks = snapshot.optionGroupLinks.filter((l) => l.status === 'active');
  // T-653: a link with rows allows only those values; a link with none allows them all (today's behaviour).
  const allowedByLink = new Map<string, Set<string>>();
  for (const r of snapshot.optionLinkValues ?? []) {
    const set = allowedByLink.get(r.linkId) ?? new Set<string>();
    set.add(r.optionValueId);
    allowedByLink.set(r.linkId, set);
  }

  // Which variants appear: active, item active, orderable on at least one channel.
  const appearing = new Map<string, { variant: MenuSnapshot['variants'][number]; channels: { store: ChannelOffer; online: ChannelOffer } }>();
  for (const v of snapshot.variants) {
    const item = itemById.get(v.menuItemId);
    if (v.status !== 'active' || !item || item.status !== 'active') continue;
    const channels = {
      store: channelFor(v.id, 'store'),
      online: channelFor(v.id, 'online'),
    };
    if (!showsStore(channels.store) && !shows(channels.online)) continue;
    appearing.set(v.id, { variant: v, channels });
  }
  const appearingItemIds = new Set<string>();
  const storeOfferedItemIds = new Set<string>();
  for (const { variant, channels } of appearing.values()) {
    appearingItemIds.add(variant.menuItemId);
    if (shows(channels.store)) storeOfferedItemIds.add(variant.menuItemId);
  }

  // R4: station rows are read live, active only. R5: a store-offered item with no route to one of them is not on the POS.
  const stationRows = snapshot.stations.filter((s) => s.storeId === storeId && s.status === 'active');
  const stations: ProjectedStation[] = [...stationRows]
    .sort(compareMenuOrder)
    .map((s) => ({ id: s.id, name: s.name, slaMinutes: s.slaMinutes, printOnOutage: s.printOnOutage }));
  const activeStationIds = new Set(stationRows.map((s) => s.id));
  const stationOf = new Map<string, string>();
  for (const r of snapshot.routes) if (r.storeId === storeId && activeStationIds.has(r.stationId)) stationOf.set(r.menuItemId, r.stationId);
  const routed = routedItemIds(activeStationIds, snapshot.routes.filter((r) => r.storeId === storeId)); // T-702: the one shared definition
  const activeCategoryIds = new Set(snapshot.categories.filter((c) => c.status === 'active').map((c) => c.id));
  const notOnPos: NotOnPosItem[] = [];
  for (const id of storeOfferedItemIds) {
    if (routed.has(id)) continue;
    appearingItemIds.delete(id);
    const item = itemById.get(id)!;
    if (activeCategoryIds.has(item.categoryId)) notOnPos.push({ itemId: id, name: item.name, reason: 'no_station' });
  }
  notOnPos.sort((a, b) => cmp(a.name, b.name) || cmp(a.itemId, b.itemId));

  // Package -> refill rows (I10): only refill items that appear; empty never means all.
  const refillsOf = new Map<string, string[]>();
  for (const r of snapshot.packageRefills) {
    if (r.status !== 'active' || !appearingItemIds.has(r.refillItemId)) continue;
    const list = refillsOf.get(r.packageVariantId) ?? [];
    list.push(r.refillItemId);
    refillsOf.set(r.packageVariantId, list);
  }

  // I9: a variant's own active links replace its item's links; never the union.
  const groupsFor = (variantId: string, itemId: string, isSide: boolean): ProjectedOptionGroup[] => {
    // T-672 S3: a side refill (rice) has no flavours; a stale link left from when it was a meat must never make the tablet ask.
    if (isSide) return [];
    const own = activeLinks.filter((l) => l.variantId === variantId);
    const links = own.length > 0 ? own : activeLinks.filter((l) => l.menuItemId === itemId && l.variantId === null);
    const nameOf = (id: string): string => groupById.get(id)?.name ?? '';
    const ordered = [...links].sort(
      (a, b) => cmpNum(a.sortOrder, b.sortOrder) || cmp(nameOf(a.optionGroupId), nameOf(b.optionGroupId)) || cmp(a.optionGroupId, b.optionGroupId),
    );
    const seen = new Set<string>();
    const out: ProjectedOptionGroup[] = [];
    for (const l of ordered) {
      const g = groupById.get(l.optionGroupId);
      if (!g || g.status !== 'active' || seen.has(g.id)) continue;
      seen.add(g.id);
      const only = allowedByLink.get(l.id);
      const values = snapshot.optionValues
        .filter((ov) => ov.optionGroupId === g.id && ov.status === 'active' && (only === undefined || only.has(ov.id)))
        .map((ov) => ({
          id: ov.id,
          name: ov.name,
          sortOrder: ov.sortOrder,
          channels: {
            store: channelDelta(optAt.get(key(ov.id, 'store'))),
            online: channelDelta(optAt.get(key(ov.id, 'online'))),
          },
        }))
        .filter((v) => v.channels.store.orderable || v.channels.online.orderable)
        .sort(compareMenuOrder);
      // T-653: the link's own min / max win over the group's (a package picks 1 to 3, a refill exactly 1).
      out.push({ id: g.id, name: g.name, selectionMode: g.selectionMode, minSelections: l.minSelections ?? g.minSelections, maxSelections: l.maxSelections ?? g.maxSelections, values });
    }
    return out;
  };

  const items: ProjectedItem[] = snapshot.items
    .filter((i) => appearingItemIds.has(i.id) && snapshot.categories.some((c) => c.id === i.categoryId && c.status === 'active'))
    .map((i) => {
      const variants: ProjectedVariant[] = [...appearing.values()]
        .filter(({ variant }) => variant.menuItemId === i.id)
        .map(({ variant: v, channels }) => {
          const slots = slotsOf(v.id);
          return {
            id: v.id,
            label: v.label,
            isDefault: v.isDefault,
            sortOrder: v.sortOrder,
            channels,
            optionGroups: groupsFor(v.id, i.id, i.itemType === 'refill' && i.refillIsSide === true),
            refillItemIds: i.itemType === 'package' ? [...(refillsOf.get(v.id) ?? [])].sort(cmp) : [],
            ...(slots ? { slots } : {}),
          };
        })
        .sort(compareVariantOrder);
      return {
        id: i.id,
        categoryId: i.categoryId,
        name: i.name,
        description: i.description,
        itemType: i.itemType,
        soldALaCarte: i.soldALaCarte,
        soldInPackageSession: i.soldInPackageSession,
        dinerOrderable: i.dinerOrderable,
        sortOrder: i.sortOrder,
        ...(i.refillIsSide ? { refillIsSide: true } : {}),
        variants,
        stationId: stationOf.get(i.id) ?? null,
      };
    })
    .sort(compareMenuOrder);

  // A category appears iff it holds an appearing item or parents (at any depth) an appearing category.
  const catById = new Map(snapshot.categories.map((c) => [c.id, c]));
  const catAppears = new Set<string>();
  for (const i of items) {
    const guard = new Set<string>();
    let id: string | null = i.categoryId;
    while (id !== null && !guard.has(id)) {
      guard.add(id);
      const c = catById.get(id);
      if (!c) break;
      catAppears.add(c.id);
      id = c.parentId;
    }
  }
  const flat: ProjectedCategory[] = snapshot.categories
    .filter((c) => c.status === 'active' && catAppears.has(c.id))
    .map((c) => ({ id: c.id, name: c.name, parentId: c.parentId, sortOrder: c.sortOrder }))
    .sort(compareMenuOrder);
  // Tree order: parents before children, siblings by (sortOrder, name, id); a category whose parent is absent is a root.
  const flatIds = new Set(flat.map((c) => c.id));
  const kids = new Map<string | null, ProjectedCategory[]>();
  for (const c of flat) {
    const k = c.parentId !== null && flatIds.has(c.parentId) && c.parentId !== c.id ? c.parentId : null;
    kids.set(k, [...(kids.get(k) ?? []), c]);
  }
  const categories: ProjectedCategory[] = [];
  const placed = new Set<string>();
  const walk = (parent: string | null): void => {
    for (const c of kids.get(parent) ?? []) {
      if (placed.has(c.id)) continue;
      placed.add(c.id);
      categories.push(c);
      walk(c.id);
    }
  };
  walk(null);
  for (const c of flat) if (!placed.has(c.id)) categories.push(c); // cycle guard

  // S4b: `slotsOf` ran for every variant that survived into `items`, so `usedDaypartIds` is exactly the windows the wire slots name.
  const hoursWindows: ProjectedDaypart[] = (entry.hours?.dayparts ?? [])
    .filter((d) => usedDaypartIds.has(d.id))
    .map((d) => ({ id: d.id, days: [...d.days].sort(cmpNum), start: d.start, end: d.end }))
    .sort((a, b) => cmp(a.id, b.id));
  const menu: StoreMenuV2 = {
    schemaVersion: 2, storeId, stations, categories, items, notOnPos,
    ...(entry.hours && hoursWindows.length > 0 ? { hours: { timeZone: entry.hours.timeZone, dayparts: hoursWindows } } : {}),
  };
  const contentHash = createHash('sha256').update(canonicalJson(menu), 'utf8').digest('hex');

  let next: number | null = null;
  for (const d of [...entry.upcoming, ...(entry.nextDaypartBoundary ? [entry.nextDaypartBoundary] : [])]) {
    const t = d.getTime();
    if (t > at.getTime() && (next === null || t < next)) next = t;
  }
  return { menu, contentHash, nextChangeAt: next === null ? null : new Date(next).toISOString() };
}
