/**
 * Stock transfers between two rooms of one store — T-167.
 *
 * ⭐ **Posts nothing.** A FIFO layer is per store (T-162 invariant 6), so a transfer moves
 * quantity only: two signed `stock_movements` rows, no layer consumption, no journal entry.
 * `transfer_out`/`transfer_in` are deliberately absent from `VALUE_MOVING_KINDS`.
 *
 * ⚠️ **A frozen location refuses both legs**, and that is not code here — it is
 * `stock_movements_check_not_frozen_trg` (T-169, migration 0068), the same trigger every other
 * writer to `stock_movements` already goes through. A caller that hits a frozen location sees the
 * trigger's raised exception surface as a rejected promise, same as any other DB-level refusal in
 * this codebase (bible row 104: name the statement the database rejects).
 *
 * ⚠️ **Period lock has no `postEntry` to inherit it from here** — this is the first Phase 3 module
 * with zero journal entries. `closedStockPeriodSentenceToday` (the Manila business day, as the trigger sees it) is the direct equivalent, called explicitly.
 */
import { authorize, type Actor } from '@shareat/auth';
import { stockLedgerRepo, stockTransfersRepo, type Tx } from '@shareat/db';
import { compareQuantity, fromThousandths, quantity, toThousandths, type Quantity } from './quantity';
import { closedStockPeriodSentenceToday } from './period-guard';
import { parseRequiredQuantity } from './quantity-field';
import {
  DEFAULT_STUCK_TRANSFER_THRESHOLD_DAYS,
  validateTransferRequest,
} from './transfer-rules';
import { recordMovement, recordMovements, withSoldOutBatch } from './record-movement';

export interface TransferLineInput {
  readonly itemId: string;
  /** T-371 S3: the raw typed figure (a `Quantity` is one too) — parsed at the entry, after `authorize()`. */
  readonly quantity: string;
}

export interface CreateTransferInput {
  /** ⛔ NO `orgId`. T-231/DEF-210: derived from `actor`. A hidden form field carried this value
   *  until 2026-09-07, and the browser owned it. */
  readonly storeId: string;
  readonly fromLocationId: string;
  readonly toLocationId: string;
  readonly lines: readonly TransferLineInput[];
  readonly note?: string | null;
  readonly actor: Actor;
}

export type TransferOutcome =
  | { readonly ok: true; readonly transferId: string }
  | { readonly ok: false; readonly reason: string };

/** T-371 G3: negated in scaled bigint and minted by the one mint, never a string flip cast to the brand. */
function negate(q: Quantity): Quantity {
  return fromThousandths(-toThousandths(q));
}

/** T-371 S3 (R5, R6): every line's quantity parsed into the brand, after `authorize()`; a blank is refused. */
function parseLines(fn: string, lines: readonly TransferLineInput[]): { itemId: string; quantity: Quantity }[] {
  return lines.map((l, i) => ({
    itemId: l.itemId,
    quantity: parseRequiredQuantity(l.quantity, `${fn}: the quantity for item ${l.itemId}`, `Line ${i + 1}'s quantity`),
  }));
}

/** ⭐ Locks and checks EVERY line before writing anything — so a shortfall on line 3 never leaves
 *  lines 1–2 half-dispatched. Same "lock, then plan, then write" shape as `consume()` (T-162). */
async function checkSufficiency(
  tx: Tx,
  storeId: string,
  fromLocationId: string,
  lines: readonly { itemId: string; quantity: Quantity }[],
): Promise<{ ok: true } | { ok: false; reason: string }> {
  for (const line of lines) {
    const onHand = await stockLedgerRepo.onHandForUpdate(tx, line.itemId, fromLocationId);
    if (compareQuantity(quantity(onHand), line.quantity) < 0) {
      return {
        ok: false,
        reason: `only ${onHand} of item ${line.itemId} is on hand at the source location — cannot move ${line.quantity}`,
      };
    }
  }
  return { ok: true };
}

/**
 * ⭐ One-step "transfer now" — room-to-room in a commissary is instantaneous. Create, dispatch and
 * receive commit in ONE transaction; `in_transit` is never persisted (invariant 4).
 */
