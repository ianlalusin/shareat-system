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

/**
 * T-741 S2: the most people one reservation or table can hold is the business rule `pos.party_size_max` (per org, 1 to this ceiling, default this). A bigger party is refused, never cut down (Ian, 17 Dec 2026).
 * This 200 is NOT the limit: it is the FORMAT ceiling, the top of every heads / diner_no database CHECK, so a rule can never be set above what the database holds. It is also what a tablet
 * with an older cached snapshot (no `partySizeMax` in it) falls back to. The limit in force always comes from the rule.
 */
export const PARTY_SIZE_CEILING = 200;
export const partySizeMaxSentence = (n: number): string => `A reservation can hold at most ${n} people. Split it into two bookings.`;

/** The machine code on the refusal "this close would cover more than 2 days", so the Till screen keys on the code and not on the wording. */
export const CLOSE_TOO_MANY_DAYS_CODE = 'POS_CLOSE_TOO_MANY_DAYS';
