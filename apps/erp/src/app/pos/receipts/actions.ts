'use server';

/**
 * T-623 - the manager marks a wallet payment "to check" as checked (they saw the money arrive). No pairing, online only: the T-623 domain function authorizes
 * `approve_pos_correction` at the store and owns every refusal sentence. ⛔ No rule here. A domain refusal comes back as a RESULT, never a thrown error.
 */
import { checkWalletPayment, receiptPaperOf, recordReceiptReprint, type listTodaysSalesReceipts, type ReceiptPaper } from '@shareat/domain';
import { tabletPairing } from '@/lib/pos-api';
import { splitPaper } from './receipt-paper-view';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

export type CheckResult = { ok: true } | { ok: false; error: string };

export async function checkWalletPaymentAction(input: { storeId: string; paymentId: string }): Promise<CheckResult> {
  const actor = await requireActor('/pos/receipts');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    await withOrgPrincipal(actor.orgId, (tx) => checkWalletPayment(tx, actor, { storeId: store.storeId, paymentId: String(input.paymentId ?? '') }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'checkWalletPaymentAction') };
  }
}

/**
 * Opening a receipt on /pos/receipts: the saved figures of one receipt (`receiptPaperOf`, `record_sale` at the store). A read; the paper is laid out on the screen by the same
 * `formatReceipt` the tablet prints with. A refusal comes back as a RESULT, never a thrown error.
 */
/** The shape the receipts table renders (a type only: the client file imports it from here, never the domain barrel). */
export type ListTodaysSalesReceipts = Awaited<ReturnType<typeof listTodaysSalesReceipts>>;
export type ReceiptPaperResult = { ok: true; paper: ReceiptPaper; printPaper?: ReceiptPaper } | { ok: false; error: string };

export async function receiptPaperAction(input: { storeId: string; receiptId: string }): Promise<ReceiptPaperResult> {
  const actor = await requireActor('/pos/receipts');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const paper = await withOrgPrincipal(actor.orgId, (tx) => receiptPaperOf(tx, actor, { storeId: store.storeId, receiptId: String(input.receiptId ?? '') }));
    const pairing = await tabletPairing();
    return { ok: true, ...splitPaper(paper, !!pairing && pairing.orgId === actor.orgId) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'receiptPaperAction') };
  }
}

/**
 * Reprint: audited BEFORE anything prints (`pos.receipt_reprinted`, `record_sale` at the receipt's store). If this fails the screen shows the plain error and does not print.
 */
export type ReprintResult = { ok: true } | { ok: false; error: string };

export async function reprintReceiptAction(input: { storeId: string; receiptId: string; copies: number }): Promise<ReprintResult> {
  const actor = await requireActor('/pos/receipts');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const pairing = await tabletPairing();
    await withOrgPrincipal(actor.orgId, (tx) =>
      recordReceiptReprint(tx, actor, { storeId: store.storeId, receiptId: String(input.receiptId ?? ''), copies: Number(input.copies), pairingId: pairing && pairing.orgId === actor.orgId ? pairing.pairingId : null }),
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'reprintReceiptAction') };
  }
}
