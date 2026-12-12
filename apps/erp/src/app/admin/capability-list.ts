/**
 * T-688 R7 - the ONE list of permissions an administrator can give, shared by BOTH screens: the global Access defaults grid (`/admin/access-defaults`) and a person's own
 * access screen (`/admin/users/[personId]`). Ian, 5 Dec 2026: "make sure all global permissions are mirrored 1 is to 1 to profile permissions". Same set, same names, same groups, same order -
 * neither screen keeps a second list; both import `gridCapabilityGroups` from here (a guard test fails if either stops doing so, or if the two renderings ever differ).
 * Pure: no database, no request input.
 */
import { OFFERABLE_TO_POSITIONS } from '@shareat/domain';
import { CAPABILITY_AREA, CAPABILITY_AREAS, CAPABILITY_AREA_LABEL, CAPABILITY_MATRIX, CAPABILITY_SCOPE, type Capability, type CapabilityArea } from '@shareat/auth';


/** T-283's `GrantPicker` shape, reused rather than reinvented (RULES §3). */
export const SCOPE_ORDER = ['store', 'org', 'platform'] as const;

export const SCOPE_NOTE: Record<(typeof SCOPE_ORDER)[number], string> = {
  store: 'Works only at the stores the person is assigned to.',
  org: 'Works across the whole organization, in every store.',
  platform: 'Works across organizations. Super admin only.',
};

export interface GridCapability {
  readonly capability: Capability;
  /** `CAPABILITY_MATRIX[capability].staff` — every staff member already holds this through the
   *  role matrix. Rendered TICKED and DISABLED (§C6: "shown, not hidden"), never omitted. */
  readonly inherited: boolean;
}

export interface GridAreaGroup {
  readonly area: CapabilityArea;
  readonly label: string;
  readonly capabilities: readonly GridCapability[];
}

export interface GridScopeGroup {
  readonly scope: (typeof SCOPE_ORDER)[number];
  readonly note: string;
  readonly areas: readonly GridAreaGroup[];
}

/**
 * §T1.1/§T1.2 — the grid offers exactly the capabilities outside the three excluded sets
 * (T-289 §C10), grouped by `CAPABILITY_SCOPE` in `store` → `org` → `platform` order (T-283's
 * `GrantPicker` shape), THEN by `CAPABILITY_AREA` in `CAPABILITY_AREAS` order (T-337 — "group the
 * access like sales, inventory, customer, attendance etc., keep the store and org scope
 * groupings"). `capabilities` lives on the AREA group only, never flat on the scope group too —
 * one representation, so a reader cannot render from the stale one (T-337 §2).
 * ⚠️ **T-318 (2026-09-16):** the ~21 capabilities `staff` used to hold automatically are INCLUDED
 * here same as ever — this derivation never excluded them — but they no longer render `inherited`:
 * `CAPABILITY_MATRIX[c].staff` is false for all 96 now, so every one is a live, position-granted
 * TOGGLE like the other 75. `inherited` stays derived below rather than deleted (D2's ruling) — it
 * is correct logic that is currently vacuous, and the only thing standing between this screen and
 * a silent lie if a `staff` cell is ever set back to `true`.
 *
 * ⚠️ The `platform` group always ends up with zero areas on this screen (both platform-scoped
 * capabilities are already inside `SUPER_ADMIN_ONLY_CAPABILITIES`, so neither is offerable) —
 * `SCOPE_ORDER`'s three keys stay in the returned array regardless, so their order stays stable
 * and testable; the page skips rendering a scope with no areas. Same reasoning empties `franchise`
 * out of every scope's `areas` (T-337 §1: its two members are platform-scoped AND
 * super-admin-only).
 */
/** T-695 - the title both permission tables give an area: an area that exists at both store level and organisation level is two groups, told apart here (so the person table and the job table list them identically). */
export function areaTitle(scope: (typeof SCOPE_ORDER)[number], label: string): string {
  return scope === 'store' ? label : scope === 'org' ? `${label} (all stores)` : `${label} (platform)`;
}

export function gridCapabilityGroups(): GridScopeGroup[] {
  return SCOPE_ORDER.map((scope) => {
    const offerableInScope = OFFERABLE_TO_POSITIONS.filter((c) => CAPABILITY_SCOPE[c] === scope);
    const areas: GridAreaGroup[] = CAPABILITY_AREAS.map((area) => ({
      area,
      label: CAPABILITY_AREA_LABEL[area],
      capabilities: offerableInScope
        .filter((c) => CAPABILITY_AREA[c] === area)
        .map((c) => ({ capability: c, inherited: CAPABILITY_MATRIX[c].staff })),
    })).filter((a) => a.capabilities.length > 0);
    return { scope, note: SCOPE_NOTE[scope], areas };
  });
}
