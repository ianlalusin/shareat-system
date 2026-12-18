/**
 * T-742 (W-01 S2, migration 0352) - post-sale approvals made REMOTELY. docs/tasks/742-pos-remote-approval.md; Ian, 18 Dec 2026: "A, remote approval".
 * The cashier starts a refund (or closes a reservation that holds a deposit) on the POS; a manager approves it in the ERP from any device; the cashier then pays it out at the till.
 *
 * ## The flow
 *   request   (cashier, at the till)  -> a 'pending' row: what the approver sees (`summary`) and the hash of the exact document (`payload_hash`).
 *   decide    (manager, in the ERP)   -> 'approved' or 'declined' (a reason). A request from before a Z is STALE and can be neither decided nor used.
 *   complete  (cashier, at the till)  -> recordRefund / closeReservation with `approval: { remote: true }`: `postSaleApprover` finds the row by the document's own id, checks the hash the domain
 *                                        works out from the document itself, and marks it 'used' (once). The manager who decided it is the approver on the document.
 *
 * ## Rules that are easy to get wrong
 *  - The hash is computed HERE and in the document's own function from the input, never taken from a device (`approval-payload.ts`); a refund changed after approval is refused.
 *  - Lock order: the request row (FOR UPDATE) comes BEFORE the store's Z lock, everywhere. `decidePostSaleApproval` takes no Z lock; the refund consumes the row before its Z lock;
 *    `closeReservation` consumes it before `lockedReservation` (the Z lock, then the reservation row).
 *  - The PIN path and the signed-in-manager path are untouched: a person who can approve here is their own approver, a PIN is judged as before.
 *  - The summary carries ids, counts, amounts and the reason, never a card number (row 353); a deposit shows the reservation's booked-for time and party size so the manager knows which one. NO person name is ever stored here: the table is permanent (no DELETE).
 */
import { authorize, type Actor } from '@shareat/auth';
import { compare, fromCentavos, money, ZERO } from '@shareat/core/money';
import { posApprovalRequestRepo, posV1Repo, posV2Repo, type Tx } from '@shareat/db';
import { assertFieldRules } from '../shared/field-rules-assert';
import { gone, refuse } from '../shared/refusal';
import { POS_REASON_RULES } from '../field-rules/pos';
import { usableTender } from './convert';
import { depositPayloadHash } from './approval-payload';
import { normaliseRefundInput, refundHashOf, type RecordRefundInput } from './refund';
import { APPROVAL_STALE } from './tender-correction';
import { audit, recordedDifferently, requireContext, uuidInput } from './shared';

export type PostSaleApprovalKind = posApprovalRequestRepo.ApprovalKind;
export type PostSaleApprovalRow = posApprovalRequestRepo.PosApprovalRequestRow;

export const APPROVAL_ALREADY_DECIDED = 'This request was already decided.';
export const APPROVAL_NOTHING_HELD = 'This reservation holds no deposit, so there is nothing to approve.';
const pad = (n: number, w: number) => String(n).padStart(w, '0');

/** A refund to approve: the body the refund itself would send (without the approval). */
export interface RefundApprovalInput {
  requestId: string;
  receiptId: string;
  lines: RecordRefundInput['lines'];
  payments: RecordRefundInput['payments'];
  reason: string;
  refundCharges?: boolean;
}
/** A reservation's deposit to resolve: the body `closeReservation` would send as its `resolution` (the amount is what the reservation holds NOW, never sent). */
export interface DepositApprovalInput {
  reservationId: string;
  eventId: string;
  reason: string;
  /** deposit_refund: the method the money goes back by. */
  tenderId?: string;
}

export interface RequestPostSaleApprovalInput {
  storeId: string;
  /** The tablet: a request comes from the till. */
  pairingId: string | null;
  kind: PostSaleApprovalKind;
  input: RefundApprovalInput | DepositApprovalInput;
}

type Prepared = { requestId: string; subjectId: string; payloadHash: string; summary: posApprovalRequestRepo.ApprovalSummary };

