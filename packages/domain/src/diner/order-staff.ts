/**
 * T-723 - the POS side of the diner's order requests: the "From phones" queue, Confirm and Decline. docs/tasks/723-diner-orders.md rulings 1, 5, 6.
 *
 * Runs as the staff principal (`shareat_app`). A person needs what `addLines` / `requestRefill` already ask for - `record_sale` or `request_pos_refill` at the store - and NOTHING stricter
 * (a server's phone must be able to confirm); nobody else sees the queue, confirms or declines. The diner role has no way here at all.
 *
 * Confirm calls the existing `addLines` (add-ons) or `requestRefill` (refills) with the confirming person as the actor, so price (from the menu now, the phone's figure is not even stored), kitchen
 * route, audit, sold-out and every POS rule stay in that one place. The lines are billed AT CONFIRM, like any line staff type. The line ids are derived from the request id, so a retried confirm
 * writes nothing twice. A request that is no longer pending, or whose table is paid or voided, is refused in plain words and writes nothing.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { dinerOrdersRepo, posV2Repo, type DinerRequestLine, type Tx } from '@shareat/db';
import { assertFieldRules } from '../shared/field-rules-assert';
import { gone, refuse } from '../shared/refusal';
import { POS_REASON_RULES } from '../field-rules/pos';
import { addLines, requestRefill } from '../pos/order';
import { audit, requireContext, uuidInput, uuidv5 } from '../pos/shared';
import { standLabel } from '../pos/stand-label';
import type { DinerRequestKind } from './orders';

/** Names the line ids a request writes: `uuidv5(<index>, <request id>)` (the shared helper's namespace is the second argument). One place, so a retry derives the same ids. */
export const dinerRequestLineId = (requestId: string, index: number): string => uuidv5(`diner-request-line:${index}`, requestId);

export interface QueuedRequestView {
  readonly id: string;
  readonly sessionId: string;
  readonly tableLabel: string;
  readonly kind: DinerRequestKind;
  readonly lines: readonly DinerRequestLine[];
  readonly createdAt: string;
  readonly expiresAt: string;
}

/** The right every confirm, decline and list asks for: the one `addLines` / `requestRefill` already ask for. Refuses a person with neither. */
async function authorizeStaff(tx: Tx, actor: Actor, storeId: string): Promise<void> {
  if (await can(tx, actor, 'record_sale', { storeId })) return;
  await authorize(tx, actor, 'request_pos_refill', { storeId });
}

/** The store's waiting phone orders, oldest first (optionally one table). Expires what ran out of life or lost its table first, so the list never shows a dead request. */
export async function listDinerRequestsForPos(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId?: string }): Promise<QueuedRequestView[]> {
  const storeId = uuidInput(input.storeId, 'The store id');
  await authorizeStaff(tx, actor, storeId);
  await requireContext(tx, actor, storeId, input.pairingId, true);
  if ((await dinerOrdersRepo.expireDue(tx, actor.orgId, storeId)) > 0) await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  const rows = await dinerOrdersRepo.listPending(tx, actor.orgId, storeId, input.sessionId ? uuidInput(input.sessionId, 'The table id') : undefined);
  return rows.map((r) => ({
    id: r.id,
    sessionId: r.sessionId,
    tableLabel: standLabel({ number: r.standNumber ?? undefined, name: r.standName ?? undefined }),
    kind: r.kind,
    lines: r.lines,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
  }));
}

/** How many phone orders wait at each open table of the store (the floor badge). */
export async function dinerRequestCounts(tx: Tx, actor: Actor, input: { storeId: string }): Promise<Record<string, number>> {
  const storeId = uuidInput(input.storeId, 'The store id');
  await authorizeStaff(tx, actor, storeId);
  return Object.fromEntries(await dinerOrdersRepo.pendingCountsBySession(tx, actor.orgId, storeId));
}

async function lockPending(tx: Tx, actor: Actor, storeId: string, requestId: string) {
  const row = await dinerOrdersRepo.lockRequest(tx, actor.orgId, storeId, requestId);
  if (!row) throw gone(`diner request ${requestId} not found`, 'phone order');
  return row;
}

