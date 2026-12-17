/**
 * T-733 - "Call staff" and "Add griller" from the diner's phone, and the phone's view of them. T-738 S3 adds "Request bill" (its own kind, not a Call-staff reason; cancellable until paid). docs/tasks/733-diner-status-bill-requests.md rulings 3-6.
 *
 * Neither writes a bill line: a phone writes ONE `diner_service_requests` row and a server or cashier answers it on the POS (service-staff.ts). Runs on the transaction of `withDinerPrincipal`.
 *  - A table holds at most ONE open call. The partial unique index decides, so two phones tapping together still make one; the second tap is not an error, it answers "Staff has been called."
 *  - Add griller shows only where the store sells one (the org's active griller charge switched on there) at a dine-in table (the join check). The phone shows the configured price; the request
 *    carries no money, the confirm prices from the store row. A phone may have `customer.max_pending_requests` griller requests waiting (the same limit as orders; no new constant).
 *  - A replay of the same id with the same content is a no-op; the same id with other content is refused (DINER_REQUEST_CHANGED).
 */
import { auditLogRepo, dinerOrdersRepo, dinerServiceRepo, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { loadRuleBook } from '../business-rules/rules';
import { uuidInput } from '../pos/shared';
import { checkDinerParticipant } from './join';
import { dinerOrderRefusal, dinerRefusal } from './refusal';
import type { DinerAccess } from './orders';

export const DINER_CALL_REASON_CODES = ['water', 'utensils', 'other'] as const;
export type DinerCallReasonCode = (typeof DINER_CALL_REASON_CODES)[number];
/** The words the diner and the POS read for each preset reason. */
export const DINER_CALL_REASON_LABELS: Record<DinerCallReasonCode, string> = { water: 'Water', utensils: 'Utensils', other: 'Something else' };

export const STAFF_CALLED_SENTENCE = 'Staff has been called.';

export interface DinerServiceView {
  readonly id: string;
  readonly kind: 'call_staff' | 'griller' | 'bill_request';
  readonly reason: DinerCallReasonCode | null;
  readonly status: 'open' | 'acknowledged' | 'confirmed' | 'declined' | 'cancelled' | 'paid' | 'closed';
  readonly createdAt: string;
  readonly declineReason: string | null;
}
export interface DinerServiceState {
  /** Newest first, the whole table's. */
  readonly requests: readonly DinerServiceView[];
  /** True while any phone at the table has a call staff has not acknowledged. */
  readonly callOpen: boolean;
  /** The griller charge on offer here (its name and configured price), or null: no Add griller button. */
  readonly griller: { readonly name: string; readonly amount: string } | null;
  /** T-738 S3: the table's bill request while it is open ("Bill requested", cancellable) or paid ("Paid"); null when none, cancelled or closed by staff. */
  readonly billRequest: { readonly id: string; readonly status: 'open' | 'paid'; readonly createdAt: string } | null;
}

const viewOf = (r: dinerServiceRepo.OwnServiceRequest): DinerServiceView => ({ id: r.id, kind: r.kind, reason: r.reason, status: r.status, createdAt: r.createdAt.toISOString(), declineReason: r.declineReason });

/** The table's newest bill request that still means something to the phone (open or paid), or null. `requests` is newest first. */
const billRequestOf = (requests: readonly DinerServiceView[]): DinerServiceState['billRequest'] => {
  const r = requests.find((x) => x.kind === 'bill_request' && (x.status === 'open' || x.status === 'paid'));
  return r ? { id: r.id, status: r.status as 'open' | 'paid', createdAt: r.createdAt } : null;
};

const badId = () => dinerOrderRefusal('That request could not be sent. Try again.', 'bad request id');

function cleanId(raw: unknown): string {
  try {
    return uuidInput(raw, 'The request id');
  } catch {
    throw badId();
  }
}

/** Sends a call. `alreadyCalled` = the table already had an open call, so nothing new was written (the phone says "Staff has been called."). */
export async function submitDinerCall(tx: Tx, a: DinerAccess, input: { requestId: string; reason?: string | null }): Promise<{ request: DinerServiceView; replay: boolean; alreadyCalled: boolean }> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId); // FIRST: the policies read it
  const who = await checkDinerParticipant(tx, a);
  const id = cleanId(input.requestId);
  const raw = input.reason === undefined || input.reason === null || input.reason === '' ? null : input.reason;
  if (raw !== null && !(DINER_CALL_REASON_CODES as readonly string[]).includes(raw)) throw dinerOrderRefusal('Pick one of the reasons shown, or send without one.', 'bad call reason');
  const reason = raw as DinerCallReasonCode | null;

  const seen = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (seen) {
    if (seen.participantId !== a.participantId) throw badId();
    if (seen.kind !== 'call_staff' || seen.reason !== reason) throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different call');
    return { request: viewOf(seen), replay: true, alreadyCalled: false };
  }
  const { inserted } = await dinerServiceRepo.insertService(tx, { id, orgId: a.orgId, storeId: who.storeId, sessionId: a.sessionId, participantId: a.participantId, kind: 'call_staff', reason });
  if (inserted) {
    const row = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
    if (!row) throw badId();
    return { request: viewOf(row), replay: false, alreadyCalled: false };
  }
  // Nothing written: the same id raced in, or the table already holds an open call.
  const again = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (again) {
    if (again.kind !== 'call_staff' || again.reason !== reason || again.participantId !== a.participantId) throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different call (race)');
    return { request: viewOf(again), replay: true, alreadyCalled: false };
  }
  const open = (await dinerServiceRepo.listOfTable(tx, a.orgId, a.sessionId)).find((r) => r.kind === 'call_staff' && r.status === 'open');
  if (!open) throw badId();
  return { request: viewOf(open), replay: false, alreadyCalled: true };
}

