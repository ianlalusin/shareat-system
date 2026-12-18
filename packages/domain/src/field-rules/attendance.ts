/**
 * T-440 field rules for app/attendance: the day-decision minute boxes, the lane discard / terminal revoke reasons and the leave
 * forms. A reason is mandatory wherever the screen asks for one.
 */
import { defineFieldRules } from './check';

/** T-743 (Ian, 18 Dec 2026): overtime is paid only when a manager files it by hand with a written reason. */
export const OVERTIME_REASON_SENTENCE = 'Write why this overtime is paid, for example the errand or task.';

/** T-744 (Ian, 19 Dec 2026): filed overtime is paid in full, even above what the clock shows. Ian 19 Dec: fixed, not a business setting. */
export const OVERTIME_MAX_MINUTES = 720;
/** The domain's refusal above the bound (the box's own live sentence says "from 0 to 720"). */
export const OVERTIME_MAX_SENTENCE = 'Overtime can be at most 12 hours in one day.';
/** T-744b (Ian, 19 Dec 2026): slicers earn no overtime; payroll already never pays it on a slicer day. */
export const SLICER_NO_OVERTIME_SENTENCE = 'Slicer days do not earn overtime.';

/** The overtime box: a whole number of 0 to 720 minutes. */
export const ATTENDANCE_OVERTIME_RULES = defineFieldRules('attendance.approveOvertime', {
  approvedOtMinutes: { label: 'The minutes to pay', kind: 'number', integer: true, min: 0, max: OVERTIME_MAX_MINUTES },
  /** T-743/T-744: required only when the minutes are above 0 — the domain enforces that (a rule cannot see the other box); blank is fine for 0. */
  reason: { label: 'The reason', kind: 'text', optional: true, plainText: true, min: 5, max: 200, requires: OVERTIME_REASON_SENTENCE },
});
export const ATTENDANCE_START_ANCHOR_RULES = defineFieldRules('attendance.setStartAnchor', {
  chosenAnchorMinute: { label: 'The paid-from minute', kind: 'number', integer: true, min: 0, max: 99999 },
});
export const ATTENDANCE_EARLY_OUT_RULES = defineFieldRules('attendance.approveEarlyOut', {
  effectiveOutMinute: { label: 'The paid-until minute', kind: 'number', integer: true, min: 0, max: 99999 },
});

/** Discard a quarantined clock event: it needs a reason. */
export const ATTENDANCE_DISCARD_RULES = defineFieldRules('attendance.discardEvent', {
  reason: { label: 'The reason', kind: 'text' },
});

/** T-659 S4: the privacy notice text staff read before they agree to a face enrolment. 1 to 8,000 characters (the table CHECK and `publishFaceNotice` say the same). */
export const ATTENDANCE_FACE_NOTICE_RULES = defineFieldRules('attendance.publishFaceNotice', {
  body: { label: 'The notice text', kind: 'text', max: 8000 },
});

/** Revoke a clock terminal: it needs a reason. */
export const ATTENDANCE_TERMINAL_REVOKE_RULES = defineFieldRules('attendance.revokeTerminal', {
  reason: { label: 'The reason', kind: 'text' },
});

/** A person asks for leave. The last day and the birth date are optional; the range order is cross-field (Q4). */
export const ATTENDANCE_LEAVE_REQUEST_RULES = defineFieldRules('attendance.requestLeave', {
  from: { label: 'The first day', kind: 'date' },
  to: { label: 'The last day', optional: true, kind: 'date' },
  birthDate: { label: 'The date of the birth', optional: true, kind: 'date' },
});

/** A manager records an absence that already happened: no day in the future. */
export const ATTENDANCE_LEAVE_RECORD_RULES = defineFieldRules('attendance.recordLeave', {
  from: { label: 'The first day', kind: 'date', notAfterToday: true },
  to: { label: 'The last day', optional: true, kind: 'date', notAfterToday: true },
  birthDate: { label: 'The date of the birth', optional: true, kind: 'date' },
});

/** Void approved leave: it needs a reason. */
export const ATTENDANCE_LEAVE_VOID_RULES = defineFieldRules('attendance.voidLeave', {
  reason: { label: 'The reason', kind: 'text' },
});

/** T-740: void a whole attendance day: the reason is asked inside the confirm modal. */
export const ATTENDANCE_DAY_VOID_RULES = defineFieldRules('attendance.voidDay', {
  reason: { label: 'The reason', kind: 'text' },
});
