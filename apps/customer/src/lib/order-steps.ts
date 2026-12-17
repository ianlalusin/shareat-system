import type { OrderStatus } from '@/data/types';

/** T-733 rule 1: the three steps of a phone order, so the diner sees where it is. A declined, expired or cancelled order has no track (null). Pure. */
export const STEPS = ['Sent', 'Confirmed', 'Served'] as const;

export function stepOf(status: OrderStatus): number | null {
  if (status === 'waiting') return 0;
  if (status === 'confirmed' || status === 'preparing' || status === 'partly_served') return 1;
  if (status === 'served') return 2;
  return null;
}

/**
 * T-738 rule 9: the four-step line of the mockup (Received, Preparing, On its way, Served). Same statuses as above: waiting is step 0, confirmed or preparing step 1, partly served step 2, served step 3.
 * A step before the current one is done; the current one is lit; when the order is served all four are done. A declined, expired or cancelled order has no line (null). Pure.
 */
export const STEPS4 = ['Received', 'Preparing', 'On its way', 'Served'] as const;

export function stepOf4(status: OrderStatus): number | null {
  if (status === 'waiting') return 0;
  if (status === 'confirmed' || status === 'preparing') return 1;
  if (status === 'partly_served') return 2;
  if (status === 'served') return 3;
  return null;
}

/** In progress = still moving (waiting, confirmed, preparing, partly served); everything else is Done (served, or ended: declined, expired, cancelled). */
export const isInProgress = (status: OrderStatus): boolean => stepOf4(status) !== null && status !== 'served';
