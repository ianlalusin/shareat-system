/**
 * T-255 - the ONE place an error's "code:" prefix is stripped. A dependency-free leaf: no domain, db or logger import,
 * so `errorMessage()` (server) and the POS refusal notice (client bundle) share it without the client pulling in server code.
 */

/** Any leading `word:` (an action name, `authorize:`, a code) - what `errorMessage()` shows a person. */
export function stripErrorPrefix(raw: string): string {
  return raw.replace(/^[a-zA-Z][A-Za-z0-9_]*:\s*/, '');
}

/** Only an UPPER_CASE code (`POS_EVENT_REFUSED:`), so a lower-case "pos: line served" keeps its words. */
export function stripUppercaseCode(raw: string): string {
  return raw.replace(/^[A-Z0-9_]+:\s*/, '');
}

/** C-04: what a refused event was, in a word, so the notice says WHAT was refused and not just "a change". */
export const REFUSED_KIND_NOUN: Record<string, string> = {
  'sale.completed': 'sale',
  'stand.opened': 'table opening',
  'session.details_set': 'table details change',
  'lines.added': 'order',
  'heads.set': 'head count',
  'refill.requested': 'refill',
  'line.cancelled': 'cancelled item',
  'discount.added': 'discount',
  'discount.removed': 'discount removal',
  'discount.applied_to_all': 'discount',
  'charge.added': 'charge',
  'charge.removed': 'charge removal',
  'reservation.created': 'reservation',
  'deposit.taken': 'deposit',
  'reservation.seated': 'reservation seating',
  'reservation.status_set': 'reservation change',
  'session.voided': 'void',
};

/** The stored refusal text is "CODE: sentence" (+ " (stored without its payload: database error 22...)"); a cashier reads only the sentence. Display only: the stored text is unchanged. */
export function plainRefusalReason(stored: string): string {
  return stripUppercaseCode(stored.trim())
    .replace(/\s*\(stored without[^)]*\)\s*$/, '')
    .trim()
    .replace(/[.\s]+$/, '');
}
