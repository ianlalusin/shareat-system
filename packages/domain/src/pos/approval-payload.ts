/**
 * T-742 - the canonical form of a post-sale document (a refund, a deposit refund / keep) and its hash. PURE.
 * The hash is what ties a remote approval to ONE document: the domain computes it from the input itself (never from a hash a device sends), once when the request is made and again when the
 * approval is consumed, so a refund changed after it was approved cannot ride the old approval. Keys are written in a fixed order, lists are sorted, cents are text.
 */
import { createHash } from 'node:crypto';

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface RefundPayload {
  receiptId: string;
  lines: readonly { lineId: string; qty: number }[];
  payments: readonly { paymentId: string; tenderId: string | null; cents: bigint }[];
  refundCharges: boolean;
  /** The reason the manager approved: part of the document (T-742 audit N1), so the reason recorded is the one approved. */
  reason: string;
}

/** receiptId, lines sorted by line id, payments sorted by payment id then tender id (cents as text), refundCharges. */
export function refundPayloadHash(p: RefundPayload): string {
  const lines = [...p.lines].sort((a, b) => byText(a.lineId, b.lineId)).map((l) => ({ lineId: l.lineId, qty: l.qty }));
  const payments = [...p.payments]
    .sort((a, b) => byText(`${a.paymentId}:${a.tenderId ?? ''}`, `${b.paymentId}:${b.tenderId ?? ''}`))
    .map((x) => ({ paymentId: x.paymentId, tenderId: x.tenderId, cents: x.cents.toString() }));
  return sha256Hex(JSON.stringify({ receiptId: p.receiptId, lines, payments, refundCharges: p.refundCharges, reason: p.reason }));
}

export interface DepositPayload {
  reservationId: string;
  choice: 'refund' | 'keep';
  tenderId: string | null;
  /** The held amount the whole resolution moves, as text (e.g. "500.00"). */
  amount: string;
  /** The event's own device-made id. */
  eventId: string;
  /** The reason the manager approved (T-742 audit N1). */
  reason: string;
}

export function depositPayloadHash(p: DepositPayload): string {
  return sha256Hex(JSON.stringify({ reservationId: p.reservationId, choice: p.choice, tenderId: p.tenderId, amount: p.amount, eventId: p.eventId, reason: p.reason }));
}