async function transferNowUnbatched(tx: Tx, input: CreateTransferInput): Promise<TransferOutcome> {
  await authorize(tx, input.actor, 'transfer_stock', { storeId: input.storeId });
  // ⭐ `authorize` has just proven this store belongs to the actor's org, so deriving the org from
  // the actor is the only reading that can be self-consistent (T-231/DEF-210).
  const orgId = input.actor.orgId;
  const parsedLines = parseLines('transferNow', input.lines);

  const validation = validateTransferRequest({ ...input, lines: parsedLines });
  if (!validation.ok) return validation;

  const now = new Date(); // read ONCE: the instant checked is the instant stamped
  const closed = await closedStockPeriodSentenceToday(tx, orgId, now, 'moved');
  if (closed) return { ok: false, reason: closed };

  const sufficiency = await checkSufficiency(tx, input.storeId, input.fromLocationId, parsedLines);
  if (!sufficiency.ok) return sufficiency;

  // ⭐ Header, movements and lines all agree on `now` from the start — `received` with its
  // dispatched/received timestamps set in this ONE insert, never a later update. The shape
  // checks (`stock_transfers_dispatched_when_in_transit_check` etc.) require the timestamp the
  // MOMENT status says `received`; there is no valid intermediate row a two-step create-then-
  // update could pass through.
  const { id: transferId } = await stockTransfersRepo.createTransfer(tx, {
    orgId,
    storeId: input.storeId,
    fromLocationId: input.fromLocationId,
    toLocationId: input.toLocationId,
    mode: 'immediate',
    status: 'received',
    dispatchedAt: now,
    dispatchedBy: input.actor.personId,
    receivedAt: now,
    receivedBy: input.actor.personId,
    note: input.note ?? null,
    createdBy: input.actor.personId,
    lines: parsedLines.map((l, i) => ({ lineNo: String(i + 1), itemId: l.itemId, quantity: l.quantity })),
  });

  const lines = await stockTransfersRepo.getTransferLines(tx, transferId);

  for (const line of lines) {
    const outMovement = await recordMovement(tx, {
      orgId,
      storeId: input.storeId,
      locationId: input.fromLocationId,
      itemId: line.itemId,
      movedAt: now,
      quantity: negate(quantity(line.quantity)),
      kind: 'transfer_out',
      sourceType: 'stock_transfer',
      sourceId: transferId,
      createdBy: input.actor.personId,
    });
    await stockTransfersRepo.setLineOutMovement(tx, line.id, outMovement.id);

    const inMovement = await recordMovement(tx, {
      orgId,
      storeId: input.storeId,
      locationId: input.toLocationId,
      itemId: line.itemId,
      movedAt: now,
      quantity: quantity(line.quantity),
      kind: 'transfer_in',
      sourceType: 'stock_transfer',
      sourceId: transferId,
      createdBy: input.actor.personId,
    });
    await stockTransfersRepo.setLineInMovement(tx, line.id, inMovement.id);
  }

  return { ok: true, transferId };
}

/** For goods that genuinely spend time in a truck. Nothing moves until `dispatch`. */
export async function saveDraft(tx: Tx, input: CreateTransferInput): Promise<TransferOutcome> {
  await authorize(tx, input.actor, 'transfer_stock', { storeId: input.storeId });
  const orgId = input.actor.orgId; // T-231/DEF-210 — see transferNow.
  const parsedLines = parseLines('saveDraft', input.lines);

  const validation = validateTransferRequest({ ...input, lines: parsedLines });
  if (!validation.ok) return validation;

  const { id: transferId } = await stockTransfersRepo.createTransfer(tx, {
    orgId,
    storeId: input.storeId,
    fromLocationId: input.fromLocationId,
    toLocationId: input.toLocationId,
    mode: 'two_step',
    status: 'draft',
    note: input.note ?? null,
    createdBy: input.actor.personId,
    lines: parsedLines.map((l, i) => ({ lineNo: String(i + 1), itemId: l.itemId, quantity: l.quantity })),
  });
  return { ok: true, transferId };
}

