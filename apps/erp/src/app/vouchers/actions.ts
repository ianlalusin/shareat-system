'use server';

/**
 * Server actions for `/vouchers`. T-729 S3. The gate (`manage_vouchers`) and every refusal sentence live in the domain; an action reads the form, calls once in one transaction
 * and redirects AFTER its `try`.
 */
import { assertFieldRules, cancelVoucher, cancelVoucherBatch, issueVoucherBatch, voucherIssueOptions } from '@shareat/domain';
import { VOUCHER_ISSUE_RULES } from '@shareat/domain/field-rules';
import { refuse } from '@shareat/db';
import { revalidatePath } from 'next/cache';
import { requireActor } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withActorPrincipal } from '../expenses/lib';

const PAGE = '/vouchers';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function issueVouchersAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  let batchId: string;
  let issued: number;
  try {
    ({ batchId, issued } = await withActorPrincipal(actor.orgId, actor.personId, async (tx) => {
      const options = await voucherIssueOptions(tx, actor);
      const checked = assertFieldRules(VOUCHER_ISSUE_RULES, fd);
      const typed = (checked.itemName ?? '').toLowerCase();
      const hits = options.items.filter((i) => i.name.toLowerCase() === typed);
      if (hits.length !== 1) throw refuse('voucher: item not matched', typed === '' ? 'Pick the free item from the list.' : 'Pick the free item from the list. That name does not match one menu item.');
      const allStores = str(fd, 'stores') !== 'pick';
      return issueVoucherBatch(tx, actor, {
        reason: str(fd, 'reason') as 'promo' | 'complaint',
        name: checked.name ?? '',
        gives: 'items',
        items: [{ menuItemId: hits[0]!.id, qty: 1 }],
        storeIds: allStores ? null : fd.getAll('storeId').filter((s): s is string => typeof s === 'string'),
        // The last day counts in full: valid until the end of that day, Manila time.
        expiresAt: new Date(`${checked.expiresOn}T23:59:59+08:00`),
        count: Number(checked.count),
      });
    }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { ok: `${issued} ${issued === 1 ? 'voucher is' : 'vouchers are'} ready. Print them or download the list.` });
}

export async function cancelVoucherAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const batchId = str(fd, 'batchId');
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) => cancelVoucher(tx, actor, { voucherId: str(fd, 'voucherId') }));
  } catch (err) {
    return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { ok: 'That voucher is cancelled. It can no longer be used.' });
}

export async function cancelBatchAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const batchId = str(fd, 'batchId');
  let cancelled: number;
  try {
    ({ cancelled } = await withActorPrincipal(actor.orgId, actor.personId, (tx) => cancelVoucherBatch(tx, actor, { batchId })));
  } catch (err) {
    return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { ok: `${cancelled} unused ${cancelled === 1 ? 'voucher is' : 'vouchers are'} cancelled. Used ones are untouched.` });
}
