/**
 * T-767 S3: the "Decide" window of a transit discrepancy. The record is the DISCREPANCY id (also kept as `id`, so a refusal always has something to reopen with).
 * One key for both forms in the window (decide, and defer once); no name is shared between them except that id. Shared by the actions (`keepTyping`) and the page (`typedFor`).
 * Not a `'use server'` file, so the page and the actions can import one definition.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const DISCREPANCY_DECISION = defineTypedForm({
  form: 'commissary.discrepancyDecision',
  fields: ['id', 'disposition', 'chargePersonId', 'note', 'deferredTo'],
});
