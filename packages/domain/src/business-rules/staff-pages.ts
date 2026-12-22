/**
 * DB-free registry of ERP pages that an admin can show or hide per role (`Settings > Staff pages`).
 *
 * Two hierarchical switches per page: "Managers" and "Staff". Admins (`admin`, `super_admin`) always see the page; a `manager` sees it while
 * Managers is ON; a `staff` person sees it only while Staff AND Managers are both ON (Staff ON implies Managers ON).
 * Adding another switchable page is two flag rules in `./registry.ts` plus one entry here. State is stored in `business_rule_values`
 * (zero DB migration, append-only history, audited as `business_rule.changed`). Default is ON (`'1'`).
 */
import type { BusinessRuleKey } from './registry';

export interface StaffPageSwitch {
  readonly key: string;
  /** The "Staff" flag rule. */
  readonly ruleKey: BusinessRuleKey;
  /** The "Managers" flag rule. */
  readonly managersRuleKey: BusinessRuleKey;
  readonly route: string;
  readonly label: string;
  readonly description: string;
}

export const STAFF_PAGE_SWITCHES: readonly StaffPageSwitch[] = [
  {
    key: 'leave',
    ruleKey: 'pages.leave_visible_to_staff',
    managersRuleKey: 'pages.leave_visible_to_managers',
    route: '/attendance/leave',
    label: 'Leave',
    description: 'Off hides the Leave page, its export, the dashboard tiles and leave on the attendance review.',
  },
] as const;

export const STAFF_PAGE_RULE_KEYS: readonly BusinessRuleKey[] = STAFF_PAGE_SWITCHES.flatMap((s) => [s.managersRuleKey, s.ruleKey]);

/** Match a route (stripping any query string) to its registered switch, including nested routes like `/attendance/leave/export`. */
export function staffPageSwitchForRoute(route: string): StaffPageSwitch | null {
  const path = route.split('?')[0] ?? '';
  for (const sw of STAFF_PAGE_SWITCHES) {
    if (path === sw.route || path.startsWith(`${sw.route}/`)) return sw;
  }
  return null;
}

/** What one page's two switches say. `staff` is already ANDed with `managers`, so it never reads ON while managers is OFF. */
export interface StaffPageState {
  readonly managers: boolean;
  readonly staff: boolean;
}

export type StaffPageAudience = 'everyone' | 'managers' | 'admins';

/** The one place the hierarchy lives: Staff counts only while Managers is ON. */
export function normaliseStaffPageState(managers: boolean, staff: boolean): StaffPageState {
  return { managers, staff: staff && managers };
}

/** The plain line the read view shows. */
export function staffPageAudience(state: StaffPageState): StaffPageAudience {
  return state.managers && state.staff ? 'everyone' : state.managers ? 'managers' : 'admins';
}

/** THE helper every layer asks (sidebar, page, export, actions, tiles, attendance review, daily review, upload). Admins always; a role not known is treated as staff. */
export function canSeeStaffPage(role: string | null | undefined, state: StaffPageState): boolean {
  if (role === 'super_admin' || role === 'admin') return true;
  if (role === 'manager') return state.managers;
  return state.managers && state.staff;
}

/** The routes this role may NOT see, given each page's state (keyed by route). Empty when nothing is turned off for the role. */
export function hiddenRoutesForRole(role: string | null | undefined, states: ReadonlyMap<string, StaffPageState>): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const [route, state] of states) if (!canSeeStaffPage(role, state)) hidden.add(route);
  return hidden;
}

/** True when `href` is not hidden by `hiddenRoutes`. When `hiddenRoutes` is omitted or empty, everything is visible. */
export function staffRouteVisible(href: string, hiddenRoutes?: ReadonlySet<string>): boolean {
  if (!hiddenRoutes || hiddenRoutes.size === 0) return true;
  const sw = staffPageSwitchForRoute(href);
  return !sw || !hiddenRoutes.has(sw.route);
}