/** Asks for a griller. The request carries no price: the POS confirm adds the store's griller charge at its configured amount. */
export async function submitDinerGriller(tx: Tx, a: DinerAccess, input: { requestId: string }): Promise<{ request: DinerServiceView; replay: boolean }> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId);
  await dinerOrdersRepo.lockParticipant(tx, a.participantId); // one griller ask per phone at a time: the pending count below reads rows a parallel ask is about to write
  const who = await checkDinerParticipant(tx, a);
  const id = cleanId(input.requestId);

  const seen = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (seen) {
    if (seen.participantId !== a.participantId) throw badId();
    if (seen.kind !== 'griller') throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different request');
    return { request: viewOf(seen), replay: true };
  }
  if (!(await dinerServiceRepo.grillerOffer(tx, a.orgId))) throw dinerOrderRefusal('Extra grillers are not offered at this store. Ask your server.', 'no griller charge at the store');
  const book = await loadRuleBook(tx, a.orgId, ['customer.max_pending_requests']);
  const maxPending = book.valueOn('customer.max_pending_requests', toBusinessDate()).count();
  const waiting = await dinerServiceRepo.countOpenGrillerOwn(tx, a.orgId, a.participantId);
  if (waiting >= maxPending) throw dinerOrderRefusal(`You already have ${waiting} ${waiting === 1 ? 'griller request' : 'griller requests'} waiting for staff. Wait for ${waiting === 1 ? 'it' : 'them'} to be answered first.`, 'too many open griller requests');

  const { inserted } = await dinerServiceRepo.insertService(tx, { id, orgId: a.orgId, storeId: who.storeId, sessionId: a.sessionId, participantId: a.participantId, kind: 'griller', reason: null });
  const row = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (!row || row.participantId !== a.participantId) throw badId();
  if (!inserted && row.kind !== 'griller') throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different request (race)');
  return { request: viewOf(row), replay: !inserted };
}

