'use server';

/**
 * ERP back-office /sales-days/receipts preview and audited reprint actions.
 * Authorizes via the domain (`receiptPaperOf` / `recordReceiptReprint`, both `record_sale` at the receipt's store) inside RLS (`withOrgPrincipal`).
 * Senior/PWD ID numbers are always masked (`splitPaper(paper, false)`) — full IDs never leave the server for an ERP office browser.
 */
import { receiptPaperOf, recordReceiptReprint, type ReceiptPaper } from '@shareat/domain';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { requireActor } from '@/lib/session';
import { withOrgPrincipal } from '../../expenses/lib';
import { splitPaper } from '../../pos/receipts/receipt-paper-view';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SalesDayReceiptPaperResult = { ok: true; paper: ReceiptPaper } | { ok: false; error: string };
export type SalesDayReprintResult = { ok: true } | { ok: false; error: string };

function cleanUuid(raw: unknown): string | null {
  return typeof raw === 'string' && UUID.test(raw) ? raw.toLowerCase() : null;
}

export async function salesDayReceiptPaperAction(input: { storeId: string; receiptId: string }): Promise<SalesDayReceiptPaperResult> {
  const actor = await requireActor('/sales-days/receipts');
  const storeId = cleanUuid(input?.storeId);
  const receiptId = cleanUuid(input?.receiptId);
  if (!storeId || !receiptId) return { ok: false, error: 'Say which store and receipt to open.' };
  try {
    const paper = await withOrgPrincipal(actor.orgId, (tx) => receiptPaperOf(tx, actor, { storeId, receiptId }));
    return { ok: true, paper: splitPaper(paper, false).paper };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'salesDayReceiptPaperAction') };
  }
}

export async function reprintSalesDayReceiptAction(input: { storeId: string; receiptId: string; copies: number }): Promise<SalesDayReprintResult> {
  const actor = await requireActor('/sales-days/receipts');
  const storeId = cleanUuid(input?.storeId);
  const receiptId = cleanUuid(input?.receiptId);
  if (!storeId || !receiptId) return { ok: false, error: 'Say which store and receipt to reprint.' };
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      recordReceiptReprint(tx, actor, { storeId, receiptId, copies: Number(input.copies), pairingId: null }),
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'reprintSalesDayReceiptAction') };
  }
}
