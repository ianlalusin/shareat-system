import type { Order } from '@/data/types';

/**
 * T-738 rules 9 and 10 - free package refills leave the order rows and close the list as one "Refills x N" row. Pure.
 * A refill is an order with `kind: 'refill'`; it counts only once its status is 'served' (a 'partly_served' order does not say which lines were served, so nothing counts until all are).
 * A cancelled refill never counts. Every order that is not a served refill stays in its own list untouched: add-ons in `paidRows`, the other refills in `pendingRefills`
 * (waiting, confirmed, preparing, partly served, and also declined, expired or cancelled, so the diner still reads their status and reason).
 * `refillCount` is the sum of the served quantities; `refillTotals` is that sum per item, in the order first served. An item's name is `nameOf(itemId)`, else the line's own label, else 'Item'.
 */
export interface RefillGroups {
  paidRows: Order[];
  refillTotals: { name: string; qty: number }[];
  refillCount: number;
  pendingRefills: Order[];
}

export function groupRefills(orders: readonly Order[], nameOf: (itemId: string) => string | undefined = () => undefined): RefillGroups {
  const paidRows: Order[] = [];
  const pendingRefills: Order[] = [];
  const totals = new Map<string, { name: string; qty: number }>();
  let refillCount = 0;
  for (const o of orders) {
    if (o.kind !== 'refill') paidRows.push(o);
    else if (o.status !== 'served') pendingRefills.push(o);
    else
      for (const l of o.lines) {
        const t = totals.get(l.itemId) ?? { name: nameOf(l.itemId) ?? l.label ?? 'Item', qty: 0 };
        t.qty += l.qty;
        totals.set(l.itemId, t);
        refillCount += l.qty;
      }
  }
  return { paidRows, refillTotals: [...totals.values()], refillCount, pendingRefills };
}