/** Writes the OUT leg and reserves the quantity at the destination. */
async function dispatchUnbatched(tx: Tx, actor: Actor, transferId: string): Promise<TransferOutcome> {
  const transfer = await stockTransfersRepo.getTransfer(tx, transferId);
  if (!transfer) return { ok: false, reason: `transfer ${transferId} does not exist` };
  await authorize(tx, actor, 'transfer_stock', { storeId: transfer.storeId });

  if (transfer.status !== 'draft') {
    return { ok: false, reason: `transfer ${transferId} is ${transfer.status}, not draft` };
  }

  const now = new Date(); // read ONCE: the instant checked is the instant stamped
  const closed = await closedStockPeriodSentenceToday(tx, transfer.orgId, now, 'moved');
  if (closed) return { ok: false, reason: closed };

  const lines = await stockTransfersRepo.getTransferLines(tx, transferId);
  const sufficiency = await checkSufficiency(
    tx,
    transfer.storeId,
    transfer.fromLocationId,
    lines.map((l) => ({ itemId: l.itemId, quantity: quantity(l.quantity) })), // T-371 R4: re-minted database values
  );
  if (!sufficiency.ok) return sufficiency;

  for (const line of lines) {
    const movement = await recordMovement(tx, {
      orgId: transfer.orgId,
      storeId: transfer.storeId,
      locationId: transfer.fromLocationId,
      itemId: line.itemId,
      movedAt: now,
      quantity: negate(quantity(line.quantity)),
      kind: 'transfer_out',
      sourceType: 'stock_transfer',
      sourceId: transferId,
      createdBy: actor.personId,
    });
    await stockTransfersRepo.setLineOutMovement(tx, line.id, movement.id);
    await stockTransfersRepo.createReservation(tx, {
      orgId: transfer.orgId,
      storeId: transfer.storeId,
      locationId: transfer.toLocationId,
      itemId: line.itemId,
      quantity: line.quantity,
      transferId,
    });
  }

  await stockTransfersRepo.markDispatched(tx, transferId, actor.personId, now);
  return { ok: true, transferId };
}

/** Writes the IN leg and resolves the destination reservation. */
async function receiveTransferUnbatched(tx: Tx, actor: Actor, transferId: string): Promise<TransferOutcome> {
  const transfer = await stockTransfersRepo.getTransfer(tx, transferId);
  if (!transfer) return { ok: false, reason: `transfer ${transferId} does not exist` };
  await authorize(tx, actor, 'transfer_stock', { storeId: transfer.storeId });

  if (transfer.status !== 'in_transit') {
    return { ok: false, reason: `transfer ${transferId} is ${transfer.status}, not in transit` };
  }

  const now = new Date(); // read ONCE: the instant checked is the instant stamped
  const closed = await closedStockPeriodSentenceToday(tx, transfer.orgId, now, 'moved');
  if (closed) return { ok: false, reason: closed };

  const lines = await stockTransfersRepo.getTransferLines(tx, transferId);

  for (const line of lines) {
    const movement = await recordMovement(tx, {
      orgId: transfer.orgId,
      storeId: transfer.storeId,
      locationId: transfer.toLocationId,
      itemId: line.itemId,
      movedAt: now,
      quantity: quantity(line.quantity),
      kind: 'transfer_in',
      sourceType: 'stock_transfer',
      sourceId: transferId,
      createdBy: actor.personId,
    });
    await stockTransfersRepo.setLineInMovement(tx, line.id, movement.id);
    // ⭐ Invariant 5. Resolves the reservation dispatch created; never double-releases (repo's
    // conditional UPDATE — see stock-transfers.ts).
    await stockTransfersRepo.releaseReservation(tx, transferId, line.itemId, now);
  }

  await stockTransfersRepo.markReceived(tx, transferId, actor.personId, now);
  return { ok: true, transferId };
}

/**
 * ⭐ Void reverses whatever the transfer actually did, branching on its status — never guesses,
 * never invents a leg. A `draft` has no stock effect at all. `in_transit` has an OUT leg and a
 * live reservation. `received` (two-step OR immediate) has both legs and, for two-step, an
 * ALREADY-released reservation that must not be released again (invariant 5, tested explicitly).
 */
