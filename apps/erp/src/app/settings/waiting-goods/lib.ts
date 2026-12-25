import { storesRepo } from '@shareat/db';
import { withOrgPrincipal } from '../../expenses/lib';

export async function alertHours(orgId: string, storeId: string): Promise<number | null> {
  return withOrgPrincipal(orgId, (tx) => storesRepo.getReceivingAlertHours(tx, orgId, storeId));
}
