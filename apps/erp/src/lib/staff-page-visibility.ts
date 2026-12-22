/**
 * Per-request helpers for the admin-controlled page switches (`Settings > Staff pages`): two hierarchical switches per page, Managers and Staff.
 *
 * Non-negotiable rule: hiding a sidebar link is presentation only. These helpers back ALL the layers, and every one decides through the SAME
 * domain helper, `canSeeStaffPage(role, state)` (admins always; managers while Managers is ON; staff while Staff AND Managers are ON):
 *   1. Sidebar navigation (`AppShell.tsx`)
 *   2. Direct URL page access (`page-access.tsx`), route handlers (`export/route.ts`) and the leave upload (`files/upload/route.ts`)
 *   3. Server Actions (`actions.ts` — always use `canActOnStaffRoute`, uncached)
 *   4. Dashboard tiles (`dashboard/tiles.tsx`, `WelcomeFallback.tsx`), the attendance review's leave grid and the daily review's record link
 */
import { isAdministrative, type Actor } from '@shareat/auth';
import { canSeeStaffPage, hiddenRoutesForRole, readStaffPageStates, staffPageAudience, staffPageSwitchForRoute, type StaffPageAudience, type StaffPageState } from '@shareat/domain';
import { withOrgPrincipal } from '../app/expenses/lib';
import { roleOf } from './can-read-at-store';
import { requestMemo } from './request-memo';

/** Each switched page's state in this org (keyed by route), read once per request. */
export const staffPageStatesFor = requestMemo((orgId: string): Promise<ReadonlyMap<string, StaffPageState>> =>
  withOrgPrincipal(orgId, (tx) => readStaffPageStates(tx, orgId)),
);

const roleFor = requestMemo((orgId: string, personId: string): Promise<string | undefined> =>
  withOrgPrincipal(orgId, (tx) => roleOf(tx, { orgId, personId } as Actor)),
);

const EVERYONE_SEES: StaffPageState = { managers: true, staff: true };
const allOn = (states: ReadonlyMap<string, StaffPageState>): boolean => [...states.values()].every((s) => s.managers && s.staff);

/** Routes hidden from THIS viewer. Empty (and no role lookup) when every page is on for everyone. */
export async function hiddenRoutesForViewer(actor: Actor): Promise<ReadonlySet<string>> {
  const states = await staffPageStatesFor(actor.orgId);
  if (allOn(states)) return new Set();
  return hiddenRoutesForRole(await roleFor(actor.orgId, actor.personId), states);
}

/** True when THIS viewer may see/open `route`. Zero DB queries for routes without a registered switch. */
export async function canSeeStaffRoute(actor: Actor, route: string): Promise<boolean> {
  const sw = staffPageSwitchForRoute(route);
  if (!sw) return true;
  const state = (await staffPageStatesFor(actor.orgId)).get(sw.route) ?? EVERYONE_SEES;
  if (state.managers && state.staff) return true;
  return canSeeStaffPage(await roleFor(actor.orgId, actor.personId), state);
}

/** Uncached check for Server Actions and Route Handlers so a freshly toggled switch takes effect immediately. */
export async function canActOnStaffRoute(actor: Actor, route: string): Promise<boolean> {
  const sw = staffPageSwitchForRoute(route);
  if (!sw) return true;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const state = (await readStaffPageStates(tx, actor.orgId)).get(sw.route) ?? EVERYONE_SEES;
    if (state.managers && state.staff) return true;
    return canSeeStaffPage(await roleOf(tx, actor), state);
  });
}

/** For an ADMIN viewer only: who the page is limited to (so the page can say so), or null when it is open to everyone or the viewer is not an admin. */
export async function limitedAudienceForAdmin(actor: Actor, route: string): Promise<Exclude<StaffPageAudience, 'everyone'> | null> {
  const sw = staffPageSwitchForRoute(route);
  if (!sw) return null;
  const audience = staffPageAudience((await staffPageStatesFor(actor.orgId)).get(sw.route) ?? EVERYONE_SEES);
  if (audience === 'everyone') return null;
  return isAdministrative(await roleFor(actor.orgId, actor.personId)) ? audience : null;
}
