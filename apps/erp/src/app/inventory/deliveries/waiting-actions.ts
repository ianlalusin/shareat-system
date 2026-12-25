'use server';

/** T-785 S2 — the manager's four choices on the Waiting tab. Thin: the domain authorizes and decides. */
import { revalidatePath } from 'next/cache';
import { can, verifyAdminApproval } from '@shareat/auth';
import { assertFieldRules, ignoreDifference, resolveMissing, resolveSupplierOwes, resolveWrongEntry } from '@shareat/domain';
import { stockPutawayRepo } from '@shareat/db';
import { INVENTORY_DELIVERY_VOID_RULES, INVENTORY_WAITING_RULES } from '@shareat/domain/field-rules';
import { recordApproval } from '@/lib/destructive';
import { redirectWithFlash } from '@/lib/flash';
import { errorMessage } from '@/lib/constraint-messages';
import { requireActor } from '../../../lib/session';
import { withOrgPrincipal } from './lib';

const PAGE = '/inventory/deliveries';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

const back = (fd: FormData) => ({ store: str(fd, 'storeId'), tab: 'waiting' });

export async function supplierOwesAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // The field check only for a caller the domain would let in; anyone else is refused by that gate first.
      if (await can(tx, actor, 'commit_count', { storeId: str(fd, 'storeId') })) assertFieldRules(INVENTORY_WAITING_RULES, fd);
      await resolveSupplierOwes(tx, actor, { countId: str(fd, 'countId'), reason: str(fd, 'reason') });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, back(fd), { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  revalidatePath('/inventory');
  return await redirectWithFlash(PAGE, back(fd), { ok: 'Returned to the supplier.' });
}

export async function missingAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withOrgPrincipal(actor.orgId, (tx) => resolveMissing(tx, actor, { countId: str(fd, 'countId') }));
  } catch (err) {
    return await redirectWithFlash(PAGE, back(fd), { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  revalidatePath('/inventory');
  return await redirectWithFlash(PAGE, back(fd), { ok: 'Written off as missing.' });
}

export async function wrongEntryAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    // Voiding a delivery takes an administrator's PIN wherever it is done (T-412 Tier P).
    const count = await withOrgPrincipal(actor.orgId, (tx) => stockPutawayRepo.getCountForUpdate(tx, actor.orgId, str(fd, 'countId')));
    if (!count?.deliveryId) throw new Error('There is no delivery to void.');
    assertFieldRules(INVENTORY_DELIVERY_VOID_RULES, fd);
    const approval = await verifyAdminApproval(null, { actor, storeId: count.storeId, pin: str(fd, 'adminPin'), capability: 'void_supplier_invoice' });
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await resolveWrongEntry(tx, actor, { countId: count.id, reason: str(fd, 'reason') });
      await recordApproval(tx, actor, approval, { capability: 'void_supplier_invoice', entityType: 'delivery', entityId: count.deliveryId!, storeId: count.storeId });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, back(fd), { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  revalidatePath('/inventory');
  return await redirectWithFlash(PAGE, back(fd), { ok: 'Delivery voided. Record it again.' });
}

export async function ignoreDifferenceAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'commit_count', { storeId: str(fd, 'storeId') })) assertFieldRules(INVENTORY_WAITING_RULES, fd);
      await ignoreDifference(tx, actor, { countId: str(fd, 'countId'), reason: str(fd, 'reason') });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, back(fd), { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  revalidatePath('/inventory');
  return await redirectWithFlash(PAGE, back(fd), { ok: 'Ignored.' });
}
