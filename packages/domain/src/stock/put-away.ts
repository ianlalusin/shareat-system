/**
 * T-785 S2 (WO-23, bible rows 620 and 621) — a second person counts waiting goods into a room.
 *
 * The recorded number is never told to the person counting: no reply, error or audit row here carries it. A try that does not match
 * moves nothing; the same number again moves and leaves the difference for a manager (`put-away-decisions.ts`). The third try on the same waiting amount is
 * final whatever the number, so the recorded one cannot be guessed.
 */
import { authorize, type Actor } from '@shareat/auth';
import { advisoryLocksRepo, auditLogRepo, itemsRepo, stockLedgerRepo, stockLocationsRepo, stockPutawayRepo, type Tx } from '@shareat/db';
import { decimal } from '@shareat/core/money';
import { refuse } from '../shared/refusal';
import { toBaseUnits } from '../deliveries/receive';
import { parseRequiredQuantity } from './quantity-field';
import { closedStockPeriodSentenceToday } from './period-guard';
import { compareQuantity, quantity, ZERO_QUANTITY, type Quantity } from './quantity';
import { withSoldOutBatch } from './record-movement';
import { moveNow } from './transfer-mover';
import { countingUnit, recordedBy, waitingAt, type WaitingItem } from './waiting';

export const RECORDED_IT_SENTENCE = 'You recorded this delivery. Another person must count it in.';

const REPLY = {
  moved: 'Moved.',
  fewer: 'This does not match what was recorded.',
  more: 'This does not match what was recorded.',
  short_moved: 'Moved. A manager will check the rest.',
  more_to_come: 'Moved. The rest keeps waiting.',
  extra_moved: 'Moved. A manager will check the extra.',
  not_waiting: 'Not on any delivery. Saved for a manager.',
} as const;
export type PutAwayOutcome = keyof typeof REPLY;

export const PUTAWAY_TRIES = 3;

export interface PutAwayInput {
  readonly requestId: string;
  readonly storeId: string;
  readonly roomId: string;
  readonly lines: readonly { readonly itemId: string; readonly quantity: string }[];
  /** "More to come", pressed after a number that was too low. */
  readonly answer?: 'more_to_come' | null;
}

export interface PutAwayReplyLine {
  readonly itemId: string;
  readonly outcome: PutAwayOutcome;
  readonly message: string;
  readonly unit: string;
  /** The next count of this item is the last one. */
  readonly lastTry?: boolean;
}

const reply = (itemId: string, outcome: PutAwayOutcome, unit: string, tryNo: number): PutAwayReplyLine => ({
  itemId,
  outcome,
  message: REPLY[outcome],
  unit,
  ...((outcome === 'fewer' || outcome === 'more') && tryNo === PUTAWAY_TRIES - 1 ? { lastTry: true } : {}),
});

async function receivingRoomId(tx: Tx, storeId: string): Promise<string | null> {
  const rooms = await stockLocationsRepo.listActiveLocations(tx, storeId);
  return rooms.find((r) => r.purpose === 'receiving')?.id ?? null;
}

/** What waits to be counted, oldest first: the items and the unit to count each in. No numbers. `recorded`: this person recorded it, so another counts it. */
export async function waitingForCount(tx: Tx, actor: Actor, input: { storeId: string }): Promise<{ itemId: string; name: string; code: string; unit: string; recorded?: true }[]> {
  await authorize(tx, actor, 'put_away_stock', { storeId: input.storeId });
  const out: { since: number; row: { itemId: string; name: string; code: string; unit: string; recorded?: true } }[] = [];
  for (const w of (await waitingAt(tx, actor.orgId, input.storeId)).values()) {
    const item = await itemsRepo.getItemById(tx, actor.orgId, w.itemId);
    if (!item) continue;
    out.push({
      since: w.deliveries[w.deliveries.length - 1]?.receivedAt.getTime() ?? 0,
      row: { itemId: item.id, name: item.name, code: item.code, unit: countingUnit(w, item.baseUnit).unit, ...(recordedBy(w, actor.personId) ? { recorded: true as const } : {}) },
    });
  }
  return out.sort((a, b) => a.since - b.since || a.row.name.localeCompare(b.row.name)).map((o) => o.row);
}

async function replay(tx: Tx, actor: Actor, input: PutAwayInput, lines: readonly { itemId: string; quantity: Quantity }[]): Promise<PutAwayReplyLine[] | null> {
  const rows = await stockPutawayRepo.rowsOfRequest(tx, actor.orgId, input.requestId);
  if (rows.length === 0) return null;
  const byItem = new Map(rows.map((r) => [r.itemId, r]));
  const same =
    rows.length === lines.length &&
    lines.every((l) => {
      const row = byItem.get(l.itemId);
      return (
        row && row.personId === actor.personId && row.storeId === input.storeId && row.roomId === input.roomId &&
        compareQuantity(toBaseUnits(l.quantity, row.unitFactor), quantity(row.counted)) === 0
      );
    });
  if (!same) throw refuse('putAway: request id reused with other figures', 'This count was already sent with different figures. Reload and count again.');
  return lines.map((l) => {
    const row = byItem.get(l.itemId)!;
    return reply(l.itemId, row.result, row.unit, row.tryNo);
  });
}

