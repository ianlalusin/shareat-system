/**
 * T-785 S2 — the manager's list of goods still waiting and counts that did not match, and the four choices. No choice posts anything
 * of its own: each calls the supplier return, the count adjustment, or Void delivery that already exists.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, deliveriesRepo, itemsRepo, personsRepo, stockLedgerRepo, stockPutawayRepo, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { voidDelivery } from '../deliveries/void';
import { toBaseUnits } from '../deliveries/receive';
import { gone, refuse } from '../shared/refusal';
import { commitCountSession } from './count-sessions';
import { closedStockPeriodSentenceToday } from './period-guard';
import { compareQuantity, fromThousandths, quantity, subtractQuantity, toThousandths, ZERO_QUANTITY, type Quantity } from './quantity';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from './receipt-posting';
import { recordReturn } from './supplier-returns';
import { voidTransfer } from './transfers';
import { PUTAWAY_TRIES } from './put-away';
import { waitingAt, type WaitingItem } from './waiting';

export type PutAwayChoice = 'supplier_owes' | 'missing' | 'wrong_entry' | 'add_goods' | 'ignore';

export interface WaitingRow {
  /** Null for goods nobody has counted yet: there is nothing to decide. */
  readonly countId: string | null;
  readonly itemId: string;
  readonly itemName: string;
  readonly itemCode: string;
  readonly unit: string;
  readonly since: Date | null;
  readonly recordedBy: string;
  readonly recorded: Quantity;
  readonly counted: Quantity | null;
  /** Set when it took three counts: the last one stood whatever it was. */
  readonly tries?: number;
  /** Counted less recorded. */
  readonly difference: Quantity | null;
  readonly choices: readonly PutAwayChoice[];
}

const oldest = (w: WaitingItem | undefined): Date | null => w?.deliveries[w.deliveries.length - 1]?.receivedAt ?? null;

export async function waitingList(tx: Tx, actor: Actor, storeId: string): Promise<WaitingRow[]> {
  await authorize(tx, actor, 'commit_count', { storeId });
  const waiting = await waitingAt(tx, actor.orgId, storeId);
  const open = await stockPutawayRepo.openDifferences(tx, actor.orgId, storeId);
  const names = new Map<string, string>();
  const nameOf = async (ids: readonly string[]) => {
    for (const id of ids) if (!names.has(id)) names.set(id, (await personsRepo.getPersonById(tx, actor.orgId, id))?.displayName ?? '—');
    return [...new Set(ids.map((id) => names.get(id)!))].join(', ');
  };
  const row = async (itemId: string, rest: Omit<WaitingRow, 'itemId' | 'itemName' | 'itemCode' | 'unit'>): Promise<WaitingRow> => {
    const item = await itemsRepo.getItemById(tx, actor.orgId, itemId);
    return { itemId, itemName: item?.name ?? '—', itemCode: item?.code ?? '', unit: item?.baseUnit ?? '', ...rest };
  };

  const out: WaitingRow[] = [];
  const decidable = new Set<string>();
  for (const c of open) {
    const w = waiting.get(c.itemId);
    const counted = quantity(c.counted);
    const recorded = quantity(c.waiting);
    const short = c.result === 'short_moved';
    if (short) decidable.add(c.itemId);
    const delivery = c.deliveryId ? await deliveriesRepo.getDeliveryDocument(tx, actor.orgId, c.deliveryId) : undefined;
    const standing = !!delivery && delivery.status === 'received';
    const choices: PutAwayChoice[] = short
      ? w
        ? ['supplier_owes', 'missing', ...(standing ? (['wrong_entry'] as const) : [])]
        : ['ignore']
      : ['add_goods', ...(standing ? (['wrong_entry'] as const) : []), 'ignore'];
    out.push(
      await row(c.itemId, {
        countId: c.id,
        since: delivery?.receivedAt ?? c.countedAt,
        recordedBy: delivery ? await nameOf([delivery.receivedBy ?? delivery.createdBy]) : '—',
        recorded,
        counted,
        ...(c.tryNo >= PUTAWAY_TRIES ? { tries: c.tryNo } : {}),
        difference: subtractQuantity(counted, recorded),
        choices,
      }),
    );
  }
  for (const w of waiting.values()) {
    if (decidable.has(w.itemId)) continue;
    out.push(
      await row(w.itemId, {
        countId: null,
        since: oldest(w),
        recordedBy: await nameOf(w.deliveries.flatMap((d) => d.recorderIds)),
        recorded: w.onHand,
        counted: null,
        difference: null,
        choices: [],
      }),
    );
  }
  return out.sort((a, b) => (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0));
}

