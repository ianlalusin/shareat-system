/**
 * T-733 - the POS side of the diner's service requests: the Call staff acknowledge, and the Add griller confirm (through the POS GrillerConfirm) or decline. docs/tasks/733-diner-status-bill-requests.md
 * rulings 3 and 4, slice S3. Runs as the staff principal (`shareat_app`).
 * T-738 S3 adds the table's bill request: it shows in the same queue as "Check table" (a server goes to look for leftovers), a person may close it by hand with a reason, and the sale (paid) or the void
 * (closed) ends it in their own transaction (`closeBillRequestsOfSession`). Extra charges stay as they are: the server tells the cashier, who adds them with the charge sheet.
 *
 * WHO: a person who holds `record_sale` (cashier, manager, admin) or `confirm_pos_heads` (the Server position) at the store. A person holding neither - a kitchen-only person, nobody, another store's
 * manager, the diner role - is refused. This is stricter than T-723's phone-order queue on purpose: kitchen staff hold `request_pos_refill` and must not answer a table's service call.
 *
 * Confirm of a griller writes the charge through `writeCharge`, the body of the till's `addCharge`, at the store's configured griller price (the org's active griller charge as switched on at the store),
 * with the confirming person as the actor: it lands on the bill exactly as one a cashier adds. The charge id is derived from the request id, so a retried confirm writes nothing twice.
 * Every answer is audited and bumps the screens' state version.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { posStoreSetupRepo, posV2Repo, dinerOrdersRepo, dinerServiceRepo, type Tx } from '@shareat/db';
import { assertFieldRules } from '../shared/field-rules-assert';
import { gone, refuse } from '../shared/refusal';
import { POS_REASON_RULES } from '../field-rules/pos';
import { writeCharge } from '../pos/charges';
import { audit, requireContext, uuidInput, uuidv5 } from '../pos/shared';
import { standLabel } from '../pos/stand-label';
import { DINER_CALL_REASON_LABELS, type DinerCallReasonCode } from './service';

/** The charge id a confirmed griller writes: derived from the request id, so a retry derives the same id. */
export const dinerGrillerChargeId = (requestId: string): string => uuidv5('diner-griller-charge', requestId);

export interface QueuedServiceView {
  readonly id: string;
  readonly sessionId: string;
  readonly tableLabel: string;
  readonly kind: 'call_staff' | 'griller' | 'bill_request';
  /** The preset reason's words ("Water"); null on a call sent without one and on a griller. */
  readonly reasonLabel: string | null;
  readonly createdAt: string;
}

/** The right every list, acknowledge, confirm and decline asks for. */
async function authorizeAnswer(tx: Tx, actor: Actor, storeId: string): Promise<void> {
  if (await can(tx, actor, 'record_sale', { storeId })) return;
  await authorize(tx, actor, 'confirm_pos_heads', { storeId });
}

const reasonLabel = (r: string | null): string | null => (r === null ? null : (DINER_CALL_REASON_LABELS[r as DinerCallReasonCode] ?? null));

/** The store's griller charge as the POS confirm will price it (the active griller charge switched on at the store), or undefined. */
async function storeGriller(tx: Tx, orgId: string, storeId: string): Promise<{ presetId: string; amount: string } | undefined> {
  const option = await posStoreSetupRepo.findActiveGriller(tx, orgId);
  if (!option) return undefined;
  const preset = (await posV2Repo.listActiveChargePresets(tx, orgId, storeId)).find((p) => p.chargeOptionId === option.id);
  return preset ? { presetId: preset.id, amount: String(preset.amount) } : undefined;
}

/** The store's open call/griller requests, oldest first (optionally one table), and the griller's configured amount (what GrillerConfirm shows). */
export async function listDinerServiceForPos(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId?: string }): Promise<{ rows: QueuedServiceView[]; grillerAmount: string | null }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  await authorizeAnswer(tx, actor, storeId);
  await requireContext(tx, actor, storeId, input.pairingId, true);
  const rows = await dinerServiceRepo.listOpen(tx, actor.orgId, storeId, input.sessionId ? uuidInput(input.sessionId, 'The table id') : undefined);
  const griller = rows.some((r) => r.kind === 'griller') ? await storeGriller(tx, actor.orgId, storeId) : undefined;
  return {
    rows: rows.map((r) => ({ id: r.id, sessionId: r.sessionId, tableLabel: standLabel({ number: r.standNumber ?? undefined, name: r.standName ?? undefined }), kind: r.kind, reasonLabel: reasonLabel(r.reason), createdAt: r.createdAt.toISOString() })),
    grillerAmount: griller?.amount ?? null,
  };
}

