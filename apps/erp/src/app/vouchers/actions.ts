'use server';

/**
 * Server actions for `/vouchers`. T-729 S3, T-801. The gate (`manage_vouchers`) and every refusal sentence live in the domain; an action reads the form, calls once in one transaction
 * and redirects AFTER its `try`. A refused save that must keep what was typed comes back as a RESULT, so the window stays as it is.
 */
import { assertFieldRules, cancelVoucher, cancelVoucherBatch, issueVoucherBatch, retireVoucherTermsTemplate, saveVoucherTermsTemplate, updateVoucherBatchTerms, voucherIssueOptions, type IssueVoucherBatchInput } from '@shareat/domain';
import { VOUCHER_ISSUE_RULES } from '@shareat/domain/field-rules';
import { refuse } from '@shareat/db';
import { revalidatePath } from 'next/cache';
import { requireActor } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withActorPrincipal } from '../expenses/lib';

const PAGE = '/vouchers';

export type VoucherSaveResult = { ok: false; error: string };
export type TemplateSaveResult = { ok: true; id: string; updated: boolean } | VoucherSaveResult;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

const strs = (fd: FormData, key: string): string[] => fd.getAll(key).filter((s): s is string => typeof s === 'string').map((s) => s.trim());

export async function issueVouchersAction(fd: FormData): Promise<VoucherSaveResult> {
  const actor = await requireActor(PAGE);
  let batchId: string;
  let issued: number;
  try {
    ({ batchId, issued } = await withActorPrincipal(actor.orgId, actor.personId, async (tx) => {
      const options = await voucherIssueOptions(tx, actor);
      const checked = assertFieldRules(VOUCHER_ISSUE_RULES, fd);
      const gives = str(fd, 'gives') as IssueVoucherBatchInput['gives'];
      const quantities = strs(fd, 'itemQty');
      const items = gives === 'items' ? strs(fd, 'itemName').map((typed, n) => {
        const hits = options.items.filter((i) => i.name.toLowerCase() === typed.toLowerCase());
        if (hits.length !== 1) throw refuse('voucher: item not matched', typed === '' ? 'Pick the free item from the list.' : `Pick the free item from the list. "${typed}" does not match one menu item.`);
        return { menuItemId: hits[0]!.id, qty: Number(quantities[n]) };
      }) : undefined;
      return issueVoucherBatch(tx, actor, {
        reason: str(fd, 'reason') as 'promo' | 'complaint',
        name: checked.name ?? '',
        gives,
        ...(items ? { items } : {}),
        ...(gives === 'percent' ? { value: str(fd, 'percent'), maxOff: str(fd, 'maxOff'), minBill: str(fd, 'minBill') } : {}),
        ...(gives === 'fixed' ? { value: str(fd, 'amountOff'), minBill: str(fd, 'minBill') } : {}),
        terms: str(fd, 'terms'),
        storeIds: str(fd, 'stores') !== 'pick' ? null : strs(fd, 'storeId'),
        // The last day counts in full: valid until the end of that day, Manila time.
        expiresAt: new Date(`${checked.expiresOn}T23:59:59+08:00`),
        count: Number(checked.count),
      });
    }));
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { ok: `${issued} ${issued === 1 ? 'voucher is' : 'vouchers are'} ready. Print them or download the list.` });
}

export async function saveTermsTemplateAction(input: { id?: string; name: string; body: string }): Promise<TemplateSaveResult> {
  const actor = await requireActor(PAGE);
  try {
    const r = await withActorPrincipal(actor.orgId, actor.personId, (tx) =>
      saveVoucherTermsTemplate(tx, actor, { ...(typeof input?.id === 'string' ? { id: input.id } : {}), name: String(input?.name ?? ''), body: String(input?.body ?? '') }),
    );
    revalidatePath(PAGE);
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function retireTermsTemplateAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) => retireVoucherTermsTemplate(tx, actor, { id: str(fd, 'id') }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: 'That template is retired. Vouchers already issued keep their terms.' });
}

export async function editBatchTermsAction(fd: FormData): Promise<VoucherSaveResult> {
  const actor = await requireActor(PAGE);
  const batchId = str(fd, 'batchId');
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) => updateVoucherBatchTerms(tx, actor, { batchId, terms: str(fd, 'terms') }));
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  revalidatePath(`${PAGE}/${batchId}`);
  return await redirectWithFlash(`${PAGE}/${batchId}`, {}, { ok: 'The terms are saved.' });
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