async function openCount(tx: Tx, actor: Actor, countId: string) {
  const row = await stockPutawayRepo.getCountForUpdate(tx, actor.orgId, countId);
  if (!row) throw gone(`putaway count ${countId} does not exist`, 'count');
  await authorize(tx, actor, 'commit_count', { storeId: row.storeId });
  if (row.decision) throw refuse(`putaway count ${countId} already decided`, 'This difference was already dealt with.');
  return row;
}

async function decided(tx: Tx, actor: Actor, row: { id: string; storeId: string; itemId: string }, decision: stockPutawayRepo.PutawayDecision, note: string | null, ids: readonly string[] = [row.id]) {
  await stockPutawayRepo.decide(tx, actor.orgId, ids, decision, note, actor.personId);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'stock.put_away_decided',
    storeId: row.storeId,
    entityId: row.id,
    before: null,
    after: { itemId: row.itemId, decision, ...(note ? { note } : {}) },
    source: 'web',
  });
}

/** The short amount that can still be acted on: the difference, never more than what is still waiting. */
async function stillShort(tx: Tx, actor: Actor, row: stockPutawayRepo.PutawayRow): Promise<{ waiting: WaitingItem; amount: Quantity }> {
  if (row.result !== 'short_moved') throw refuse(`putaway count ${row.id} is ${row.result}`, 'This choice is only for goods that were counted short.');
  const waiting = (await waitingAt(tx, actor.orgId, row.storeId)).get(row.itemId);
  if (!waiting) throw refuse(`putaway count ${row.id}: nothing waiting`, 'Nothing of this is waiting any more. Choose Ignore.');
  const missing = subtractQuantity(quantity(row.waiting), quantity(row.counted));
  return { waiting, amount: compareQuantity(missing, waiting.onHand) > 0 ? waiting.onHand : missing };
}

export async function resolveSupplierOwes(tx: Tx, actor: Actor, input: { countId: string; reason: string }): Promise<void> {
  const row = await openCount(tx, actor, input.countId);
  const { waiting, amount } = await stillShort(tx, actor, row);
  const delivery = row.deliveryId ? await deliveriesRepo.getDeliveryDocument(tx, actor.orgId, row.deliveryId) : undefined;
  const line = delivery?.lines.find((l) => l.itemId === row.itemId);
  if (!delivery || !delivery.supplierId || delivery.kind !== 'supplier' || !line) {
    throw refuse(`resolveSupplierOwes: delivery ${row.deliveryId} has no supplier line`, 'These goods have no supplier delivery to return to. Choose Missing or Wrong entry.');
  }
  const item = await itemsRepo.getItemById(tx, actor.orgId, row.itemId);
  const result = await recordReturn(tx, {
    storeId: row.storeId,
    supplierId: delivery.supplierId,
    deliveryId: delivery.id,
    returnedOn: toBusinessDate(),
    reason: input.reason,
    lines: [{ itemId: row.itemId, itemKind: item!.kind, locationId: waiting.receivingId, quantity: amount, deliveryLineId: line.id }],
    actor,
  });
  if (!result.ok) throw refuse(`resolveSupplierOwes: ${result.reason}`, result.reason);
  await decided(tx, actor, row, 'supplier_owes', input.reason.trim());
}

export async function resolveMissing(tx: Tx, actor: Actor, input: { countId: string }): Promise<void> {
  const row = await openCount(tx, actor, input.countId);
  const { waiting, amount } = await stillShort(tx, actor, row);
  const closed = await closedStockPeriodSentenceToday(tx, actor.orgId, new Date(), 'counted');
  if (closed) throw refuse(`resolveMissing: ${closed}`, closed);
  const item = await itemsRepo.getItemById(tx, actor.orgId, row.itemId);
  const inventoryAccount = item ? INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind] : undefined;
  if (!inventoryAccount) throw refuse(`resolveMissing: item ${row.itemId} has no inventory account`, 'This item has no inventory account. Ask an admin.');
  const onHand = quantity(await stockLedgerRepo.onHandForUpdate(tx, row.itemId, waiting.receivingId));
  const result = await commitCountSession(tx, {
    orgId: actor.orgId,
    storeId: row.storeId,
    sessionId: row.id,
    countedOn: toBusinessDate(),
    lines: [{ itemId: row.itemId, locationId: waiting.receivingId, countedQuantity: subtractQuantity(onHand, amount), inventoryAccount, itemName: item!.name }],
    committedBy: actor.personId,
  });
  if (!result.ok) throw refuse(`resolveMissing: ${result.reason}`, result.reason);
  await decided(tx, actor, row, 'missing', null);
}

