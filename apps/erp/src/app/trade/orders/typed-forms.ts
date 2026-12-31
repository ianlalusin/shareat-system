/**
 * T-389 (DEF-617): the trade-order forms that keep what was typed after a refused save. Not a `'use server'` file, so the
 * page and `actions.ts` import the same definition. Only user-editable controls are listed: never a hidden id.
 */
import { defineTypedForm } from '@/lib/keep-typing';

/** T-795: the "New trade order" window keeps what was typed after a refused save. The record is the selling store. */
export const NEW_ORDER = defineTypedForm({
  form: 'tradeorder.new',
  fields: ['customerId', 'orderDate', 'referenceNo', 'itemId', 'quantity', 'sellBy', 'rate', 'deliveryFee', 'otherFees', 'notes'],
});

/** The BIR booklet number on a trade order. The record is the order id. */
export const BIR_INVOICE_NO = defineTypedForm({
  form: 'tradeorder.birno',
  fields: ['birInvoiceNo'],
});