async function putAwayUnbatched(tx: Tx, actor: Actor, input: PutAwayInput): Promise<{ lines: PutAwayReplyLine[] }> {
  await authorize(tx, actor, 'put_away_stock', { storeId: input.storeId });
  const lines = input.lines.map((l, i) => ({
    itemId: l.itemId,
    quantity: parseRequiredQuantity(l.quantity, `putAway: the count of item ${l.itemId}`, `Line ${i + 1}'s count`),
  }));
  if (lines.length === 0) throw refuse('putAway: no lines', 'Pick an item and type how many you counted.');
  if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw refuse('putAway: an item twice', 'Each item can be counted only once at a time.');
  if (lines.some((l) => compareQuantity(l.quantity, ZERO_QUANTITY) <= 0)) throw refuse('putAway: count not above zero', 'Type how many you counted. It must be more than zero.');

  await advisoryLocksRepo.lockPutAwayRequest(tx, actor.orgId, input.requestId);
  const before = await replay(tx, actor, input, lines);
  if (before) return { lines: before };

  const room = await stockLocationsRepo.getLocation(tx, input.roomId);
  if (!room || room.storeId !== input.storeId || room.status !== 'active' || room.purpose === 'receiving') {
    throw refuse(`putAway: room ${input.roomId} cannot take goods`, 'Pick a room to put them in.');
  }
  const now = new Date();
  const closed = await closedStockPeriodSentenceToday(tx, actor.orgId, now, 'moved');
  if (closed) throw refuse(`putAway: ${closed}`, closed);
  const receivingId = await receivingRoomId(tx, input.storeId);

  const out = new Map<string, PutAwayReplyLine>();
  // Sorted so two requests naming the same items lock them in one order.
  for (const line of [...lines].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
    const item = await itemsRepo.getItemById(tx, actor.orgId, line.itemId);
    if (!item) throw refuse(`putAway: item ${line.itemId} does not exist`, 'That item does not exist.');
    await advisoryLocksRepo.lockPutAwayItem(tx, input.storeId, line.itemId);
    if (receivingId) await stockLedgerRepo.onHandForUpdate(tx, line.itemId, receivingId);
    const waiting: WaitingItem | undefined = (await waitingAt(tx, actor.orgId, input.storeId)).get(line.itemId);
    if (waiting && recordedBy(waiting, actor.personId)) throw refuse(`putAway: ${actor.personId} recorded item ${line.itemId}`, RECORDED_IT_SENTENCE);

    const { unit, factor } = countingUnit(waiting, item.baseUnit);
    const counted = toBaseUnits(line.quantity, factor);
    const waitingNow = waiting?.onHand ?? ZERO_QUANTITY;
    const previous = await stockPutawayRepo.latestTry(tx, actor.orgId, input.storeId, line.itemId, actor.personId);
    const retrying =
      previous && (previous.result === 'fewer' || previous.result === 'more') && compareQuantity(quantity(previous.waiting), waitingNow) === 0 ? previous : undefined;
    const sameAgain = !!retrying && compareQuantity(quantity(retrying.counted), counted) === 0;
    const tryNo = retrying ? retrying.tryNo + 1 : 1;
    const final = sameAgain || tryNo >= PUTAWAY_TRIES;

    let outcome: PutAwayOutcome;
    let move: Quantity | null = null;
    const side = waiting ? compareQuantity(counted, waitingNow) : 0;
    if (!waiting) outcome = 'not_waiting';
    else if (side === 0) [outcome, move] = ['moved', counted];
    else if (!final) outcome = side < 0 ? 'fewer' : 'more';
    else if (side > 0) [outcome, move] = ['extra_moved', waitingNow];
    else [outcome, move] = [input.answer === 'more_to_come' ? 'more_to_come' : 'short_moved', counted];

    const transferId = move
      ? (await moveNow(tx, { orgId: actor.orgId, storeId: input.storeId, fromLocationId: waiting!.receivingId, toLocationId: input.roomId, lines: [{ itemId: line.itemId, quantity: move }], note: 'Counted into a room', actor, now })).transferId
      : null;
    const { id } = await stockPutawayRepo.insertCount(tx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      requestId: input.requestId,
      personId: actor.personId,
      roomId: input.roomId,
      itemId: line.itemId,
      counted,
      waiting: waitingNow,
      unit,
      unitFactor: decimal(factor, '14,6'),
      tryNo,
      result: outcome,
      transferId,
      deliveryId: waiting?.deliveries[0]?.deliveryId ?? null,
    });
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'stock.put_away',
      storeId: input.storeId,
      entityId: id,
      before: null,
      after: { itemId: line.itemId, roomId: input.roomId, result: outcome, ...(transferId ? { transferId } : {}) },
      source: 'web',
    });
    out.set(line.itemId, reply(line.itemId, outcome, unit, tryNo));
  }
  return { lines: lines.map((l) => out.get(l.itemId)!) };
}

export const putAway = (...args: Parameters<typeof putAwayUnbatched>): ReturnType<typeof putAwayUnbatched> => withSoldOutBatch(args[0], () => putAwayUnbatched(...args));
