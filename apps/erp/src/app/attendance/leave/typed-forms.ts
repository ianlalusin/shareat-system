/**
 * T-767 S2b: the "Decide" window of a leave request waiting for a manager. The record is the REQUEST id (also kept as `requestId`, so a refusal always has something to
 * reopen with). One key for both forms in the window (approve, reject). Shared by the actions (`keepTyping`) and the page (`typedFor`).
 * Not a `'use server'` file, so the page and the actions can import one definition.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const LEAVE_DECISION = defineTypedForm({
  form: 'attendance.leaveDecision',
  fields: ['requestId', 'pay', 'reason'],
});

/** T-767 S5: the "Void" window of an approved leave request (the reason). Keyed by the request id, like the Decide window. */
export const LEAVE_VOID = defineTypedForm({
  form: 'attendance.leaveVoid',
  fields: ['requestId', 'reason'],
});