/** Undoes the moves into rooms and voids the delivery, in one transaction. Refused once any of it was used or sold. */
export async function resolveWrongEntry(tx: Tx, actor: Actor, input: { countId: string; reason: string }): Promise<void> {
  const row = await openCount(tx, actor, input.countId);
  const reason = input.reason.trim();
  if (!reason) throw refuse('resolveWrongEntry: a reason is required', 'Say why the entry was wrong.');
  const delivery = row.deliveryId ? await deliveriesRepo.getDeliveryDocument(tx, actor.orgId, row.deliveryId) : undefined;
  if (!delivery || delivery.status !== 'received') throw refuse(`resolveWrongEntry: no standing delivery`, 'There is no delivery to void. Choose Ignore.');

  const inReceiving = new Map((await stockPutawayRepo.waitingBalances(tx, actor.orgId, row.storeId)).map((b) => [b.item_id, quantity(b.quantity)]));
  const moves = await stockPutawayRepo.movesSince(tx, actor.orgId, row.storeId, delivery.lines.map((l) => l.itemId), delivery.receivedAt!);
  const undone = new Set<string>();
  for (const line of delivery.lines) {
    const needed = toBaseUnits(quantity(line.receivedQuantity ?? '0'), line.conversionFactor);
    let have = inReceiving.get(line.itemId) ?? ZERO_QUANTITY;
    for (const m of moves.filter((x) => x.itemId === line.itemId)) {
      if (compareQuantity(have, needed) >= 0) break;
      if (undone.has(m.transferId)) continue;
      const moved = quantity(m.quantity);
      if (compareQuantity(quantity(await stockLedgerRepo.onHandForUpdate(tx, line.itemId, m.roomId)), moved) < 0) {
        throw refuse(`resolveWrongEntry: item ${line.itemId} left room ${m.roomId}`, 'Some of these goods are no longer in the room they were counted into, so this can’t be undone.');
      }
      const voided = await voidTransfer(tx, actor, m.transferId, `Wrong entry: ${reason}`);
      if (!voided.ok) throw refuse(`resolveWrongEntry: ${voided.reason}`, voided.reason);
      undone.add(m.transferId);
      have = fromThousandths(toThousandths(have) + toThousandths(moved));
    }
  }
  await voidDelivery(tx, actor, { deliveryId: delivery.id, reason });
  const sameDelivery = (await stockPutawayRepo.openDifferences(tx, actor.orgId, row.storeId)).filter((c) => c.deliveryId === delivery.id).map((c) => c.id);
  await decided(tx, actor, row, 'wrong_entry', reason, sameDelivery);
}

/** "Extra" or "Not on any delivery": the goods were typed as a new purchase. Called in the same transaction as that save. */
export async function markExtraEntered(tx: Tx, actor: Actor, input: { countId: string }): Promise<void> {
  const row = await openCount(tx, actor, input.countId);
  if (row.result === 'short_moved') throw refuse('markExtraEntered: a short count', 'This count was short, not extra.');
  await decided(tx, actor, row, 'extra_entered', null);
}

export async function ignoreDifference(tx: Tx, actor: Actor, input: { countId: string; reason: string }): Promise<void> {
  const row = await openCount(tx, actor, input.countId);
  const reason = input.reason.trim();
  if (!reason) throw refuse('ignoreDifference: a reason is required', 'Say why this can be ignored.');
  if (row.result === 'short_moved' && (await waitingAt(tx, actor.orgId, row.storeId)).has(row.itemId)) {
    throw refuse('ignoreDifference: still waiting', 'These goods are still waiting. Choose Supplier owes, Missing or Wrong entry.');
  }
  await decided(tx, actor, row, 'ignored', reason);
}
