/**
 * DB-free registry of ERP pages that an admin can turn on or off for non-admin staff (`Settings > Staff pages`).
 *
 * Adding another switchable page is one flag rule in `./registry.ts` plus one entry here. State is stored in `business_rule_values`
 * (zero DB migration, append-only history, audited as `business_rule.changed`). Default is ON (`'1'`).
 */
import type { BusinessRuleKey } from './registry';

export interface StaffPageSwitch {
  readonly key: string;
  readonly ruleKey: BusinessRuleKey;
  readonly route: string;
  readonly label: string;
  readonly description: string;
}

export const STAFF_PAGE_SWITCHES: readonly StaffPageSwitch[] = [
  {
    key: 'leave',
    ruleKey: 'pages.leave_visible_to_staff',
    route: '/attendance/leave',
    label: 'Leave',
    description: 'Let non-admin staff see and use the Leave page, dashboard leave tiles, and leave requests. When off, only admins can open it.',
  },
] as const;

export const STAFF_PAGE_RULE_KEYS: readonly BusinessRuleKey[] = STAFF_PAGE_SWITCHES.map((s) => s.ruleKey);

/** Match a route (stripping any query string) to its registered switch, including nested routes like `/attendance/leave/export`. */
export function staffPageSwitchForRoute(route: string): StaffPageSwitch | null {
  const path = route.split('?')[0] ?? '';
  for (const sw of STAFF_PAGE_SWITCHES) {
    if (path === sw.route || path.startsWith(`${sw.route}/`)) return sw;
  }
  return null;
}

/** True when `href` is not hidden by `hiddenRoutes`. When `hiddenRoutes` is omitted or empty, everything is visible. */
export function staffRouteVisible(href: string, hiddenRoutes?: ReadonlySet<string>): boolean {
  if (!hiddenRoutes || hiddenRoutes.size === 0) return true;
  const sw = staffPageSwitchForRoute(href);
  return !sw || !hiddenRoutes.has(sw.route);
}
