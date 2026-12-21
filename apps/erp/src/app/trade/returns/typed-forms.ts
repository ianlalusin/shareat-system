/**
 * T-767 S2b: the "Return" window of a returnable line. The record is the order LINE id (also kept as `tradeOrderLineId`, so a refusal always has something to reopen with).
 * Shared by the action (`keepTyping`) and the page (`typedFor`). Not a `'use server'` file, so both can import one definition.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const RETURN_RECORD = defineTypedForm({
  form: 'trade.returnRecord',
  fields: ['tradeOrderLineId', 'quantity', 'reason', 'saleable', 'refund'],
});
