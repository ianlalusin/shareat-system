/**
 * T-654 S1 - pure helpers for the inbox screens (no database), so the unit tests run anywhere.
 */

/** "3h 12m" for the time left in a reply window; "under a minute" below one minute. Whole minutes, rounded DOWN (never promise more time than there is). */
export function formatWindowLeft(msLeft: number): string {
  if (msLeft <= 0) return 'closed';
  const minutes = Math.floor(msLeft / 60_000);
  if (minutes < 1) return 'under a minute';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

/** What the list says about the window: "Reply within 3h 12m", or "Window closed". */
export function windowLabel(windowOpen: boolean, msLeft: number): string {
  return windowOpen ? `Reply within ${formatWindowLeft(msLeft)}` : 'Window closed';
}

/** A customer is shown by the name Meta gave, else "Customer ····1234" from the end of the page-scoped id (never the whole id). */
export function customerLabel(displayName: string | null, externalUserId: string): string {
  const name = displayName?.trim();
  if (name) return name;
  return `Customer ····${externalUserId.slice(-4)}`;
}
