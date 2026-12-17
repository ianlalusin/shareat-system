import { describe, expect, it } from 'vitest';
import { groupRefills } from '../refills';
import type { Order, OrderStatus } from '@/data/types';

/** T-738 rule 9: refill grouping. Each test names the mistake it kills. */
let n = 0;
const order = (kind: Order['kind'], status: OrderStatus, lines: [string, number][], label?: string): Order => ({
  orderId: `o${++n}`,
  clientRequestId: `c${n}`,
  status,
  placedAt: n,
  kind,
  lines: lines.map(([itemId, qty]) => ({ itemId, qty, ...(label ? { label } : {}) })),
});
const names: Record<string, string> = { pork: 'Pork', beef: 'Beef', rice: 'Rice', cola: 'Cola' };
const nameOf = (id: string) => names[id];

describe('groupRefills', () => {
  it('sums served refills per item across orders [kills: per-order rows / wrong sum]', () => {
    const g = groupRefills([order('refill', 'served', [['pork', 2], ['beef', 1]]), order('refill', 'served', [['pork', 3], ['beef', 2]])], nameOf);
    expect(g.refillTotals).toEqual([{ name: 'Pork', qty: 5 }, { name: 'Beef', qty: 3 }]);
    expect(g.refillCount).toBe(8);
    expect(g.paidRows).toEqual([]);
    expect(g.pendingRefills).toEqual([]);
  });

  it('counts a refill only once served; every other refill stays in its own list [kills: counting waiting/partly served]', () => {
    const open = (['waiting', 'confirmed', 'preparing', 'partly_served'] as const).map((s) => order('refill', s, [['pork', 4]]));
    const g = groupRefills([...open, order('refill', 'served', [['pork', 1]])], nameOf);
    expect(g.refillCount).toBe(1);
    expect(g.refillTotals).toEqual([{ name: 'Pork', qty: 1 }]);
    expect(g.pendingRefills).toEqual(open);
  });

  it('never counts a cancelled, declined or expired refill [kills: cancelled counted]', () => {
    const dead = (['cancelled', 'declined', 'expired'] as const).map((s) => order('refill', s, [['beef', 9]]));
    const g = groupRefills(dead, nameOf);
    expect(g.refillCount).toBe(0);
    expect(g.refillTotals).toEqual([]);
    expect(g.pendingRefills).toEqual(dead);
  });

  it('passes add-ons through untouched, in every status, and never counts them [kills: add-on swallowed / mutated]', () => {
    const addons = [order('addon', 'served', [['cola', 2]]), order(undefined, 'waiting', [['cola', 1]]), order('addon', 'cancelled', [['cola', 3]])];
    const snapshot = JSON.parse(JSON.stringify(addons));
    const g = groupRefills([addons[0]!, order('refill', 'served', [['rice', 2]]), addons[1]!, addons[2]!], nameOf);
    expect(g.paidRows).toEqual(addons);
    expect(g.paidRows[0]).toBe(addons[0]);
    expect(addons).toEqual(snapshot);
    expect(g.refillCount).toBe(2);
  });

  it('names an item from the menu, else its own label, else "Item"; same item under two labels is one row [kills: name lost / duplicate rows]', () => {
    const g = groupRefills([order('refill', 'served', [['x1', 1]], 'Squid - Large'), order('refill', 'served', [['x1', 2]], 'Squid - Small'), order('refill', 'served', [['x2', 1]])]);
    expect(g.refillTotals).toEqual([{ name: 'Squid - Large', qty: 3 }, { name: 'Item', qty: 1 }]);
  });

  it('nothing in, nothing out [kills: crash on empty]', () => {
    expect(groupRefills([])).toEqual({ paidRows: [], refillTotals: [], refillCount: 0, pendingRefills: [] });
  });
});
