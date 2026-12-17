/**
 * T-701: the tabs of the one Prices page. Each tab names the capability that opens it (R8); a tab the person cannot use is not drawn,
 * and the page needs at least one. S1 has the Menu tab; S2 adds Branch (manage_price_lists, an org-wide right); S3 adds Price setups (the same right).
 * `scope`: 'store' = asked at each store the person holds; 'org' = asked once for the whole organisation.
 */
import type { Capability } from '@shareat/auth';

export const PRICE_TABS = [
  { key: 'menu', label: 'Menu', capability: 'set_menu_price', scope: 'store' },
  { key: 'branch', label: 'Branch', capability: 'manage_price_lists', scope: 'org' },
  { key: 'setups', label: 'Price setups', capability: 'manage_price_lists', scope: 'org' },
] as const satisfies readonly { key: string; label: string; capability: Capability; scope: 'store' | 'org' }[];

export type PriceTabKey = (typeof PRICE_TABS)[number]['key'];

/** The tab to draw: the asked-for key if the person may use it, else the first they may use; undefined when they may use none. */
export function pickPriceTab(asked: string | undefined, allowed: readonly PriceTabKey[]): PriceTabKey | undefined {
  return allowed.find((k) => k === asked) ?? allowed[0];
}
