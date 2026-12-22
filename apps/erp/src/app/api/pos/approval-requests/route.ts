import { getApprovalStatus, requestPostSaleApproval, type DepositApprovalInput, type PostSaleApprovalKind, type RefundApprovalInput } from '@shareat/domain';
import { currentSession } from '@/lib/session';
import { fail, guarded, json, POS_UNPAIRED, readCappedText, tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '@/app/expenses/lib';
import { isAllowedFetchSite } from '@/lib/same-origin';

export const dynamic = 'force-dynamic';

const KINDS: readonly PostSaleApprovalKind[] = ['refund', 'deposit_refund', 'deposit_keep'];
const isKind = (v: unknown): v is PostSaleApprovalKind => typeof v === 'string' && (KINDS as readonly string[]).includes(v);

/**
 * T-742 - a cashier asks a manager to approve a refund, or a reservation's deposit refund / keep, from the ERP (W-01 S2). The paired tablet AND a person session are both required; the store is
 * the pairing's, never a request value. `record_sale` at the store: the domain judges it, and checks the document with the same normalisation the refund / the close uses.
 *
 * POST body `{ kind: 'refund' | 'deposit_refund' | 'deposit_keep', input }`. The refund's `input` is the body /api/pos/refunds takes (requestId, receiptId, lines, payments, reason, refundCharges?); a deposit's is
 * `{ reservationId, eventId, reason, tenderId? }` (the amount is what the reservation holds, never sent). 200 `{ ok, wrote, id, status }` (`wrote:false` on a replay of the same document).
 * GET `?kind=&requestId=` - what the till polls while it waits: 200 `{ ok, status, declineReason }`.
 * 409 with a refusal sentence; 401 for no session / no tablet; 403 for a person without `record_sale`.
 */
export async function POST(req: Request): Promise<Response> {
  return guarded('approval-requests', async () => {
    if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
    const session = await currentSession();
    if (!session) return fail(401, 'Sign in to ask a manager.');
    const pairing = await tabletPairing();
    if (!pairing || pairing.orgId !== session.actor.orgId) return fail(401, POS_UNPAIRED);
    if (!/^application\/json\s*(;|$)/i.test(req.headers.get('content-type') ?? '')) return fail(415, 'Send the request as application/json.');
    let body: { kind?: unknown; input?: unknown };
    try {
      body = JSON.parse(await readCappedText(req));
    } catch (err) {
      if (err instanceof SyntaxError) return fail(400, 'The request body is not valid JSON.');
      throw err;
    }
    if (!isKind(body?.kind)) return fail(400, 'Say what needs approving.');
    const input = body.input as Record<string, unknown> | null | undefined;
    if (!input || typeof input !== 'object') return fail(400, 'Send the refund or the deposit to approve.');
    const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    let doc: RefundApprovalInput | DepositApprovalInput;
    if (body.kind === 'refund') {
      if (typeof input.requestId !== 'string' || typeof input.receiptId !== 'string') return fail(400, 'Pick the receipt and send the request id.');
      const lines = input.lines;
      const payments = input.payments;
      if (!Array.isArray(lines) || !lines.every((l) => l && typeof l.receiptLineId === 'string' && typeof l.qty === 'number')) return fail(400, 'Pick the items and how many of each.');
      if (!Array.isArray(payments) || !payments.every((p) => p && typeof p.paymentId === 'string' && (typeof p.amount === 'string' || typeof p.amount === 'number') && (p.referenceNo === undefined || p.referenceNo === null || typeof p.referenceNo === 'string') && (p.tenderId === undefined || typeof p.tenderId === 'string'))) {
        return fail(400, 'Say how the money goes back.');
      }
      if (typeof input.reason !== 'string') return fail(400, 'Give a reason.');
      doc = {
        requestId: input.requestId, receiptId: input.receiptId, reason: input.reason,
        lines: (lines as { receiptLineId: string; qty: number }[]).map((l) => ({ receiptLineId: l.receiptLineId, qty: l.qty })),
        payments: (payments as { paymentId: string; tenderId?: string; amount: string | number; referenceNo?: string | null }[]).map((p) => ({ paymentId: p.paymentId, ...(p.tenderId ? { tenderId: p.tenderId } : {}), amount: String(p.amount), referenceNo: p.referenceNo ?? null })),
        ...(input.refundCharges === true ? { refundCharges: true } : {}),
      };
    } else {
      const reservationId = text(input.reservationId);
      const eventId = text(input.eventId);
      const reason = text(input.reason);
      if (!reservationId || !eventId || reason === undefined) return fail(400, 'Send the reservation, the deposit id and a reason.');
      doc = { reservationId, eventId, reason, ...(text(input.tenderId) ? { tenderId: text(input.tenderId)! } : {}) };
    }
    const { actor } = session;
    const kind = body.kind;
    const out = await withOrgPrincipal(actor.orgId, (tx) => requestPostSaleApproval(tx, actor, { storeId: pairing.storeId, pairingId: pairing.pairingId, kind, input: doc }));
    return json(200, { ok: true, ...out });
  });
}

export async function GET(req: Request): Promise<Response> {
  return guarded('approval-requests', async () => {
    const session = await currentSession();
    if (!session) return fail(401, 'Sign in to ask a manager.');
    const pairing = await tabletPairing();
    if (!pairing || pairing.orgId !== session.actor.orgId) return fail(401, POS_UNPAIRED);
    const url = new URL(req.url);
    const kind = url.searchParams.get('kind');
    const requestId = url.searchParams.get('requestId');
    if (!isKind(kind) || !requestId) return fail(400, 'Say which request to look at.');
    const { actor } = session;
    const out = await withOrgPrincipal(actor.orgId, (tx) => getApprovalStatus(tx, actor, { storeId: pairing.storeId, kind, requestId }));
    return json(200, { ok: true, ...out });
  });
}
