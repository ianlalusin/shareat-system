/**
 * T-721 - the diner table join's typed refusals. A refusal carries a machine `code` (tests, logs) and ONE plain sentence the diner reads. No database wording ever
 * reaches `userMessage`; no sentence says which limit or switch stopped them beyond what the diner can act on.
 */
import { RefusalError, refuse } from '../shared/refusal';

export const DINER_REFUSAL_CODES = ['DINER_NO_MATCH', 'DINER_ENDED', 'DINER_OLD_QR', 'DINER_TOO_MANY', 'DINER_FULL', 'DINER_OFF', 'DINER_BAD_INPUT', 'DINER_ORDER_REFUSED', 'DINER_REQUEST_CHANGED', 'DINER_FEEDBACK_SENT', 'DINER_FEEDBACK_CLOSED', 'DINER_FEEDBACK_BAD'] as const;
export type DinerRefusalCode = (typeof DINER_REFUSAL_CODES)[number];

export class DinerRefusal extends RefusalError {
  readonly code: DinerRefusalCode;
  /** T-738 S4: for a refill cooldown, the exact wait left in milliseconds (not rounded), so the phone never parses the sentence. Absent on every other refusal. */
  readonly retryAfterMs?: number;
  constructor(code: DinerRefusalCode, message: string, userMessage: string, retryAfterMs?: number) {
    super(message, userMessage);
    this.name = 'DinerRefusal';
    this.code = code;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

export const DINER_SENTENCES: Record<DinerRefusalCode, string> = {
  DINER_NO_MATCH: "That code doesn't match an open table. Check the slip or ask your server.",
  DINER_ENDED: "This table's code has ended. Ask your server for a new slip.",
  DINER_OLD_QR: 'Use the latest slip from your server.',
  DINER_TOO_MANY: 'Too many tries. Wait a few minutes, then try again.',
  DINER_FULL: 'This table is full. Ask your server.',
  DINER_OFF: "Ordering from your phone isn't on at this store.",
  DINER_BAD_INPUT: "That code doesn't match an open table. Check the slip or ask your server.",
  // T-723: an order a phone sent was refused; the sentence is the rule that stopped it (see dinerOrderRefusal), this is only the fallback.
  DINER_ORDER_REFUSED: 'That order cannot be sent right now. Ask your server.',
  DINER_REQUEST_CHANGED: 'That order was already sent with different items. Start a new order.',
  // T-731: feedback. The BAD sentence is the default; the feedback module passes its own for each field.
  DINER_FEEDBACK_SENT: 'You already sent feedback for this visit. Thank you!',
  DINER_FEEDBACK_CLOSED: 'This visit has ended.',
  DINER_FEEDBACK_BAD: 'Please choose 1 to 5 stars.',
};

/** T-723: a phone's order refused by a rule, in the rule's own plain sentence (an item sold out, a refill too soon, too many waiting). `detail` goes to the log only. */
export function dinerOrderRefusal(userMessage: string, detail: string, retryAfterMs?: number): DinerRefusal {
  const r = refuse(`DINER_ORDER_REFUSED: ${detail}`, userMessage);
  return new DinerRefusal('DINER_ORDER_REFUSED', r.message, r.userMessage, retryAfterMs);
}

/** `detail` goes to the log message only, never to the diner. */
export function dinerRefusal(code: DinerRefusalCode, detail?: string): DinerRefusal {
  const r = refuse(detail ? `${code}: ${detail}` : code, DINER_SENTENCES[code]);
  return new DinerRefusal(code, r.message, r.userMessage);
}
