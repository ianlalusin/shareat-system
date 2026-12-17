/**
 * T-701 S1: the Margin column. Margin = the price live now minus the cost of one sale, in pesos and as a percent OF THE PRICE.
 * Display only; null when either figure is missing or not a valid peso amount, or the price is zero or less. Compared as Money (never as floats), so a NaN cannot show as a margin.
 */
import { compare, money, subtract, ZERO, type Money } from '@shareat/core/money';

export interface Margin {
  amount: string;
  percent: string;
  negative: boolean;
}

export function marginOf(price: string | null | undefined, cost: string | null | undefined): Margin | null {
  if (price == null || cost == null) return null;
  let p: Money;
  let c: Money;
  try {
    p = money(price);
    c = money(cost);
  } catch {
    return null;
  }
  if (compare(p, ZERO) <= 0) return null;
  const m = subtract(p, c);
  return { amount: m, percent: (Math.round((Number(m) / Number(p)) * 1000) / 10).toFixed(1), negative: compare(m, ZERO) < 0 };
}