async function voidTransferUnbatched(
  tx: Tx,
  actor: Actor,
  transferId: string,
  reason: string,
): Promise<TransferOutcome> {
  const transfer = await stockTransfersRepo.getTransfer(tx, transferId);
  if (!transfer) return { ok: false, reason: `transfer ${transferId} does not exist` };
  await authorize(tx, actor, 'void_transfer', { storeId: transfer.storeId });

  if (transfer.status === 'void') {
    return { ok: false, reason: `transfer ${transferId} is already void` };
  }
  if (!reason.trim()) {
    return { ok: false, reason: 'a void needs a reason' };
  }

  const now = new Date(); // read ONCE: the instant checked is the instant stamped
  const closed = await closedStockPeriodSentenceToday(tx, transfer.orgId, now, 'moved');
  if (closed) return { ok: false, reason: closed };

  const lines = await stockTransfersRepo.getTransferLines(tx, transferId);

  if (transfer.status === 'in_transit' || transfer.status === 'received') {
    // The reversal rows go in as ONE batch (the sold-out state settles once, on the net), then the reservations are released.
    const reversals: stockLedgerRepo.RecordMovementInput[] = [];
    for (const line of lines) {
      if (line.outMovementId) {
        reversals.push({
          orgId: transfer.orgId,
          storeId: transfer.storeId,
          locationId: transfer.fromLocationId,
          itemId: line.itemId,
          movedAt: now,
          quantity: quantity(line.quantity),
          kind: 'transfer_out',
          sourceType: 'stock_transfer_void',
          sourceId: transferId,
          journalEntryId: null,
          reversalOfId: line.outMovementId,
          createdBy: actor.personId,
        });
      }
      if (line.inMovementId) {
        reversals.push({
          orgId: transfer.orgId,
          storeId: transfer.storeId,
          locationId: transfer.toLocationId,
          itemId: line.itemId,
          movedAt: now,
          quantity: negate(quantity(line.quantity)),
          kind: 'transfer_in',
          sourceType: 'stock_transfer_void',
          sourceId: transferId,
          journalEntryId: null,
          reversalOfId: line.inMovementId,
          createdBy: actor.personId,
        });
      }
    }
    await recordMovements(tx, reversals);
    for (const line of lines) {
      // ⭐ No-op when receive already resolved it (invariant 5's double-release guard). Only a
      // still-in-transit void actually releases anything here.
      await stockTransfersRepo.releaseReservation(tx, transferId, line.itemId, now);
    }
  }

  await stockTransfersRepo.markVoid(tx, transferId, actor.personId, reason.trim(), now);
  return { ok: true, transferId };
}

export interface StuckTransfer {
  readonly id: string;
  readonly fromLocationId: string;
  readonly toLocationId: string;
  readonly dispatchedAt: Date;
}

/** Per-store — v1's own default of 3 days, never a cross-store scan. */
export async function stuckTransfers(
  tx: Tx,
  storeId: string,
  thresholdDays: number = DEFAULT_STUCK_TRANSFER_THRESHOLD_DAYS,
): Promise<StuckTransfer[]> {
  const rows = await stockTransfersRepo.stuckTransfers(tx, storeId, thresholdDays);
  return rows.map((r) => ({
    id: r.id,
    fromLocationId: r.fromLocationId,
    toLocationId: r.toLocationId,
    dispatchedAt: r.dispatchedAt,
  }));
}

// T-673 S2: every stock writer settles the auto sold-out state ONCE per call, on the net state (see stock/record-movement.ts).
export const transferNow = (...args: Parameters<typeof transferNowUnbatched>): ReturnType<typeof transferNowUnbatched> => withSoldOutBatch(args[0], () => transferNowUnbatched(...args));
export const dispatch = (...args: Parameters<typeof dispatchUnbatched>): ReturnType<typeof dispatchUnbatched> => withSoldOutBatch(args[0], () => dispatchUnbatched(...args));
export const receiveTransfer = (...args: Parameters<typeof receiveTransferUnbatched>): ReturnType<typeof receiveTransferUnbatched> => withSoldOutBatch(args[0], () => receiveTransferUnbatched(...args));
export const voidTransfer = (...args: Parameters<typeof voidTransferUnbatched>): ReturnType<typeof voidTransferUnbatched> => withSoldOutBatch(args[0], () => voidTransferUnbatched(...args));
