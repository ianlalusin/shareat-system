/**
 * POS wiring sweep (17 Dec 2026) - the few POS rules the server owns AND the tablet screens must show the same way. A db-free leaf (imports nothing), so a
 * `'use client'` screen can import it; the domain files import it back, so each rule has ONE copy.
 */

/** v1's five fixed reasons for a table change request (request-change-dialog.tsx:29-35), in v1's order. */
export const CHANGE_REASON_LABELS = {
  guest_request: 'Guest Request',
  guest_left: 'Guest Left',
  additional_guest: 'Additional Guest Arrived',
  item_unavailable: 'Item Unavailable',
  other: 'Other',
} as const;
export type ChangeReasonKey = keyof typeof CHANGE_REASON_LABELS;

/** The most people one reservation (and one table opened from it) can hold. A bigger party is refused, never cut down (Ian, 17 Dec 2026). shortcut: fixed 200, mirrors the order's heads cap; move it to a setting if the business ever needs another number. */
export const PARTY_SIZE_MAX = 200;
export const PARTY_SIZE_MAX_SENTENCE = `A reservation can hold at most ${PARTY_SIZE_MAX} people. Split it into two bookings.`;

/** The machine code on the refusal "this close would cover more than 2 days", so the Till screen keys on the code and not on the wording. */
export const CLOSE_TOO_MANY_DAYS_CODE = 'POS_CLOSE_TOO_MANY_DAYS';