/** How many service requests wait at each open table of the store (the floor badge). */
export async function dinerServiceCounts(tx: Tx, actor: Actor, input: { storeId: string }): Promise<Record<string, number>> {
  const storeId = uuidInput(input.storeId, 'The store id');
  await authorizeAnswer(tx, actor, storeId);
  return Object.fromEntries(await dinerServiceRepo.openCountsBySession(tx, actor.orgId, storeId));
}

async function lockOne(tx: Tx, actor: Actor, storeId: string, requestId: string, kind: 'call_staff' | 'griller' | 'bill_request') {
  const row = await dinerServiceRepo.lockService(tx, actor.orgId, storeId, requestId);
  if (!row || row.kind !== kind) throw gone(`diner service request ${requestId} not found`, kind === 'call_staff' ? 'call' : kind === 'griller' ? 'griller request' : 'bill request');
  return row;
}

const doneSentence = (status: string, kind: 'call_staff' | 'griller'): string =>
  status === 'declined' ? 'This griller request was already declined.' : kind === 'call_staff' ? 'This call was already answered.' : 'This griller request was already handled.';

/** Acknowledges a call. A second acknowledge of the same call is a no-op. */
export async function acknowledgeDinerCall(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; requestId: string }): Promise<{ wrote: boolean }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  const requestId = uuidInput(input.requestId, 'The request id');
  await authorizeAnswer(tx, actor, storeId);
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const row = await lockOne(tx, actor, storeId, requestId, 'call_staff');
  if (row.status === 'acknowledged') return { wrote: false };
  if (!(await dinerServiceRepo.markAcknowledged(tx, actor.orgId, requestId, actor.personId))) throw refuse('diner call no longer open', doneSentence(row.status, 'call_staff'));
  await audit(tx, actor, 'pos.diner_call_acknowledged', { storeId, entityId: requestId, pairingId, at: new Date(), after: { sessionId: row.sessionId, reason: row.reason } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true };
}

/**
 * Confirms an Add griller request: adds the store's griller charge (at its configured amount, once) to the table's bill as `actor`, marks the request confirmed with the charge id, audits, bumps.
 * A confirm of an already-confirmed request answers `wrote: false`. Refuses in plain words when the table is no longer open, the request was declined, or the store has no griller charge on.
 */
export async function confirmDinerGriller(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; requestId: string }): Promise<{ wrote: boolean; chargeId: string }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  const requestId = uuidInput(input.requestId, 'The request id');
  await authorizeAnswer(tx, actor, storeId);
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const row = await lockOne(tx, actor, storeId, requestId, 'griller');
  const chargeId = dinerGrillerChargeId(requestId);
  if (row.status === 'confirmed') return { wrote: false, chargeId: row.chargeId ?? chargeId };
  if (row.status !== 'open') throw refuse(`diner griller request is ${row.status}`, doneSentence(row.status, 'griller'));
  const session = await posV2Repo.lockSession(tx, actor.orgId, storeId, row.sessionId);
  if (!session) throw gone(`pos: table session ${row.sessionId} not found`, 'table');
  if (session.status !== 'open') throw refuse(`pos: session is ${session.status}`, session.status === 'paid' ? 'This table is already paid.' : 'This table was voided.');
  const griller = await storeGriller(tx, actor.orgId, storeId);
  if (!griller) throw refuse('pos: no griller charge switched on at the store', 'This store has no griller charge switched on. Decline the request, or ask a manager to set it up.');
  const at = await dinerOrdersRepo.dbNow(tx);
  await writeCharge(tx, actor, { storeId, pairingId, chargeId, sessionId: row.sessionId, presetId: griller.presetId, qty: 1, addedAtDevice: at }, pairingId);
  if (!(await dinerServiceRepo.markServiceConfirmed(tx, actor.orgId, requestId, { handledBy: actor.personId, chargeId }))) throw refuse('diner griller request no longer open', doneSentence('confirmed', 'griller'));
  await audit(tx, actor, 'pos.diner_griller_confirmed', { storeId, entityId: requestId, pairingId, at, after: { sessionId: row.sessionId, chargeId, amount: griller.amount } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true, chargeId };
}

