/**
 * T-672 S4 - the ONLINE price of a menu item, as a rule people can say in a few words. PURE: no database, no React (the screen's live preview imports this file).
 *
 * An online price is always one of: the store price plus or minus pesos (`fixed_markup`), plus or minus a percent (`percent_markup`), the same as the store (a
 * peso rule of 0.00), its own typed price (`fixed`), or no online price at all. The rows already exist (`menu_offers`, R15); this only names them
 * and works out the peso figure through `resolveOfferPrice`, so a preview can never disagree with what the tablet and the website will charge.
 */
import { resolveOfferPrice } from './resolve-price';

export type OnlineRule = { kind: 'same' } | { kind: 'pesos'; amount: string } | { kind: 'percent'; percent: string } | { kind: 'own'; amount: string } | { kind: 'not_online' };

/** The `setMenuOffer` fields of a rule that sets a price; null for "not online" (that withdraws the online row instead). */
export function ruleToOffer(
  rule: OnlineRule,
): { pricingMode: 'fixed'; amount: string } | { pricingMode: 'fixed_markup'; fixedMarkupAmount: string } | { pricingMode: 'percent_markup'; markupPercent: string } | null {
  if (rule.kind === 'own') return { pricingMode: 'fixed', amount: rule.amount };
  if (rule.kind === 'same') return { pricingMode: 'fixed_markup', fixedMarkupAmount: '0.00' };
  if (rule.kind === 'pesos') return { pricingMode: 'fixed_markup', fixedMarkupAmount: rule.amount };
  if (rule.kind === 'percent') return { pricingMode: 'percent_markup', markupPercent: rule.percent };
  return null;
}

/** What the screen needs to know about an online row in force: the columns of `OfferPriceFields`. */
export interface OnlineRowLike {
  withdrawn: boolean;
  pricingMode: 'fixed' | 'fixed_markup' | 'percent_markup';
  amount: string | null;
  markupPercent: string | null;
  fixedMarkupAmount: string | null;
}

const plainNumber = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);
const isZero = (v: string): boolean => /^[-+]?0*(\.0*)?$/.test(v.trim());
const unsigned = (v: string): string => v.trim().replace(/^[-+]/, '');
const peso = (v: string): string => `₱${plainNumber(unsigned(v))}`;
const neg = (v: string): boolean => v.trim().startsWith('-');

/** "Store + ₱50", "Store − 1%", "Same as store", "₱160 (its own price)", "Not online". `null` = no online row at all. */
export function describeOnlineRule(row: OnlineRowLike | null): string {
  if (!row || row.withdrawn) return 'Not online';
  if (row.pricingMode === 'fixed') return row.amount === null ? 'Not online' : `${peso(row.amount)} (its own price)`;
  if (row.pricingMode === 'fixed_markup') {
    const v = row.fixedMarkupAmount ?? '0';
    return isZero(v) ? 'Same as store' : `Store ${neg(v) ? '−' : '+'} ${peso(v)}`;
  }
  const p = row.markupPercent ?? '0';
  return isZero(p) ? 'Same as store' : `Store ${neg(p) ? '−' : '+'} ${plainNumber(unsigned(p))}%`;
}

/** The peso amount (2-decimal text) an online rule gives for a store price, or null when it gives none (not online, or the rule would go below zero). */
export function previewOnlinePrice(storeAmount: string, rule: OnlineRule, extraHeadAmount: string | null = null): string | null {
  const offer = ruleToOffer(rule);
  if (!offer) return null;
  const r = resolveOfferPrice({
    withdrawn: false,
    pricingMode: offer.pricingMode,
    amount: 'amount' in offer ? offer.amount : null,
    bundleHeads: null,
    extraHeadAmount: null,
    markupPercent: 'markupPercent' in offer ? offer.markupPercent : null,
    fixedMarkupAmount: 'fixedMarkupAmount' in offer ? offer.fixedMarkupAmount : null,
    basis: { withdrawn: false, pricingMode: 'fixed', amount: storeAmount, bundleHeads: null, extraHeadAmount, markupPercent: null, fixedMarkupAmount: null },
  });
  return 'amount' in r ? r.amount : null;
}

/** The online peso amount a row in force gives, for display beside its rule; null when not online. `storeAmount` is the store price it follows. */
export function resolveOnlineAmount(row: OnlineRowLike | null, storeAmount: string | null): string | null {
  if (!row || row.withdrawn) return null;
  if (row.pricingMode === 'fixed') return row.amount;
  if (storeAmount === null) return null;
  const rule: OnlineRule = row.pricingMode === 'fixed_markup' ? { kind: 'pesos', amount: row.fixedMarkupAmount ?? '0.00' } : { kind: 'percent', percent: row.markupPercent ?? '0' };
  return previewOnlinePrice(storeAmount, rule);
}
