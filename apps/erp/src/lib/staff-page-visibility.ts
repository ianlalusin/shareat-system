/**
 * Per-request helpers for admin-controlled staff page visibility switches (`Settings > Staff pages`).
 *
 * Non-negotiable rule: hiding a sidebar link is presentation only. These helpers back ALL four layers:
 *   1. Sidebar navigation (`AppShell.tsx`)
 *   2. Direct URL page access (`page-access.tsx`) and route handlers (`export/route.ts`)
 *   3. Server Actions (`actions.ts` — always use `canActOnStaffRoute`, uncached)
 *   4. Dashboard tiles (`dashboard/tiles.tsx` and `WelcomeFallback.tsx`)
 *
 * Admins (`admin` and `super_admin`, checked via `isOrgWideRole` -> `isAdministrative`) always keep access.
 */
import type { Actor } from '@shareat/auth';
import { isRouteHiddenForNonAdmins, readHiddenStaffRoutes, staffPageSwitchForRoute } from '@shareat/domain';
import { withOrgPrincipal } from '../app/expenses/lib';
import { isOrgWideRole } from './can-read-at-store';
import { requestMemo } from './request-memo';

/** Routes turned off for non-admin staff in this org, read once per request. */
export const hiddenStaffRoutesFor = requestMemo((orgId: string): Promise<ReadonlySet<string>> =>
  withOrgPrincipal(orgId, (tx) => readHiddenStaffRoutes(tx, orgId)),
);

const isAdminRoleFor = requestMemo((orgId: string, personId: string): Promise<boolean> =>
  withOrgPrincipal(orgId, (tx) => isOrgWideRole(tx, { orgId, personId } as Actor)),
);

/** Routes hidden from THIS viewer. Returns an empty set when nothing is turned off or the viewer is an admin. */
export async function hiddenRoutesForViewer(actor: Actor): Promise<ReadonlySet<string>> {
  const hidden = await hiddenStaffRoutesFor(actor.orgId);
  if (hidden.size === 0) return hidden;
  if (await isAdminRoleFor(actor.orgId, actor.personId)) return new Set();
  return hidden;
}

/** True when THIS viewer may see/open `route`. Zero DB queries for routes without a registered switch. */
export async function canSeeStaffRoute(actor: Actor, route: string): Promise<boolean> {
  const sw = staffPageSwitchForRoute(route);
  if (!sw) return true;
  const hidden = await hiddenStaffRoutesFor(actor.orgId);
  if (!hidden.has(sw.route)) return true;
  return isAdminRoleFor(actor.orgId, actor.personId);
}

/** Uncached check for Server Actions and Route Handlers so a freshly toggled switch takes effect immediately. */
export async function canActOnStaffRoute(actor: Actor, route: string): Promise<boolean> {
  const sw = staffPageSwitchForRoute(route);
  if (!sw) return true;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    if (!(await isRouteHiddenForNonAdmins(tx, actor.orgId, sw.route))) return true;
    return isOrgWideRole(tx, actor);
  });
}
