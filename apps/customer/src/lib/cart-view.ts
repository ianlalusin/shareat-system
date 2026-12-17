import { add, multiply, ZERO, type Money } from '@shareat/core/money';
import type { MenuItem, OrderLine } from '@/data/types';

/**
 * T-738 rules 6 and 8 - what the cart bar and the cart screen SHOW. Display only: the phone never sends a price (the server prices from its own menu when staff confirm),
 * so these sums go through the money helpers and end in text on a screen, never in a request.
 */

/** The price of ONE of a cart line as the menu shows it: the size's price plus the chosen changes. Null = included (a refill) or unknown (the item left the menu). */
export function lineUnit(item: MenuItem | undefined, line: Pick<OrderLine, 'variantId' | 'optionIds'>): Money | null {
  if (!item || item.kind === 'refill') return null;
  const variants = item.variants ?? [];
  if (variants.length === 0) return item.price;
  const v = variants.find((x) => x.id === line.variantId) ?? variants[0];
  if (!v || v.price === null) return null;
  const picked = new Set(line.optionIds ?? []);
  const parts: Money[] = [v.price];
  for (const g of v.optionGroups) for (const o of g.values) if (picked.has(o.id)) parts.push(o.priceDelta);
  return add(...parts);
}

export interface CartSummary {
  /** Everything in the cart, refills included (the number on the cart bar). */
  count: number;
  refills: number;
  addOns: number;
  /** What the add-ons come to; refills are included in the package. */
  total: Money;
}

export function cartSummary(lines: readonly OrderLine[], byId: ReadonlyMap<string, MenuItem>): CartSummary {
  let count = 0;
  let refills = 0;
  let addOns = 0;
  let total: Money = ZERO;
  for (const l of lines) {
    const item = byId.get(l.itemId);
    count += l.qty;
    if (item?.kind === 'refill') {
      refills += l.qty;
      continue;
    }
    addOns += l.qty;
    const unit = lineUnit(item, l);
    if (unit !== null) total = add(total, multiply(unit, l.qty));
  }
  return { count, refills, addOns, total };
}
