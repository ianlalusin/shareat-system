/**
 * T-672 S4 - the pure rules of the À la carte & add-ons tab: which stock items put a dish on the list, the filter chips, what a typed online rule means, and the
 * batch preview ("Coke ₱150 → ₱155 online"). No database, no React: unit tested, each with a mutant.
 */
import { previewOnlinePrice, type OnlineRule } from '@shareat/domain/menu/online-price-rule';
import type { RowStatus } from './setup-helpers';

// ---------------------------------------------------------------------------------------------------------------------
// The list's scope (Ian, 3 Dec 2026: wholesale must not clutter this list)
// ---------------------------------------------------------------------------------------------------------------------
export interface StockSellability {
  sellableRetail: boolean;
  sellableWholesale: boolean;
}

/**
 * What an à-la-carte menu item's STOCK LINK says about whether it belongs on this store's list.
 *  - `direct` rule, stock item "Sold à la carte" here  -> listed, fine.
 *  - `direct` rule, stock item wholesale-only (sold wholesale, not retail) -> NEVER listed.
 *  - `direct` rule, stock sold neither way -> ALWAYS listed, flagged "not sold here" (T-696 R5: unticking à la carte switches the row off, and it must stay reachable under
 *    the "Not sold here" chip; the page keeps it out of the default list, see `itemMatchesShow`).
 *  - `recipe` rule (a dish made here) -> listed.
 *  - no rule yet -> listed (it is flagged "no stock rule").
 *  - `no_stock` -> not listed (nothing to link to inventory); counted so the page can say so.
 */
export type Scope = { listed: true; notSoldHere: boolean } | { listed: false; why: 'wholesale_only' | 'no_stock' };

