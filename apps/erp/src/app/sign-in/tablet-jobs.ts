/**
 * T-766 S2 - what a linked tablet is FOR, from its switches. Pure, so the sign-in page and its tests cannot disagree:
 *  - `both`: Cashier sign-in, and a Clock in button beside it;
 *  - `cashier`: Cashier sign-in only (no Clock in button: the other job is off);
 *  - `clock`: the tablet has no cashier job, so `/sign-in` sends it to `/clock`;
 *  - `stockroom`: only the Stockroom switch is on, so `/sign-in` sends it to `/stockroom` (T-785 S4);
 *  - `none`: linked, but no job yet.
 */
export type TabletJobs = 'both' | 'cashier' | 'clock' | 'stockroom' | 'none';

export function tabletJobs(posEnabled: boolean, clockLive: boolean, stockroomEnabled = false): TabletJobs {
  if (posEnabled) return clockLive ? 'both' : 'cashier';
  if (clockLive) return 'clock';
  return stockroomEnabled ? 'stockroom' : 'none';
}

export const NO_JOB_SENTENCE = 'This tablet is linked but has no job yet. Ask a manager.';
