import { describe, expect, it } from 'vitest';
import type { Order } from '@/data/types';
import { isInProgress, stepOf4 } from '../order-steps';
import { viewOrders } from '../order-view';

const o = (orderId: string, status: Order['status'], kind: Order['kind'], placedAt: number, qty = 1): Order => ({ orderId, clientRequestId: orderId, status, kind, placedAt, lines: [{ itemId: 'pork', qty, label: 'Pork' }] });

describe('T-738 S2 order view', () => {
  it('stepOf4 gives four steps and none for ended orders', () => {
    expect(['waiting', 'confirmed', 'preparing', 'partly_served', 'served'].map((s) => stepOf4(s as Order['status']))).toEqual([0, 1, 1, 2, 3]);
    expect(stepOf4('cancelled')).toBeNull();
    expect(isInProgress('preparing')).toBe(true);
    expect(isInProgress('served')).toBe(false);
    expect(isInProgress('declined')).toBe(false);
  });
  it('served refills leave the rows and are counted; a waiting refill stays; numbers keep chronological order; newest first', () => {
    const v = viewOrders([o('a', 'served', 'addon', 1), o('b', 'served', 'refill', 2, 5), o('c', 'waiting', 'refill', 3), o('d', 'cancelled', 'refill', 4, 9)], null);
    expect(v.refillCount).toBe(5);
    expect(v.rows.map((r) => [r.order.orderId, r.n])).toEqual([['d', 4], ['c', 3], ['a', 1]]);
  });
});