const stateSentence = (status: string): string =>
  status === 'declined' ? 'This phone order was already declined.' : status === 'expired' ? 'This phone order ran out of time. Ask the table to send it again.' : 'This phone order was already handled.';

/**
 * Confirms a request: writes its lines through addLines / requestRefill as `actor`, marks the request confirmed with the written line ids, audits it, bumps the screens.
 * A confirm of an already-confirmed request answers `wrote: false` (a double tap, a retry). Throws a plain refusal when the table is no longer open, the request is declined or expired,
 * or the existing POS rules refuse a line (sold out since, no price, a package where an add-on was asked): nothing is written then and the request stays pending for the server to decline.
 */
export async function confirmDinerRequest(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; requestId: string }): Promise<{ wrote: boolean; lineIds: string[] }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  const requestId = uuidInput(input.requestId, 'The request id');
  await authorizeStaff(tx, actor, storeId);
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const row = await lockPending(tx, actor, storeId, requestId);
  const lineIds = row.lines.map((_, i) => dinerRequestLineId(requestId, i));
  if (row.status === 'confirmed') return { wrote: false, lineIds: row.confirmedLineIds ?? lineIds };
  if (row.status !== 'pending') throw refuse(`diner request is ${row.status}`, stateSentence(row.status));
  const session = await posV2Repo.lockSession(tx, actor.orgId, storeId, row.sessionId);
  if (!session) throw gone(`pos: table session ${row.sessionId} not found`, 'table');
  if (session.status !== 'open') throw refuse(`pos: session is ${session.status}`, session.status === 'paid' ? 'This table is already paid.' : 'This table was voided.');
  const at = await dinerOrdersRepo.dbNow(tx); // the DATABASE's clock, as the phone side judges it (a sold-out mark counts if it was set by this moment)
  if (row.kind === 'addon') {
    await addLines(tx, actor, {
      storeId,
      pairingId,
      sessionId: row.sessionId,
      lines: row.lines.map((l, i) => ({ lineId: lineIds[i]!, menuItemId: l.itemId, variantId: l.variantId, qty: l.qty, optionValueIds: [...l.optionValueIds], addedAtDevice: at })),
    });
  } else {
    await requestRefill(tx, actor, {
      storeId,
      pairingId,
      sessionId: row.sessionId,
      lines: row.lines.map((l, i) => ({ lineId: lineIds[i]!, menuItemId: l.itemId, qty: l.qty, optionValueIds: [...l.optionValueIds], addedAtDevice: at })),
    });
  }
  if (!(await dinerOrdersRepo.markConfirmed(tx, actor.orgId, requestId, { decidedBy: actor.personId, lineIds }))) throw refuse('diner request no longer pending', stateSentence('confirmed'));
  await audit(tx, actor, 'pos.diner_request_confirmed', { storeId, entityId: requestId, pairingId, at, after: { sessionId: row.sessionId, kind: row.kind, lineIds } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true, lineIds };
}

/** Declines a request with a reason the phone shows. Declining an already-declined request is a no-op; a confirmed or expired one is refused. */
export async function declineDinerRequest(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; requestId: string; reason: string }): Promise<{ wrote: boolean }> {
  const storeId = uuidInput(input.storeId, 'The store id');
  const requestId = uuidInput(input.requestId, 'The request id');
  await authorizeStaff(tx, actor, storeId);
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const reason = assertFieldRules(POS_REASON_RULES, { reason: input.reason }).reason;
  if (!reason) throw refuse('diner request: no reason', 'Give a reason the diner will read.');
  const row = await lockPending(tx, actor, storeId, requestId);
  if (row.status === 'declined') return { wrote: false };
  if (row.status === 'confirmed') throw refuse('diner request already confirmed', 'This phone order was already confirmed, so it cannot be declined.');
  if (row.status !== 'pending') throw refuse(`diner request is ${row.status}`, stateSentence(row.status));
  if (!(await dinerOrdersRepo.markDeclined(tx, actor.orgId, requestId, { decidedBy: actor.personId, reason }))) throw refuse('diner request no longer pending', stateSentence('declined'));
  await audit(tx, actor, 'pos.diner_request_declined', { storeId, entityId: requestId, pairingId, at: new Date(), after: { sessionId: row.sessionId, kind: row.kind, reason } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true };
}
