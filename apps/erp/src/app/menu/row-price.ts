/**
 * T-794 - what the Store price and Online price columns of one item row draw: a box to type in, or text that links to /prices. Pure: the loader feeds it rows.
 */
export interface PriceBox {
  kind: 'box';
  /** The amount in the box; '' = none. */
  value: string;
  /** The channel is on sale: saving changes what customers pay. Off: saving only keeps the price (T-797). */
  live: boolean;
  tip: string | null;
  /** Another store's price, shown as the placeholder of an empty box. */
  suggestion: { amount: string; store: string } | null;
}
export interface PriceText {
  kind: 'text';
  text: string;
  title: string | null;
  badge: 'New cost' | null;
}
export type PriceView = PriceBox | PriceText;

export interface Priced {
  daypartId: string | null;
  daypartName?: string | null;
  amount: string | null;
  bundleHeads: number | null;
}

export const peso = (v: string): string => `₱${v.replace(/\.00$/, '')}`;

export const isBundle = (rows: readonly Priced[]): boolean => rows.some((r) => r.bundleHeads !== null);
const text = (t: string, title: string | null = null, badge: PriceText['badge'] = null): PriceText => ({ kind: 'text', text: t, title, badge });
const everyPrice = (rows: readonly Priced[]): string => rows.map((r) => `${r.daypartName ?? 'All day'} ${r.amount === null ? 'not set' : peso(r.amount)}`).join(', ');

/** The counter price is not one plain all-day amount: it has no single figure to type. */
export function byHourOrBundle(i: { live: readonly Priced[]; slots: readonly Priced[]; lastByHour: boolean }): boolean {
  const rows = i.live.length > 0 ? i.live : i.slots;
  if (rows.length > 1 || rows.some((r) => r.daypartId !== null || r.bundleHeads !== null)) return true;
  return i.live.length === 0 && i.lastByHour;
}

export interface StoreViewInput {
  /** The store-channel rows in force (not withdrawn). Empty = not on sale at the counter. */
  live: readonly Priced[];
  /** The rows the On switch of an off item would send. */
  slots: readonly Priced[];
  offPrice: string | null;
  lastByHour: boolean;
  scheduled: string | null;
  cost: { words: string; newCost: boolean } | null;
  copiesMain: boolean;
  suggestion: { amount: string; store: string } | null;
}

export function storeView(i: StoreViewInput): PriceView {
  const on = i.live.length > 0;
  if (i.cost) {
    const amount = on ? (i.live[0]?.amount ?? null) : (i.slots[0]?.amount ?? null);
    return text(amount === null ? 'Not set' : peso(amount), i.cost.words, i.cost.newCost ? 'New cost' : null);
  }
  if (!on && i.scheduled !== null) return text(i.scheduled);
  if (byHourOrBundle(i)) {
    const rows = on ? i.live : i.slots;
    return text(isBundle(rows) ? 'Bundle' : 'By hour', everyPrice(rows));
  }
  if (on) return { kind: 'box', value: i.live[0]?.amount ?? '', live: true, tip: i.copiesMain ? "Copies the main item's price" : null, suggestion: null };
  const value = i.offPrice ?? '';
  return { kind: 'box', value, live: false, tip: null, suggestion: value === '' ? i.suggestion : null };
}

export interface OnlineViewInput {
  on: boolean;
  /** What a customer pays online (when on). */
  amount: string | null;
  /** The rule in words, and whether it is the item's own typed price. */
  rule: { words: string; own: boolean };
  offPrice: string | null;
  scheduled: string | null;
  counterByHour: boolean;
  /** The counter price with no single figure is a bundle, not by menu hour. */
  bundle?: boolean;
}

export const NOT_ONLINE_TIP = 'Not online yet. Switch Online on to sell it.';

export function onlineView(i: OnlineViewInput): PriceView {
  if (i.on) {
    if (i.counterByHour) return text(i.bundle ? 'Bundle' : 'By hour', i.rule.words);
    return { kind: 'box', value: i.amount ?? '', live: true, tip: i.rule.own ? null : i.rule.words, suggestion: null };
  }
  if (i.scheduled !== null) return text(i.scheduled);
  if (i.counterByHour) return text(i.offPrice === null ? 'By hour' : peso(i.offPrice));
  return { kind: 'box', value: i.offPrice ?? '', live: false, tip: NOT_ONLINE_TIP, suggestion: null };
}

/** "Cost + ₱5", "Cost + 50%": the cost rule of an item priced from cost. */
export function costWords(mode: 'fixed_markup' | 'percent_markup' | null, value: string | null): string {
  if (mode === null || value === null) return 'Priced from cost';
  const n = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return mode === 'fixed_markup' ? `Cost + ₱${n}` : `Cost + ${n}%`;
}
