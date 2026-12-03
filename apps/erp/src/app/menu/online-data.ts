/**
 * T-672 S4 - the ONLINE price of one variant at one store, as the menu rows draw it: the rule in words ("Store + ₱50", "Same as store", "Not online") and the peso
 * amount beside it. A plain read of rows `menuRepo.offersInForce` already returns; the words and the arithmetic are the domain's (`online-price-rule`), so the screen
 * and the website cannot disagree. Pure: no database, no React.
 */
import type { menuRepo } from '@shareat/db';
import { describeOnlineRule, resolveOnlineAmount } from '@shareat/domain/menu/online-price-rule';

export type OfferRow = Awaited<ReturnType<typeof menuRepo.offersInForce>>[number];

export interface OnlineView {
  /** "Store + ₱50", "Store − 1%", "Same as store", "₱160 (its own price)", "Not online". */
  text: string;
  /** What a customer pays online (2-decimal text); null when not online or when the store has no price to follow. */
  amount: string | null;
  kind: 'same' | 'pesos' | 'percent' | 'own' | 'none';
  /** The signed figure to start the popover from: "5" or "-1" (empty for same / own / none). */
  figure: string;
}

const plain = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/** `storeSlots` are the variant's store price rows (first = the one shown). The online row shown is the one for the same menu hour, else the first online row. */
export function onlineViewOf(offers: readonly OfferRow[], variantId: string, storeSlots: readonly { daypartId: string | null; amount: string | null }[]): OnlineView {
  const mine = offers.filter((r) => r.variantId === variantId && r.channel === 'online' && !r.withdrawn);
  const slot = storeSlots[0];
  const row = (slot ? mine.find((r) => r.daypartId === slot.daypartId) : undefined) ?? mine[0] ?? null;
  const text = describeOnlineRule(row);
  const basis = row?.basis && !row.basis.withdrawn ? row.basis.amount : (slot?.amount ?? null);
  const amount = resolveOnlineAmount(row, basis);
  if (!row) return { text, amount: null, kind: 'none', figure: '' };
  if (row.pricingMode === 'fixed') return { text, amount, kind: 'own', figure: '' };
  if (text === 'Same as store') return { text, amount, kind: 'same', figure: '' };
  if (row.pricingMode === 'fixed_markup') return { text, amount, kind: 'pesos', figure: plain(row.fixedMarkupAmount ?? '0') };
  return { text, amount, kind: 'percent', figure: plain(row.markupPercent ?? '0') };
}
