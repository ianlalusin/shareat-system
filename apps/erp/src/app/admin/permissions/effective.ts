/**
 * T-695 - the rows of the person table, in the shared permission-list order (`../capability-list.ts`, the same list the job table renders). Built from reads that already exist
 * (`loadPersonPermissionState` in the domain: role, the jobs' defaults, hand grants, blocks); the rule for what a person holds is `personHolds`, pinned equal to `heldCapabilities`.
 */
import { capabilityTitle, holdsSuperAdminAuthority, type Actor } from '@shareat/auth';
import { computePermissionRows, loadPersonPermissionState, type PermissionRowData, type PersonPermissionState } from '@shareat/domain';
import { accessRepo, type Tx } from '@shareat/db';
import { areaTitle, gridCapabilityGroups } from '../capability-list';

export interface PermissionRow extends PermissionRowData {
  readonly label: string;
  readonly group: string;
}

/** The permission list in screen order, with the group each belongs to (area label). Built once. */
export const PERMISSION_LIST = gridCapabilityGroups()
  .flatMap((g) => g.areas.map((a) => a.capabilities.map((c) => ({ capability: c.capability, group: areaTitle(g.scope, a.label) }))))
  .flat();

export function rowsFromState(state: PersonPermissionState, storeId: string | null): PermissionRow[] {
  const data = computePermissionRows(state, PERMISSION_LIST.map((p) => p.capability), storeId);
  return data.map((r, i) => ({ ...r, label: capabilityTitle(r.capability), group: PERMISSION_LIST[i]!.group }));
}

export async function loadPermissionRows(tx: Tx, actor: Actor, input: { personId: string; storeId: string | null }): Promise<{ rows: PermissionRow[]; state: PersonPermissionState }> {
  const state = await loadPersonPermissionState(tx, actor.orgId, input.personId);
  return { rows: rowsFromState(state, input.storeId), state };
}

/** May this actor change this person's permissions? The same rule the domain enforces (not self, never a Super admin, an Admin only by a Super-admin authority). Used to hide controls and to leave such people out of a batch; the domain still refuses. */
export async function actorMayChange(tx: Tx, actor: Actor, personId: string): Promise<boolean> {
  if (actor.personId === personId) return false;
  const target = (await accessRepo.activeRoleForPerson(tx, personId, actor.orgId))?.role;
  if (target === 'super_admin') return false;
  if (target === 'admin') {
    const actorRole = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
    return holdsSuperAdminAuthority(tx, actor, actorRole);
  }
  return true;
}
