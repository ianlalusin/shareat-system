'use server';

/**
 * W-01 S1 - the ERP doors for three post-sale fixes that need no tablet (docs/plans/wiring-audit-2026-12-14.md finding 1, Option A). Each action: the signed-in person (`/pos-fixes`
 * needs approve_pos_correction), the domain function with the person as actor, and a refusal comes back as a RESULT, never thrown. No rule here: the domain authorizes the store
 * and owns every sentence. The store comes from the form; the domain judges it.
 */
import { checkWalletPayment, decidePostSaleApproval, recordTenderCorrection, resendV1Bridge } from '@shareat/domain';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { requireActor } from '@/lib/session';
import { createV1BridgeWriter } from '@/lib/v1-bridge';
import { withOrgPrincipal } from '../expenses/lib';

export type FixResult = { ok: true } | { ok: false; error: string };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export async function checkWalletPaymentFixAction(input: { storeId: string; paymentId: string }): Promise<FixResult> {
  const actor = await requireActor('/pos-fixes');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => checkWalletPayment(tx, actor, { storeId: text(input?.storeId), paymentId: text(input?.paymentId) }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'checkWalletPaymentFixAction') };
  }
}

export async function resendV1FixAction(input: { storeId: string; businessDate: string }): Promise<FixResult> {
  const actor = await requireActor('/pos-fixes');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => resendV1Bridge(tx, actor, { storeId: text(input?.storeId), businessDate: text(input?.businessDate) }, { writer: createV1BridgeWriter() }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'resendV1FixAction') };
  }
}

export interface TenderFixInput {
  storeId: string;
  requestId: string;
  receiptId: string;
  paymentId: string;
  toTenderId: string;
  amount: string;
  referenceNo: string;
  reason: string;
}

/** The OFFICE path of recordTenderCorrection (`pairingId: null`): the domain demands approve_pos_correction at the store and never takes a PIN. */
export async function recordTenderCorrectionFixAction(input: TenderFixInput): Promise<FixResult> {
  const actor = await requireActor('/pos-fixes');
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      recordTenderCorrection(tx, actor, {
        storeId: text(input?.storeId), pairingId: null, requestId: text(input?.requestId), receiptId: text(input?.receiptId), paymentId: text(input?.paymentId),
        toTenderId: text(input?.toTenderId), amount: text(input?.amount), referenceNo: text(input?.referenceNo) || null, reason: text(input?.reason),
      }),
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'recordTenderCorrectionFixAction') };
  }
}

/** T-742: a manager approves or declines a cashier request (a refund, a deposit refund or keep) from the office. The domain authorizes approve_pos_correction at the store and owns every sentence. */
export async function decideApprovalFixAction(input: { storeId: string; id: string; decision: 'approve' | 'decline'; reason: string }): Promise<FixResult> {
  const actor = await requireActor('/pos-fixes');
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      decidePostSaleApproval(tx, actor, { storeId: text(input?.storeId), id: text(input?.id), decision: input?.decision === 'decline' ? 'decline' : 'approve', reason: text(input?.reason) }),
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'decideApprovalFixAction') };
  }
}
