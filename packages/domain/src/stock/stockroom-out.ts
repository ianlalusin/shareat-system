/**
 * T-785 S4 (WO-25) — the stockroom phone takes goods out of a room. It moves nothing itself: each reason calls the function the big screen calls
 * (`transferNow`, `saveUsageDraft`, `recordReturn`). Added here: the amount in the room, and a request id so a retry records once.
 *
 * The request is remembered in the audit log (`stock.taken_out`, entity id = the request id), written in the same transaction: no new table.
 */
import { createHash } from 'node:crypto';
import { authorize, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { advisoryLocksRepo, auditLogRepo, itemsRepo, stockLedgerRepo, stockLocationsRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { compareQuantity, quantity, ZERO_QUANTITY, type Quantity } from './quantity';
import { parseRequiredQuantity } from './quantity-field';
import { transferNow } from './transfers';
import { saveUsageDraft } from './usage-records';
import { recordReturn } from './supplier-returns';
import { returnableLines } from './returnable';
import { waitingView } from './waiting';
import { RECEIVING_SENTENCE } from './consume';
import { businessDateOf } from '../pos/shared';

export const OUT_RIGHT = {
  move: 'transfer_stock',
  used: 'record_stock_movement',
  waste: 'record_wastage',
  return: 'record_supplier_return',
} as const;
export type OutReason = keyof typeof OUT_RIGHT;

export type TakeOutInput = {
  readonly requestId: string;
  readonly storeId: string;
  readonly roomId: string;
  readonly lines: readonly { readonly itemId: string; readonly quantity: string }[];
} & (
  | { readonly reason: 'move'; readonly toRoomId: string }
  | { readonly reason: 'used' }
  | { readonly reason: 'waste'; readonly wastageReason: string }
  | { readonly reason: 'return'; readonly supplierId: string; readonly deliveryId: string; readonly why: string }
);

export interface TakeOutDone {
  readonly done: 'Done' | 'Sent to the manager';
}

interface Line {
  readonly itemId: string;
  readonly quantity: Quantity;
}
interface Held extends Line {
  readonly name: string;
  readonly unit: string;
  readonly kind: string;
}

const ENTITY = 'stock_movements';
const DONE: Record<OutReason, TakeOutDone['done']> = { move: 'Done', used: 'Sent to the manager', waste: 'Sent to the manager', return: 'Done' };

const plain = (q: string) => (q.includes('.') ? q.replace(/0+$/, '').replace(/\.$/, '') : q);

function fingerprint(actor: Actor, input: TakeOutInput, lines: readonly Line[]): string {
  const { requestId: _id, lines: _lines, ...rest } = input;
  const what = [actor.personId, Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)), lines.map((l) => [l.itemId, l.quantity]).sort()];
  return createHash('sha256').update(JSON.stringify(what)).digest('hex');
}

/** The reused functions answer `{ ok: false }`; thrown, so nothing of this request is committed. */
function must<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  if (!outcome.ok) {
    const { reason } = outcome as unknown as { reason: string };
    throw refuse(`takeOut: ${reason}`, reason);
  }
  return outcome as Extract<T, { ok: true }>;
}

