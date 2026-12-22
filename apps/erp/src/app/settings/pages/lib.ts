/**
 * Server-only reads for `/settings/pages`.
 *
 * `requirePageAccess('/settings/pages')` (`manage_business_rules`, admin only) gates the page, and `listStaffPageSwitches` checks the same
 * capability inside the domain.
 */
import type { Actor } from '@shareat/auth';
import { listStaffPageSwitches, type StaffPageSwitchState } from '@shareat/domain';
import { withOrgPrincipal } from '../../expenses/lib';

export { withOrgPrincipal };

export async function loadStaffPageSwitches(actor: Actor): Promise<StaffPageSwitchState[]> {
  return withOrgPrincipal(actor.orgId, (tx) => listStaffPageSwitches(tx, actor));
}