async function prepareRefund(tx: Tx, orgId: string, storeId: string, input: RefundApprovalInput): Promise<Prepared> {
  const norm = await normaliseRefundInput(tx, orgId, input);
  const receipt = await posV2Repo.getSalesReceipt(tx, orgId, storeId, norm.receiptId);
  if (!receipt) throw gone(`pos: receipt ${norm.receiptId} not found at store ${storeId}`, 'that receipt');
  const storeCode = (await posV2Repo.getStoreCode(tx, orgId, storeId)) ?? '';
  const terminalNo = (await posV2Repo.getTerminalNoById(tx, orgId, receipt.terminalId)) ?? 0;
  const tenders = new Map((await posV1Repo.listTendersByStore(tx, orgId, storeId)).map((t) => [t.id, t.name]));
  const names = [...new Set(norm.wantPays.map((p) => (p.tenderId ? tenders.get(p.tenderId) : undefined) ?? 'Unknown tender'))];
  const total = norm.wantPays.reduce((a, p) => a + p.cents, 0n);
  return {
    requestId: norm.requestId,
    subjectId: norm.receiptId,
    payloadHash: refundHashOf(norm),
    summary: { amount: String(fromCentavos(total)), receiptNo: `${storeCode}-${pad(terminalNo, 2)}-${pad(receipt.terminalSeq, 6)}`, lineCount: norm.wantLines.length, tenderNames: names, reason: norm.reason ?? '' },
  };
}

async function prepareDeposit(tx: Tx, orgId: string, storeId: string, kind: 'deposit_refund' | 'deposit_keep', input: DepositApprovalInput): Promise<Prepared> {
  const reservationId = uuidInput(input.reservationId, 'The reservation');
  const eventId = uuidInput(input.eventId, 'The deposit id');
  const { reason } = assertFieldRules(POS_REASON_RULES, { reason: input.reason });
  const reservation = await posV2Repo.getReservation(tx, orgId, storeId, reservationId);
  if (!reservation) throw gone(`pos: reservation ${reservationId} not found`, 'that reservation');
  if (reservation.status === 'closed') throw refuse('pos: reservation already closed', 'This reservation is already closed.');
  if (reservation.status === 'booked') throw refuse('pos: a booked reservation cannot be closed', 'Cancel or seat this reservation first.');
  const held = money(await posV2Repo.heldOfReservation(tx, orgId, storeId, reservationId));
  if (compare(held, ZERO) <= 0) throw refuse('pos: no deposit held', APPROVAL_NOTHING_HELD);
  let tenderId: string | null = null;
  let tenderNames: string[] = [];
  if (kind === 'deposit_refund') {
    tenderId = uuidInput(input.tenderId, 'The payment method');
    tenderNames = [usableTender(await posV1Repo.listTendersByStore(tx, orgId, storeId), tenderId).name];
  }
  return {
    requestId: eventId,
    subjectId: reservationId,
    payloadHash: depositPayloadHash({ reservationId, choice: kind === 'deposit_refund' ? 'refund' : 'keep', tenderId, amount: String(held), eventId, reason: reason ?? '' }),
    summary: { amount: String(held), reservedFor: reservation.reservedFor.toISOString(), partySize: reservation.partySize, lineCount: 0, tenderNames, reason: reason ?? '' },
  };
}

/**
 * The cashier asks a manager to approve a refund / deposit refund / deposit keep. Validated now with the SAME normalisation the document uses, so a bad one refuses here, not at the manager.
 * Idempotent on (kind, request id): the same document returns the existing row; a different one is RECORDED_DIFFERENTLY.
 */
export async function requestPostSaleApproval(tx: Tx, actor: Actor, input: RequestPostSaleApprovalInput): Promise<{ wrote: boolean; id: string; status: PostSaleApprovalRow['status'] }> {
  const { storeId, kind } = input;
  const orgId = actor.orgId;
  await authorize(tx, actor, 'record_sale', { storeId });
  const pairingId = (await requireContext(tx, actor, storeId, input.pairingId, false))!;
  if (kind !== 'refund' && kind !== 'deposit_refund' && kind !== 'deposit_keep') throw refuse('pos: unknown approval kind', 'Say what needs approving.');
  const prepared = kind === 'refund' ? await prepareRefund(tx, orgId, storeId, input.input as RefundApprovalInput) : await prepareDeposit(tx, orgId, storeId, kind, input.input as DepositApprovalInput);
  const replay = (r: PostSaleApprovalRow) => {
    if (r.storeId !== storeId || r.subjectId !== prepared.subjectId || r.payloadHash !== prepared.payloadHash) throw recordedDifferently();
    return { wrote: false, id: r.id, status: r.status };
  };
  const prior = await posApprovalRequestRepo.getByRequestId(tx, orgId, kind, prepared.requestId);
  if (prior) return replay(prior);
  const row = await posApprovalRequestRepo.insertRequest(tx, { orgId, storeId, kind, requestId: prepared.requestId, subjectId: prepared.subjectId, payloadHash: prepared.payloadHash, summary: prepared.summary, requestedBy: actor.personId });
  if (!row) {
    const raced = await posApprovalRequestRepo.getByRequestId(tx, orgId, kind, prepared.requestId);
    if (!raced) throw refuse('pos: approval request raced', 'Try again.');
    return replay(raced);
  }
  await audit(tx, actor, 'pos.approval_requested', {
    storeId, entityId: row.id, pairingId, at: row.requestedAt, before: null,
    after: { kind, requestId: prepared.requestId, subjectId: prepared.subjectId, amount: prepared.summary.amount, reason: prepared.summary.reason },
  });
  return { wrote: true, id: row.id, status: row.status };
}