export function listScope(rule: { mode: 'direct' | 'recipe' | 'no_stock'; stock?: StockSellability } | null): Scope {
  if (!rule) return { listed: true, notSoldHere: false };
  if (rule.mode === 'recipe') return { listed: true, notSoldHere: false };
  if (rule.mode === 'no_stock') return { listed: false, why: 'no_stock' };
  const s = rule.stock;
  if (!s || s.sellableRetail) return { listed: true, notSoldHere: false };
  if (s.sellableWholesale) return { listed: false, why: 'wholesale_only' };
  return { listed: true, notSoldHere: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------------------------------------------------
export const ITEM_SHOWS = ['all', 'needs', 'soldout', 'off', 'notsold', 'retired'] as const;
export type ItemShow = (typeof ITEM_SHOWS)[number];
export const ITEM_SHOW_LABEL: Record<ItemShow, string> = { all: 'All', needs: 'Needs setup', soldout: 'Sold out today', off: 'Off', notsold: 'Not sold here', retired: 'Retired' };

export interface ChipRow {
  on: boolean;
  soldOut: boolean;
  status: RowStatus;
  /** T-696 R5: its stock item is not sold à la carte at this store (unticked there). Out of every list but "Needs setup", "Off" and "Not sold here". */
  notSoldHere: boolean;
  /** T-696 R4: a "Not on the menu yet" row (no menu item behind it). Never "Off" and never "Not sold here". */
  virtual: object | null;
}
export function itemMatchesShow(r: ChipRow, show: ItemShow): boolean {
  // Retired items are not rows of this list: the Retired view is built from the catalogue.
  if (show === 'retired') return false;
  if (show === 'notsold') return r.notSoldHere && r.virtual === null;
  if (r.notSoldHere && show !== 'needs' && show !== 'off') return false;
  if (show === 'needs') return r.status === 'needs_setup';
  if (show === 'soldout') return r.soldOut;
  if (show === 'off') return !r.on && r.virtual === null;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The online rule the person typed
// ---------------------------------------------------------------------------------------------------------------------
export interface RuleFields {
  kind: 'same' | 'pesos' | 'percent' | 'not_online';
  /** '+' or '-'. */
  sign: '+' | '-';
  /** What was typed, unsigned ("5", "2.5"). */
  value: string;
}

const UNSIGNED = /^\d+(\.\d+)?$/;

/** The typed fields as the domain's rule, or the sentence that says what to fix (never a silent 0). */
export function ruleFromFields(f: RuleFields): { ok: true; rule: OnlineRule } | { ok: false; error: string } {
  if (f.kind === 'same') return { ok: true, rule: { kind: 'same' } };
  if (f.kind === 'not_online') return { ok: true, rule: { kind: 'not_online' } };
  const typed = f.value.replace(/,/g, '').trim();
  if (typed === '') return { ok: false, error: f.kind === 'pesos' ? 'Type how many pesos to add or take off.' : 'Type how many percent to add or take off.' };
  if (!UNSIGNED.test(typed)) return { ok: false, error: 'Type a number only, like 5 or 2.5. Choose + or − for the direction.' };
  const signed = f.sign === '-' ? `-${typed}` : typed;
  return f.kind === 'pesos' ? { ok: true, rule: { kind: 'pesos', amount: signed } } : { ok: true, rule: { kind: 'percent', percent: signed } };
}

/** The same rule as form fields, for the actions (`kind` + signed `value`). */
export function ruleToFields(rule: OnlineRule): { kind: OnlineRule['kind']; value: string } {
  if (rule.kind === 'pesos') return { kind: 'pesos', value: rule.amount };
  if (rule.kind === 'percent') return { kind: 'percent', value: rule.percent };
  if (rule.kind === 'own') return { kind: 'own', value: rule.amount };
  return { kind: rule.kind, value: '' };
}
export function ruleFromForm(kind: string, value: string): OnlineRule | null {
  if (kind === 'same') return { kind: 'same' };
  if (kind === 'not_online') return { kind: 'not_online' };
  if (kind === 'pesos') return { kind: 'pesos', amount: value.trim() };
  if (kind === 'percent') return { kind: 'percent', percent: value.trim() };
  if (kind === 'own') return { kind: 'own', amount: value.trim() };
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Batch preview
// ---------------------------------------------------------------------------------------------------------------------
export interface PreviewRow {
  id: string;
  name: string;
  /** The store price (first menu hour); null = it has none here. */
  storeAmount: string | null;
  /** A dayparted price this person may not set (only a super admin pairs menu hours): the batch would be refused on it. */
  needsSuperAdmin?: boolean;
  /** The extra-guest price of a bundle package: a rule must not take it below zero either. */
  extraHeadAmount?: string | null;
}
export interface PreviewLine {
  id: string;
  text: string;
  /** This row cannot take the rule; the batch would be refused on it. */
  problem: boolean;
}

const peso = (v: string): string => `₱${v.replace(/\.00$/, '')}`;

/** One line per ticked row: "Coke ₱150 → ₱155 online", "Coke: no store price here", "Coke ₱10 → below zero (refused)", or "Coke → not online". */
export function batchPreview(rows: readonly PreviewRow[], rule: OnlineRule): PreviewLine[] {
  return rows.map((r) => {
    if (r.needsSuperAdmin) return { id: r.id, text: `${r.name}: needs a super admin (it is priced by menu hours)`, problem: true };
    if (rule.kind === 'not_online') return { id: r.id, text: `${r.name} → not online`, problem: false };
    if (r.storeAmount === null) return { id: r.id, text: `${r.name}: no store price here`, problem: true };
    const after = previewOnlinePrice(r.storeAmount, rule, r.extraHeadAmount ?? null);
    if (after === null) return { id: r.id, text: `${r.name} ${peso(r.storeAmount)} → below zero (refused)`, problem: true };
    return { id: r.id, text: `${r.name} ${peso(r.storeAmount)} → ${peso(after)} online`, problem: false };
  });
}

/** "6 items" / "1 item". */
export const itemsWords = (n: number): string => `${n} ${n === 1 ? 'item' : 'items'}`;

/** On hand as the row shows it: whole numbers plain, fractions to 2 places, the base unit after the number ("12 kg", "48 pcs"), "—" when stock is not tracked. */
export function stockWords(onHand: string | null, unit: string | null = null): string {
  if (onHand === null) return '—';
  const n = Number(onHand);
  if (!Number.isFinite(n)) return '—';
  const num = Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  return unit ? `${num} ${unit}` : num;
}

// ---------------------------------------------------------------------------------------------------------------------
// Flavours tab
// ---------------------------------------------------------------------------------------------------------------------
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "Used by 3 refills · 2 packages", "Used by 1 refill", or "Not used by any refill or package". */
export function flavourUsedWords(refills: number, packages: number): string {
  if (refills === 0 && packages === 0) return 'Not used by any refill or package';
  const parts = [refills > 0 ? plural(refills, 'refill', 'refills') : null, packages > 0 ? plural(packages, 'package', 'packages') : null].filter((x): x is string => x !== null);
  return `Used by ${parts.join(' · ')}`;
}

/**
 * A flavour a package ticks that is off at this store is a flavour the guest will never be offered there: say so, naming the packages (at most three, then "and N more").
 * `packagesOnHere` are the packages that are ON at this store and tick the flavour. Null = nothing to fix.
 */
export function flavourSetupWords(storeName: string, on: boolean, packagesOnHere: readonly string[]): string | null {
  if (on || packagesOnHere.length === 0) return null;
  const shown = packagesOnHere.slice(0, 3).join(', ');
  const more = packagesOnHere.length > 3 ? ` and ${packagesOnHere.length - 3} more` : '';
  return `Off at ${storeName}, but ${shown}${more} ${packagesOnHere.length === 1 ? 'ticks' : 'tick'} it. Switch it on here, or untick it on the package.`;
}

/** The price change as the row shows it: "+₱10", "−₱5", "no change"; null (off) = "—". */
export function deltaWords(delta: string | null): string {
  if (delta === null) return '—';
  const t = delta.trim();
  if (/^[-+]?0*(\.0*)?$/.test(t)) return 'no change';
  return `${t.startsWith('-') ? '−' : '+'}₱${t.replace(/^[-+]/, '').replace(/\.00$/, '')}`;
}