async function write(tx: Tx, actor: Actor, input: TakeOutInput, lines: readonly Held[]): Promise<string> {
  const bare = lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity }));
  if (input.reason === 'move') {
    const to = await stockLocationsRepo.getLocation(tx, input.toRoomId);
    if (!to || to.storeId !== input.storeId || to.status !== 'active' || to.purpose === 'receiving' || to.id === input.roomId) {
      throw refuse(`takeOut: cannot move to room ${input.toRoomId}`, 'Pick a room to move them to.');
    }
    return must(await transferNow(tx, { storeId: input.storeId, fromLocationId: input.roomId, toLocationId: to.id, lines: bare, note: null, actor })).transferId;
  }
  if (input.reason === 'used' || input.reason === 'waste') {
    const waste = input.reason === 'waste';
    // A storage room is refused by the database (0067).
    const draft = await saveUsageDraft(tx, actor, {
      orgId: actor.orgId, storeId: input.storeId, locationId: input.roomId, kind: waste ? 'wastage' : 'usage', usedOn: await businessDateOf(tx, actor.orgId, input.storeId, undefined),
      reasonCode: waste ? input.wastageReason : null, departmentId: null, lines: bare,
    });
    return must(draft).recordId;
  }
  if (input.reason === 'return') {
    if (!input.why.trim()) throw refuse('takeOut: a return without a reason', 'A return needs a reason.');
    const onDelivery = (await returnableLines(tx, input.storeId)).filter((l) => l.delivery_id === input.deliveryId);
    if (onDelivery.length === 0) throw refuse(`takeOut: nothing to return on delivery ${input.deliveryId}`, 'Pick the supplier and the delivery.');
    // Before any amount is named: a delivery still waiting for its count shows its figures to nobody else (T-785).
    if ((await waitingView(tx, actor, input.storeId)).hiddenDeliveries.has(input.deliveryId)) throw refuse('takeOut: a waiting delivery', RECEIVING_SENTENCE);
    const back = lines.map((l) => {
      const ofItem = onDelivery.filter((r) => r.item_id === l.itemId);
      // One return line per item (`recordReturn` takes an item from a room once), so it must fit on one delivery line.
      const line = ofItem.find((r) => compareQuantity(r.returnable, l.quantity) >= 0);
      if (!line) {
        if (ofItem.length === 0) throw refuse(`takeOut: item ${l.itemId} is not on the delivery`, `${l.name} is not on that delivery.`);
        const most = ofItem.map((r) => r.returnable).reduce((a, b) => (compareQuantity(a, b) >= 0 ? a : b));
        const amount = `Only ${plain(most)} ${l.unit} of ${l.name}`;
        const sentence = ofItem.length === 1 ? `${amount} can still go back from this delivery.` : `${amount} can go back in one return from this delivery. Return the rest after it.`;
        throw refuse(`takeOut: ${sentence}`, sentence);
      }
      return { itemId: l.itemId, itemKind: l.kind, locationId: input.roomId, quantity: l.quantity, deliveryLineId: line.delivery_line_id };
    });
    return must(await recordReturn(tx, { storeId: input.storeId, supplierId: input.supplierId, deliveryId: input.deliveryId, returnedOn: toBusinessDate(), reason: input.why, lines: back, actor })).returnId;
  }
  throw refuse(`takeOut: no such reason ${(input as { reason: string }).reason}`, 'Pick what the goods are for.');
}

export async function takeOut(tx: Tx, actor: Actor, input: TakeOutInput): Promise<TakeOutDone> {
  if (!Object.hasOwn(OUT_RIGHT, input.reason)) throw refuse('takeOut: no reason', 'Pick what the goods are for.');
  // Before anything is read: the refusals below name amounts.
  await authorize(tx, actor, OUT_RIGHT[input.reason], { storeId: input.storeId });
  const lines: Line[] = input.lines.map((l, i) => ({
    itemId: l.itemId,
    quantity: parseRequiredQuantity(l.quantity, `takeOut: the quantity of item ${l.itemId}`, `Line ${i + 1}'s quantity`),
  }));
  if (lines.length === 0) throw refuse('takeOut: no lines', 'Pick an item and type how many.');
  if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw refuse('takeOut: an item twice', 'Put each item on one line.');
  if (lines.some((l) => compareQuantity(l.quantity, ZERO_QUANTITY) <= 0)) throw refuse('takeOut: not above zero', 'Type how many. It must be more than zero.');

  await advisoryLocksRepo.lockPutAwayRequest(tx, actor.orgId, input.requestId);
  const sent = fingerprint(actor, input, lines);
  const before = await auditLogRepo.latestForEntity(tx, actor.orgId, { entity: ENTITY, entityId: input.requestId, action: 'stock.taken_out' });
  if (before) {
    if ((before.after as { sent?: string } | null)?.sent !== sent) {
      throw refuse('takeOut: request id reused with other figures', 'This was already sent with different figures. Reload and try again.');
    }
    return { done: DONE[input.reason] };
  }

  const room = await stockLocationsRepo.getLocation(tx, input.roomId);
  if (!room || room.storeId !== input.storeId || room.status !== 'active' || room.purpose === 'receiving') {
    throw refuse(`takeOut: cannot take from room ${input.roomId}`, 'Pick a room to take them from.');
  }
  const held: Held[] = [];
  // Sorted so two phones taking the same items lock them in one order.
  for (const line of [...lines].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
    const item = await itemsRepo.getItemById(tx, actor.orgId, line.itemId);
    if (!item) throw refuse(`takeOut: item ${line.itemId} does not exist`, 'That item does not exist.');
    const onHand = await stockLedgerRepo.onHandForUpdate(tx, line.itemId, room.id);
    if (compareQuantity(quantity(onHand), line.quantity) < 0) {
      const sentence = `Only ${plain(onHand)} ${item.baseUnit} of ${item.name} is in ${room.name}.`;
      throw refuse(`takeOut: ${sentence}`, sentence);
    }
    held.push({ ...line, name: item.name, unit: item.baseUnit, kind: item.kind });
  }

  const recordId = await write(tx, actor, input, held);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'stock.taken_out',
    storeId: input.storeId,
    entityId: input.requestId,
    before: null,
    after: { reason: input.reason, roomId: input.roomId, recordId, sent, lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })) },
    source: 'web',
  });
  return { done: DONE[input.reason] };
}