/** What the phone shows: the table's service requests, whether a call is open, and the griller on offer. */
export async function listDinerService(tx: Tx, a: DinerAccess): Promise<DinerServiceState> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId);
  await checkDinerParticipant(tx, a);
  const requests = (await dinerServiceRepo.listOfTable(tx, a.orgId, a.sessionId)).map(viewOf);
  const offer = await dinerServiceRepo.grillerOffer(tx, a.orgId);
  return { requests, callOpen: requests.some((r) => r.kind === 'call_staff' && r.status === 'open'), griller: offer ? { name: offer.name, amount: offer.amount } : null, billRequest: billRequestOf(requests) };
}


/**
 * Asks for the bill. ONE open request per table (the partial unique index decides, so two phones tapping together still make one); the second tap is not an error, it answers `alreadyRequested`.
 * A replay of the same id is a no-op. Audited `diner_bill_request.requested` the one time it is written.
 */
export async function submitDinerBillRequest(tx: Tx, a: DinerAccess, input: { requestId: string }): Promise<{ request: DinerServiceView; replay: boolean; alreadyRequested: boolean }> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId);
  const who = await checkDinerParticipant(tx, a);
  const id = cleanId(input.requestId);

  const seen = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (seen) {
    if (seen.participantId !== a.participantId || seen.kind !== 'bill_request') throw badId();
    return { request: viewOf(seen), replay: true, alreadyRequested: false };
  }
  const { inserted } = await dinerServiceRepo.insertService(tx, { id, orgId: a.orgId, storeId: who.storeId, sessionId: a.sessionId, participantId: a.participantId, kind: 'bill_request', reason: null });
  if (inserted) {
    const row = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
    if (!row) throw badId();
    await auditLogRepo.appendSystem(tx, a.orgId, {
      action: 'diner_bill_request.requested',
      storeId: who.storeId,
      entityId: id,
      before: null,
      after: { tableId: a.sessionId },
      source: 'customer',
    });
    return { request: viewOf(row), replay: false, alreadyRequested: false };
  }
  const again = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (again) {
    if (again.kind !== 'bill_request' || again.participantId !== a.participantId) throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different request (race)');
    return { request: viewOf(again), replay: true, alreadyRequested: false };
  }
  const open = (await dinerServiceRepo.listOfTable(tx, a.orgId, a.sessionId)).find((r) => r.kind === 'bill_request' && r.status === 'open');
  if (!open) throw badId();
  return { request: viewOf(open), replay: false, alreadyRequested: true };
}

/** Takes the table's open bill request back. Any phone at the table may. Already cancelled = no-op; already paid or closed by staff = a plain sentence. Audited `diner_bill_request.cancelled`. */
export async function cancelDinerBillRequest(tx: Tx, a: DinerAccess, input: { requestId: string }): Promise<{ request: DinerServiceView; wrote: boolean }> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId);
  const who = await checkDinerParticipant(tx, a);
  const id = cleanId(input.requestId);
  const row = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (!row || row.kind !== 'bill_request' || row.sessionId !== a.sessionId) throw badId();
  if (row.status === 'cancelled') return { request: viewOf(row), wrote: false };
  if (row.status === 'paid') throw dinerOrderRefusal('This bill is already paid.', 'bill request already paid');
  if (row.status === 'closed') throw dinerOrderRefusal('This request was already closed by staff.', 'bill request already closed');
  if (!(await dinerServiceRepo.cancelBillRequestOwn(tx, a.orgId, id))) {
    const now = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
    if (now?.status === 'cancelled') return { request: viewOf(now), wrote: false };
    throw dinerOrderRefusal(now?.status === 'paid' ? 'This bill is already paid.' : 'This request was already closed by staff.', 'bill request no longer open');
  }
  await auditLogRepo.appendSystem(tx, a.orgId, {
    action: 'diner_bill_request.cancelled',
    storeId: who.storeId,
    entityId: id,
    before: null,
    after: { tableId: a.sessionId },
    source: 'customer',
  });
  const done = await dinerServiceRepo.getOwnTable(tx, a.orgId, id);
  if (!done) throw badId();
  return { request: viewOf(done), wrote: true };
}
