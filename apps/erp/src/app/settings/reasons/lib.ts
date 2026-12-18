/**
 * Server-only reads for `/settings/reasons`. T-741 S3.
 *
 * The page is gated by `manage_business_rules` (route-capability), and the list read asks the domain, which authorizes again. Every write is a domain function that authorizes first.
 */
import type { Actor } from '@shareat/auth';
import { listReasonOptions, type ReasonOptionView } from '@shareat/domain';
import { withOrgPrincipal } from '../../expenses/lib';

export { withOrgPrincipal };
export type { ReasonOptionView };

export async function loadReasons(actor: Actor): Promise<ReasonOptionView[]> {
  return withOrgPrincipal(actor.orgId, (tx) => listReasonOptions(tx, actor));
}