/** Declines an Add griller request with a reason the phone shows. Declining an already-declined request is a no-op; a confirmed one is refused. */
export async function declineDinerGriller(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; requestId: string; reason: string }): Promise<{ wrote: boolean }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  const requestId = uuidInput(input.requestId, 'The request id');
  await authorizeAnswer(tx, actor, storeId);
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const reason = assertFieldRules(POS_REASON_RULES, { reason: input.reason }).reason;
  if (!reason) throw refuse('diner griller request: no reason', 'Give a reason the diner will read.');
  const row = await lockOne(tx, actor, storeId, requestId, 'griller');
  if (row.status === 'declined') return { wrote: false };
  if (row.status === 'confirmed') throw refuse('diner griller request already confirmed', 'This griller was already added, so it cannot be declined.');
  if (!(await dinerServiceRepo.markServiceDeclined(tx, actor.orgId, requestId, { handledBy: actor.personId, reason }))) throw refuse('diner griller request no longer open', doneSentence(row.status, 'griller'));
  await audit(tx, actor, 'pos.diner_griller_declined', { storeId, entityId: requestId, pairingId, at: new Date(), after: { sessionId: row.sessionId, reason } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true };
}

/**
 * Staff close a table's bill request by hand (a diner who asked by mistake and walked off, a request that dangles). A reason is needed. A second close is a no-op; a request already cancelled by the diner or
 * ended by the sale is refused in plain words. Audited `pos.bill_request_closed`.
 */
export async function closeDinerBillRequest(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; requestId: string; reason: string }): Promise<{ wrote: boolean }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  const requestId = uuidInput(input.requestId, 'The request id');
  await authorizeAnswer(tx, actor, storeId);
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const reason = assertFieldRules(POS_REASON_RULES, { reason: input.reason }).reason;
  if (!reason) throw refuse('diner bill request: no reason', 'Give a reason for closing it.');
  const row = await lockOne(tx, actor, storeId, requestId, 'bill_request');
  if (row.status === 'closed') return { wrote: false };
  if (row.status !== 'open') throw refuse(`diner bill request is ${row.status}`, row.status === 'paid' ? 'This table is already paid.' : 'The table took this request back.');
  if (!(await dinerServiceRepo.markBillRequestClosed(tx, actor.orgId, requestId, { handledBy: actor.personId, reason }))) throw refuse('diner bill request no longer open', 'This request was already finished.');
  await audit(tx, actor, 'pos.bill_request_closed', { storeId, entityId: requestId, pairingId, at: new Date(), after: { tableId: row.sessionId, outcome: 'closed', reason } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true };
}

/**
 * The table's bill was paid, or the table was voided: its open bill request ends in the SAME transaction (called by `completeSale` and `voidUnpaidSession`, which already authorized the person).
 * Paid -> status paid; voided -> status closed ('table voided'). Audited `pos.bill_request_closed`. Does nothing when the table has none open. The caller bumps the state version.
 */
export async function closeBillRequestsOfSession(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; pairingId: string | null; outcome: 'paid' | 'voided'; at: Date }): Promise<void> {
  const ids = await dinerServiceRepo.closeBillRequestsOfSession(tx, actor.orgId, input.storeId, input.sessionId, input.outcome === 'paid' ? { status: 'paid', closedReason: null, handledBy: actor.personId } : { status: 'closed', closedReason: 'table voided', handledBy: actor.personId });
  for (const id of ids) await audit(tx, actor, 'pos.bill_request_closed', { storeId: input.storeId, entityId: id, pairingId: input.pairingId, at: input.at, after: { tableId: input.sessionId, outcome: input.outcome } });
}
