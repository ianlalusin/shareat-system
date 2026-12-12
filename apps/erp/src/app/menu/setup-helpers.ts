/**
 * T-672 S1 - the two pure rules of the one-page menu. No database, no React: unit tested, and each code has a test that goes red without it.
 *
 *  - `customersWillSee`: what a package's refills look like to a guest (meats, then other refills), in the ARRANGED order (item sortOrder), not id order.
 *  - `needsSetup`: everything that stops an item reaching the tablet at one store, each in plain words with a link that fixes it.
 */
import { compareMenuOrder } from '@shareat/domain/menu/order';

// ---------------------------------------------------------------------------------------------------------------------
// Customers will see
// ---------------------------------------------------------------------------------------------------------------------
export interface WillSeeItem {
  id: string;
  name: string;
  sortOrder: number;
  /** Refills only: a side (rice, cheese) rather than a meat. */
  refillIsSide: boolean;
}

export interface WillSee {
  meats: string[];
  sides: string[];
}

/** The refills a package lists, split into meats and sides, each in the menu's arranged order. A refill id that is not a known item is left out. */
export function customersWillSee(packageVariant: { refillItemIds: readonly string[] }, items: readonly WillSeeItem[]): WillSee {
  const listed = new Set(packageVariant.refillItemIds);
  const mine = items.filter((i) => listed.has(i.id)).sort((a, b) => compareMenuOrder(a, b));
  return {
    meats: mine.filter((i) => !i.refillIsSide).map((i) => i.name),
    sides: mine.filter((i) => i.refillIsSide).map((i) => i.name),
  };
}

