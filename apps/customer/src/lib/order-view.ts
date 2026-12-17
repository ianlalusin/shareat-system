import type { MenuItem, Order } from '@/data/types';
import { groupRefills, type RefillGroups } from './refills';

/** T-738 rules 9 and 10: the orders as the phone lists them. Every order keeps its number (oldest = 1); refills that are served leave the rows and join the count (groupRefills). Newest first. Pure. */
export interface NumberedOrder {
  order: Order;
  n: number;
}

export function viewOrders(orders: readonly Order[], menu: readonly MenuItem[] | null): RefillGroups & { rows: NumberedOrder[] } {
  const names = new Map((menu ?? []).map((m) => [m.id, m.name]));
  const groups = groupRefills(orders, (id) => names.get(id));
  const numberOf = new Map(orders.map((o, i) => [o.orderId, i + 1]));
  const rows = [...groups.paidRows, ...groups.pendingRefills]
    .map((order) => ({ order, n: numberOf.get(order.orderId) ?? 0 }))
    .sort((a, b) => b.order.placedAt - a.order.placedAt);
  return { ...groups, rows };
}
