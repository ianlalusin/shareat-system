/**
 * T-695 - "Permissions" on a person's page, ONE table (it replaces T-688's list AND the old "Capability grants" card). The same permission list as the job table (`../../capability-list.ts`,
 * one shared source), each row showing what this person holds at the store being looked at and across all their stores, with the sentence that says where it comes from.
 * The store is the top bar's (T-771 S5; no picker here). Everything that decides whether a change is allowed is in the domain (`setPersonPermission`, `applyPermissionReset`) and the
 * grant / block / unblock functions it calls; nothing here hides a rule - a switch that is disabled is a courtesy, the server action refuses the same change.
 */
import { can, holdsSuperAdminAuthority, type Role } from '@shareat/auth';
import { accessRepo } from '@shareat/db';
import { personHolds } from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import { loadPermissionRows } from '../../permissions/effective';
import { permissionSentence, roleTitle } from '../../permissions/sentence';
import { PersonTable, type PersonTableRow } from '../../permissions/PersonTable';
import { ResetModal, type ResetRow } from '../../permissions/ResetModal';
import { setPersonPermissionAction } from '../actions';
import { withOrgPrincipal } from '../lib';

export async function PermissionsSection({
  actor,
  personId,
  personName,
  role,
  stores,
  storeId,
  isSelf,
}: {
  actor: Actor;
  personId: string;
  personName: string;
  role: Role | null;
  stores: ReadonlyArray<{ id: string; name: string; inScope: boolean }>;
  /** The store being looked at; null when the person has none. */
  storeId: string | null;
  isSelf: boolean;
}) {
  const { rows, state, canChange, orgWide } = await withOrgPrincipal(actor.orgId, async (tx) => {
    const loaded = await loadPermissionRows(tx, actor, { personId, storeId });
    let may = !isSelf && role !== 'super_admin';
    if (may && role === 'admin') {
      const actorRole = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
      may = await holdsSuperAdminAuthority(tx, actor, actorRole);
    }
    // T-754: a reset line with no store on it is changed with the organisation-wide permission; without it the line is not offered.
    return { ...loaded, canChange: may, orgWide: await can(tx, actor, 'grant_capability', {}) };
  });
  const storeName = stores.find((s) => s.id === storeId)?.name ?? null;
  const here = { storeId, storeName };
  // T-771 S5: the top bar can sit on a store this person does not work at; the per-store switches are then read-only (nothing there to change), the org-wide ones stay.
  const offScope = storeId !== null && !stores.some((s) => s.id === storeId && s.inScope);
  const offScopeSentence = `${personName} does not work at ${storeName ?? 'this store'}.`;
  const jobsHere = [...new Set(state.jobs.filter((j) => j.storeId === storeId).map((j) => j.positionName))];

  const tableRows: PersonTableRow[] = rows
    .filter((r) => r.scope !== 'platform')
    .map((r) => ({
      capability: r.capability,
      label: r.label,
      group: r.group,
      scope: r.scope,
      personHere: r.personHere,
      personAllStores: r.personAllStores,
      jobHere: r.jobHere,
      jobAllStores: r.jobAllStores,
      changed: r.exceptions.length > 0,
      handGrantAllStores: r.exceptions.some((e) => e.kind === 'grant' && e.storeId === null),
      sentence: permissionSentence(r, here),
    }));

  const resetRows: ResetRow[] = rows.flatMap((r) =>
    r.exceptions
      .filter((e) => (r.scope === 'store' ? e.storeId === storeId || (e.kind === 'grant' && e.storeId === null) : e.storeId === null))
      .filter((e) => e.storeId !== null || orgWide)
      .map((e) => {
        const at = r.scope === 'store' ? storeId : null;
        return {
          key: `${personId}|${e.kind}|${e.id}`,
          label: r.label,
          where: e.storeId === null ? (r.scope === 'store' ? 'All stores' : 'Whole organization') : (storeName ?? 'This store'),
          now: personHolds(state, r.capability, at) ? ('On' as const) : ('Off' as const),
          after: personHolds(state, r.capability, at, new Set([e.id])) ? ('On' as const) : ('Off' as const),
        };
      }),
  );

  return (
    <section id="permissions" className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-medium">Permissions</h2>
          <p className="text-sm text-muted">
            Jobs: {jobsHere.length > 0 ? jobsHere.join(', ') : 'none here'} · Role: {role ? roleTitle(role) : 'none'}
          </p>
        </div>
        {canChange && (
          <ResetModal mode="person" rows={resetRows} hidden={{ personId, ...(storeId ? { storeId } : {}) }} />
        )}
      </div>
      {isSelf && <p className="text-xs text-warning-ink">This is you. You cannot change your own permissions — ask another admin.</p>}
      {role === 'super_admin' && <p className="text-xs text-muted">A Super admin can never be blocked from a permission.</p>}
      {offScope && <p className="text-sm text-muted">{offScopeSentence}</p>}
      <PersonTable
        personId={personId}
        storeId={storeId}
        rows={tableRows}
        action={setPersonPermissionAction}
        hereBlockedBecause={offScope ? offScopeSentence : null}
        blockedBecause={canChange ? null : isSelf ? 'You cannot change your own permissions' : 'You may not change this person’s permissions'}
      />
    </section>
  );
}
