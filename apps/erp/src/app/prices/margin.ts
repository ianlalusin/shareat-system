/**
 * T-701 S1: the Margin column. Margin = the price live now minus the cost of one sale, in pesos and as a percent OF THE PRICE.
 * Display only (JS numbers, centavo rounding); null when either figure is missing, or the price is zero.
 */
export interface Margin {
  amount: string;
  percent: string;
  negative: boolean;
}

export function marginOf(price: string | null | undefined, cost: string | null | undefined): Margin | null {
  if (price == null || cost == null) return null;
  const p = Number(price);
  const c = Number(cost);
  if (!Number.isFinite(p) || !Number.isFinite(c) || p <= 0) return null;
  const m = p - c;
  return { amount: (Math.round(m * 100) / 100).toFixed(2), percent: (Math.round((m / p) * 1000) / 10).toFixed(1), negative: m < 0 };
}