/** "Pork, Beef, Chicken" or "No meat refills"; and "Other refills: Rice, Cheese" or null when there are none. */
export function willSeeLines(w: WillSee): { headline: string; other: string | null } {
  return {
    headline: w.meats.length > 0 ? w.meats.join(', ') : 'No meat refills',
    other: w.sides.length > 0 ? `Other refills: ${w.sides.join(', ')}` : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Needs setup
// ---------------------------------------------------------------------------------------------------------------------
export type SetupCode =
  | 'no_price_here'
  | 'no_station'
  | 'no_stock_rule'
  | 'no_refills_linked'
  | 'refill_not_here'
  | 'no_flavours_ticked'
  | 'category_retired'
  | 'no_hours_price'
  | 'not_sold_here'
  | 'no_menu_row';

export interface SetupProblem {
  code: SetupCode;
  words: string;
  /** Where the fix is made; null when the row itself carries the action ("Not on the menu yet" has an Add button), so no Fix link is shown. */
  fixHref: string | null;
  /** Information only: it does not stop the item working, so it does not make the row "Needs setup". */
  info: boolean;
}

/** What the rule needs to know about one refill a package lists, at this store. */
export interface RefillHere {
  name: string;
  /** Some variant of the refill is on at this store. */
  on: boolean;
  hasStation: boolean;
}

export interface SetupRow {
  itemId: string;
  itemType: 'a_la_carte' | 'package' | 'refill';
  /** Some variant is on, on either channel. */
  on: boolean;
  /** On the store channel (the tablet), not only online. */
  onStoreChannel: boolean;
  hasStation: boolean;
  /** An active variant has no usage rule at all. */
  missingRule: boolean;
  categoryRetired: boolean;
  /** Package: the refill items it lists. */
  refillItemIds: readonly string[];
  /** Package or refill: how many flavours are ticked (0 = none). */
  flavoursTicked: number;
  /** Refill only: a side (rice, cheese) rather than a meat. Only a meat can have flavours. */
  refillIsSide?: boolean;
  /** Names of menu hours at this store in which the item has no price (only when the store prices by hours). */
  hoursWithoutPrice: readonly string[];
  /** À la carte: the stock item it takes from is NOT marked "Sold à la carte" at this store (T-672 S4 amendment). `stockItemId` is where the fix is made. */
  notSoldHere?: { stockItemId: string } | null;
}

export interface SetupContext {
  storeId: string;
  storeName: string;
  refills: ReadonlyMap<string, RefillHere>;
}

/** What "no flavours ticked" really does (see refill-flavours `packageAllows`): the package start asks nothing, refills keep each meat's own flavours. */
export const NO_FLAVOURS_WORDS = "No flavours ticked: the package asks for no flavour, and refills offer each meat's own flavours.";
/** A meat refill with no flavour link is a plain refill: nothing is asked. Information only. */
export const PLAIN_REFILL_WORDS = 'No flavours ticked: this is a plain refill, guests are not asked for a flavour.';
export const NO_FLAVOURS_HINT = "None ticked: the package asks for no flavour, and refills offer each meat's own flavours. Ticked flavours also limit what refills offer.";

/** A dayparted store's prices are a super admin's (the domain refuses anyone else): the price fields say so instead of refusing after Save. */
export const PAIR_WORDS = 'This store prices by menu hours, so only a super admin can change prices here.';

/** The package flavour limits the domain starts from (1 to 3), kept inside the number ticked. The window and the save use this one clamp. */
export const clampLimits = (min: number | null, max: number | null, count: number): { min: number; max: number } => ({
  min: Math.min(Math.max(min ?? 1, 0), count),
  max: Math.max(Math.min(max ?? 3, count), 1),
});

/** One refill a package lists that the tablet will not show at this store. */
export interface HiddenRefill {
  name: string;
  kind: 'off' | 'no_station';
}
/** "Hidden at Lipa: Chicken (no kitchen station)"; null when nothing is hidden. */
export function hiddenLine(storeName: string, hidden: readonly HiddenRefill[]): string | null {
  if (hidden.length === 0) return null;
  return `Hidden at ${storeName}: ${hidden.map((h) => `${h.name} (${h.kind === 'no_station' ? 'no kitchen station' : 'not on'})`).join(', ')}`;
}

const tab = (storeId: string, t: string, extra = ''): string => `/menu?store=${storeId}&tab=${t}${extra}`;

export function needsSetup(row: SetupRow, ctx: SetupContext): SetupProblem[] {
  const out: SetupProblem[] = [];
  const edit = tab(ctx.storeId, 'packages', `&edit=${row.itemId}`);
  const at = ctx.storeName;
  // An à la carte item is fixed on its own page; the items tab is the page the badge is already on.
  const itemPage = `/menu/items/${row.itemId}`;
  if (row.on && !row.onStoreChannel && row.itemType !== 'refill') {
    out.push({ code: 'no_price_here', words: `It is only sold online. Give it a price at ${at} for the tablet.`, fixHref: row.itemType === 'package' ? edit : itemPage, info: false });
  }
  if (!row.hasStation) {
    out.push({ code: 'no_station', words: `No kitchen station at ${at}, so it is hidden from the tablet.`, fixHref: row.itemType === 'package' ? edit : row.itemType === 'refill' ? tab(ctx.storeId, 'refills', `&edit=${row.itemId}`) : itemPage, info: false });
  }
  if (row.missingRule) {
    out.push({ code: 'no_stock_rule', words: 'No stock rule: a sale takes nothing from stock and nothing says so.', fixHref: `/menu/items/${row.itemId}`, info: false });
  }
  if (row.categoryRetired) {
    out.push({ code: 'category_retired', words: 'Its category is retired, so it is hidden from every menu.', fixHref: '/menu?tab=categories&show=retired', info: false });
  }
  if (row.itemType === 'package') {
    if (row.refillItemIds.length === 0) {
      out.push({ code: 'no_refills_linked', words: 'No refills ticked, so guests cannot ask for any refill.', fixHref: edit, info: false });
    }
    for (const id of row.refillItemIds) {
      const r = ctx.refills.get(id);
      if (!r) continue;
      if (!r.on) {
        out.push({ code: 'refill_not_here', words: `${r.name} is not on at ${at}, so it is not offered.`, fixHref: tab(ctx.storeId, 'refills'), info: false });
      } else if (!r.hasStation) {
        out.push({ code: 'refill_not_here', words: `${r.name} has no kitchen station at ${at}, so it is hidden from the tablet.`, fixHref: tab(ctx.storeId, 'refills'), info: false });
      }
    }
    if (row.flavoursTicked === 0) {
      out.push({ code: 'no_flavours_ticked', words: NO_FLAVOURS_WORDS, fixHref: edit, info: true });
    }
  }
  if (row.itemType === 'refill' && row.refillIsSide === false && row.flavoursTicked === 0) {
    out.push({ code: 'no_flavours_ticked', words: PLAIN_REFILL_WORDS, fixHref: tab(ctx.storeId, 'refills', `&edit=${row.itemId}`), info: true });
  }
  if (row.itemType !== 'refill' && row.hoursWithoutPrice.length > 0) {
    out.push({ code: 'no_hours_price', words: `No price for ${row.hoursWithoutPrice.join(' and ')} at ${at}.`, fixHref: row.itemType === 'package' ? edit : itemPage, info: false });
  }
  if (row.notSoldHere) {
    out.push({ code: 'not_sold_here', words: `Not marked Sold à la carte at ${at}. Fix it on the stock item.`, fixHref: `/items/${row.notSoldHere.stockItemId}`, info: false });
  }
  return out;
}

/**
 * T-696 R4: a stock item ticked "Sold à la carte" at this store that no menu variant depletes yet. It has no menu item, so none of the codes above apply (no kitchen
 * station, no price...): the ONE thing to do is add it to the menu, and the row then shows the normal codes.
 */
export const NO_MENU_ROW_WORDS = 'Not on the menu yet. Add it to the menu, then set the price and the kitchen.';
export function noMenuRowProblems(): SetupProblem[] {
  return [{ code: 'no_menu_row', words: NO_MENU_ROW_WORDS, fixHref: null, info: false }];
}
const isVirtual = (problems: readonly SetupProblem[]): boolean => problems.some((p) => p.code === 'no_menu_row');

/** "Ready" = nothing in the list stops it working (information lines do not count). */
export const isReady = (problems: readonly SetupProblem[]): boolean => problems.every((p) => p.info);

/**
 * The count a tab shows: rows that are ON and not ready. An off row is off on purpose; it is flagged only when switched on.
 * T-696: a "Not on the menu yet" row is never on and always needs setup, so it counts.
 */
export function needsSetupCount(rows: readonly { on: boolean; problems: readonly SetupProblem[] }[]): number {
  return rows.filter((r) => (r.on || isVirtual(r.problems)) && !isReady(r.problems)).length;
}

export type RowStatus = 'off' | 'needs_setup' | 'ready';
export function rowStatus(on: boolean, problems: readonly SetupProblem[]): RowStatus {
  if (!on) return isVirtual(problems) ? 'needs_setup' : 'off';
  return isReady(problems) ? 'ready' : 'needs_setup';
}

/** How many lines a "needs setup" badge counts (information lines are not counted). */
export const problemCount = (problems: readonly SetupProblem[]): number => problems.filter((p) => !p.info).length;