export interface PendingApproval {
  id: string;
  kind: PostSaleApprovalKind;
  requestId: string;
  subjectId: string;
  summary: posApprovalRequestRepo.ApprovalSummary;
  requestedAt: Date;
}

/** The store's requests still waiting for a manager, oldest first. A request from before a Z is stale: not shown. */
export async function listPendingApprovals(tx: Tx, actor: Actor, input: { storeId: string }): Promise<PendingApproval[]> {
  await authorize(tx, actor, 'approve_pos_correction', { storeId: input.storeId });
  const rows = await posApprovalRequestRepo.listPendingOfStore(tx, actor.orgId, input.storeId);
  return rows.map((r) => ({ id: r.id, kind: r.kind, requestId: r.requestId, subjectId: r.subjectId, summary: r.summary, requestedAt: r.requestedAt }));
}

export interface DecidePostSaleApprovalInput {
  storeId: string;
  id: string;
  decision: 'approve' | 'decline';
  /** Required when declining. */
  reason?: string;
}

/** A manager approves or declines a waiting request. Locks the request row (no Z lock is taken here). */
export async function decidePostSaleApproval(tx: Tx, actor: Actor, input: DecidePostSaleApprovalInput): Promise<{ status: 'approved' | 'declined' }> {
  const { storeId } = input;
  const orgId = actor.orgId;
  await authorize(tx, actor, 'approve_pos_correction', { storeId });
  const id = uuidInput(input.id, 'The request');
  if (input.decision !== 'approve' && input.decision !== 'decline') throw refuse('pos: unknown decision', 'Approve or decline.');
  const declineReason = input.decision === 'decline' ? (assertFieldRules(POS_REASON_RULES, { reason: input.reason }).reason ?? '') : null;
  const row = await posApprovalRequestRepo.getById(tx, orgId, id, { forUpdate: true });
  if (!row || row.storeId !== storeId) throw gone(`pos: approval request ${id} not found at store ${storeId}`, 'that request');
  if (row.status !== 'pending') throw refuse(`pos: approval request is ${row.status}`, APPROVAL_ALREADY_DECIDED);
  if (await posApprovalRequestRepo.zSince(tx, orgId, storeId, row.requestedAt)) throw refuse('pos: approval request is from a closed day', APPROVAL_STALE);
  const status = input.decision === 'approve' ? 'approved' : 'declined';
  if (!(await posApprovalRequestRepo.decide(tx, orgId, id, { status, decidedBy: actor.personId, declineReason }))) throw refuse('pos: approval request raced', APPROVAL_ALREADY_DECIDED);
  const trail = {
    storeId, entityId: id, pairingId: null, at: new Date(), before: { status: 'pending' },
    after: { status, kind: row.kind, requestId: row.requestId, subjectId: row.subjectId, amount: row.summary.amount, ...(declineReason ? { reason: declineReason } : {}) },
  };
  if (status === 'approved') await audit(tx, actor, 'pos.approval_approved', trail);
  else await audit(tx, actor, 'pos.approval_declined', trail);
  return { status };
}

/** What the POS polls while it waits: the request's status and, when declined, the manager's reason. */
export async function getApprovalStatus(tx: Tx, actor: Actor, input: { storeId: string; kind: PostSaleApprovalKind; requestId: string }): Promise<{ status: PostSaleApprovalRow['status']; declineReason: string | null }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const requestId = uuidInput(input.requestId, 'The request id');
  const row = await posApprovalRequestRepo.getByRequestId(tx, actor.orgId, input.kind, requestId);
  if (!row || row.storeId !== input.storeId) throw gone(`pos: approval request ${requestId} not found`, 'that request');
  return { status: row.status, declineReason: row.declineReason };
}
