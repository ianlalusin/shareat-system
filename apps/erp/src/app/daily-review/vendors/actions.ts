'use server';

/**
 * Server action for `/daily-review/vendors`: "Reviewed". It changes nothing about the customer or supplier; the gate (`approve_supplier`) is inside `acknowledgeAddedVendor`.
 */
import { acknowledgeAddedVendor } from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { withOrgPrincipal } from './lib';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function reviewAddedVendorAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const type = str(formData, 'type');
  const nav = { from: str(formData, 'from'), to: str(formData, 'to'), status: str(formData, 'status') };
  try {
    if (type !== 'customer' && type !== 'supplier') throw new Error('That is neither a customer nor a supplier.');
    await withOrgPrincipal(actor.orgId, (tx) => acknowledgeAddedVendor(tx, actor, { type, id: str(formData, 'id'), note: str(formData, 'note') || null }));
  } catch (err) {
    return await redirectWithFlash('/daily-review/vendors', nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/daily-review/vendors', nav, { ok: 'Marked as reviewed. The record is unchanged.' });
}