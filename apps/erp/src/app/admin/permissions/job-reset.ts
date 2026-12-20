/**
 * T-695 - the rows of the job table's "Apply to everyone in this job" window: every current holder of the job at this store, times each of their personal exceptions on a permission this job
 * covers. People the signed-in person may not change (themselves, a Super admin, an Admin without a Super-admin authority) are left out, so a batch is never refused whole for them.
 */
import { can, capabilityTitle, type Actor, type Capability } from '@shareat/auth';
import { personsRepo, positionDefaultsRepo, type Tx } from '@shareat/db';
import { loadPersonPermissionState, personHolds } from '@shareat/domain';
import { actorMayChange } from './effective';
import type { ResetRow } from './ResetModal';

export async function jobResetRows(tx: Tx, actor: Actor, input: { storeId: string; storeName: string; positionId: string; covered: ReadonlySet<Capability> }): Promise<{ rows: ResetRow[]; skipped: number }> {
  const holderIds = await positionDefaultsRepo.openEmploymentPersonIdsForPosition(tx, { storeId: input.storeId, positionId: input.positionId });
  const rows: ResetRow[] = [];
  // T-754: a grant or block with no store on it is reset with the organisation-wide permission; without it those lines are left out so the batch is not refused whole.
  const orgWide = await can(tx, actor, 'grant_capability', {});
  let skipped = 0;
  for (const personId of holderIds) {
    if (!(await actorMayChange(tx, actor, personId))) {
      if (personId !== actor.personId) skipped++;
      continue;
    }
    const state = await loadPersonPermissionState(tx, actor.orgId, personId);
    const name = (await personsRepo.getPersonById(tx, actor.orgId, personId))?.displayName ?? 'Someone';
    const mine: ResetRow[] = [];
    const push = (kind: 'grant' | 'block', id: string, capability: Capability, storeId: string | null, scopeStore: boolean) => {
      if (storeId === null && !orgWide) return;
      const at = scopeStore ? input.storeId : null;
      mine.push({
        key: `${personId}|${kind}|${id}`,
        personName: name,
        label: capabilityTitle(capability),
        where: storeId === null ? (scopeStore ? 'All stores' : 'Whole organization') : input.storeName,
        now: personHolds(state, capability, at) ? 'On' : 'Off',
        after: personHolds(state, capability, at, new Set([id])) ? 'On' : 'Off',
      });
    };
    for (const g of state.grants) {
      const cap = g.grantName as Capability;
      if (g.grantSource === 'grant' && input.covered.has(cap) && (g.storeId === null || g.storeId === input.storeId)) push('grant', g.id, cap, g.storeId, true);
    }
    for (const b of state.blocks) {
      const cap = b.capability as Capability;
      if (input.covered.has(cap) && (b.storeId === input.storeId || b.storeId === null)) push('block', b.id, cap, b.storeId, b.storeId !== null);
    }
    rows.push(...mine);
  }
  return { rows, skipped };
}
