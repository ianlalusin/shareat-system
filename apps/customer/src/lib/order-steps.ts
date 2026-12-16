import type { OrderStatus } from '@/data/types';

/** T-733 rule 1: the three steps of a phone order, so the diner sees where it is. A declined, expired or cancelled order has no track (null). Pure. */
export const STEPS = ['Sent', 'Confirmed', 'Served'] as const;

export function stepOf(status: OrderStatus): number | null {
  if (status === 'waiting') return 0;
  if (status === 'confirmed' || status === 'preparing' || status === 'partly_served') return 1;
  if (status === 'served') return 2;
  return null;
}
