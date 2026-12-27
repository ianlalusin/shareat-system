/** T-526 R1/R3 - which tabs a person sees, and the live count on Kitchen and Refills. Pure. */
import { navHrefAllowed } from '@/lib/route-capability';
import type { PosStateBody } from './pos-state';

export type PosTabKey = 'orders' | 'lobby' | 'kitchen' | 'refills' | 'online' | 'reservations' | 'receipts' | 'till' | 'feedback';
export interface PosTab {
  key: PosTabKey;
  label: string;
  href: string;
}

const TABS: readonly PosTab[] = [
  { key: 'orders', label: 'Orders', href: '/pos' },
  { key: 'lobby', label: 'Lobby', href: '/pos/lobby' }, // T-644: record_sale, by prefix
  { key: 'kitchen', label: 'Kitchen', href: '/pos/kitchen' },
  { key: 'refills', label: 'Server', href: '/pos/refills' },
  { key: 'online', label: 'Online', href: '/pos/online' }, // T-778: record_sale, by prefix; only where the store sells online
  { key: 'reservations', label: 'Reservations', href: '/pos/reservations' },
  { key: 'receipts', label: 'Receipts', href: '/pos/receipts' },
  { key: 'till', label: 'Till', href: '/pos/till' },
  { key: 'feedback', label: 'Feedback', href: '/pos/feedback' }, // T-731: manage_diner_feedback (a manager)
];

/** One declaration: the tab is shown exactly when the page behind it would let the person in (ROUTE_CAPABILITY). Online also needs something to show (`onlineShown`). */
export function visibleTabs(held: ReadonlySet<string>, onlineShown = false): PosTab[] {
  return TABS.filter((t) => navHrefAllowed(t.href, held) && (t.key !== 'online' || onlineShown));
}

/** null when the person may not read that list (the server sends null) or nothing has arrived yet. T-644: the Lobby count is the polled waiting line (`lobbyWaiting`), not a state-poll list. */
export function tabCount(key: PosTabKey, body: PosStateBody | null, lobbyWaiting?: number | null, feedbackWaiting?: number | null, onlineWaiting?: number | null): number | null {
  if (key === 'online') return onlineWaiting ?? null; // T-778: orders still to accept
  if (key === 'feedback') return feedbackWaiting ?? null; // T-731: the unacknowledged low-star alerts
  if (key === 'lobby') return lobbyWaiting ?? null;
  // T-681 L7: the Server page shows no kitchen tickets, so its badge counts the tables still waiting to be counted (v1's "Pending Verification"); null when the person may not read the tables.
  if (key === 'refills') {
    const tables = body?.refillTables;
    return tables ? tables.filter((t) => (t as { headsServer?: number | null }).headsServer === null).length : null;
  }
  const list = key === 'kitchen' ? body?.kitchenQueue : null;
  return list ? list.length : null;
}
