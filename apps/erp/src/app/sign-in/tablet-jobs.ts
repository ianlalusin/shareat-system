/**
 * T-766 S2 - what a linked tablet is FOR, from its two switches. Pure, so the sign-in page and its tests cannot disagree:
 *  - `both`: Cashier sign-in, and a Clock in button beside it;
 *  - `cashier`: Cashier sign-in only (no Clock in button: the other job is off);
 *  - `clock`: the tablet has no cashier job, so `/sign-in` sends it to `/clock`;
 *  - `none`: linked, but no job yet.
 */
export type TabletJobs = 'both' | 'cashier' | 'clock' | 'none';

export function tabletJobs(posEnabled: boolean, clockLive: boolean): TabletJobs {
  if (posEnabled) return clockLive ? 'both' : 'cashier';
  return clockLive ? 'clock' : 'none';
}

export const NO_JOB_SENTENCE = 'This tablet is linked but has no job yet. Ask a manager.';
