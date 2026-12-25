/**
 * T-785 S2 — goods waiting in Receiving: how many, which deliveries they came from, and who may see the number.
 *
 * The amount waiting is what is on hand in Receiving. It is attributed to deliveries newest first, so what has left is taken to be the
 * oldest.
 */
import { can, type Actor } from '@shareat/auth';
import { stockPutawayRepo, type Tx } from '@shareat/db';
import { compareQuantity, fromThousandths, quantity, toThousandths, ZERO_QUANTITY, type Quantity } from './quantity';

export interface WaitingDelivery {
  readonly deliveryId: string;
  readonly kind: string;
  readonly supplierId: string | null;
  readonly receivedAt: Date;
  readonly recorderIds: readonly string[];
  readonly unit: string | null;
  readonly factor: string | null;
}

export interface WaitingItem {
  readonly storeId: string;
  readonly itemId: string;
  readonly receivingId: string;
  readonly onHand: Quantity;
  /** Newest first. */
  readonly deliveries: readonly WaitingDelivery[];
  /** True when some of what is there came from no delivery (moved in, or counted up). */
  readonly unattributed: boolean;
}

/** Keyed by item id. */
export async function waitingAt(tx: Tx, orgId: string, storeId: string): Promise<Map<string, WaitingItem>> {
  const balances = await stockPutawayRepo.waitingBalances(tx, orgId, storeId);
  const receipts = await stockPutawayRepo.receiptsIntoReceiving(tx, orgId, storeId, balances.map((b) => b.item_id));
  const units = await stockPutawayRepo.deliveryUnits(tx, [...new Set(receipts.map((r) => r.delivery_id))]);
  const unitOf = new Map(units.map((u) => [`${u.delivery_id}:${u.item_id}`, u]));
  const out = new Map<string, WaitingItem>();
  for (const b of balances) {
    let left = toThousandths(quantity(b.quantity));
    const from: WaitingDelivery[] = [];
    for (const r of receipts) {
      if (left <= 0n || r.item_id !== b.item_id) continue;
      left -= toThousandths(quantity(r.quantity));
      const u = unitOf.get(`${r.delivery_id}:${r.item_id}`);
      from.push({
        deliveryId: r.delivery_id,
        kind: r.kind,
        supplierId: r.supplier_id,
        receivedAt: new Date(r.received_at),
        recorderIds: [...new Set([r.created_by, ...(r.received_by ? [r.received_by] : [])])],
        unit: u?.purchase_unit ?? null,
        factor: u?.conversion_factor ?? null,
      });
    }
    out.set(b.item_id, {
      storeId,
      itemId: b.item_id,
      receivingId: b.location_id,
      onHand: quantity(b.quantity),
      deliveries: from,
      unattributed: left > 0n,
    });
  }
  return out;
}

/** The unit an item is counted in: the deliveries' purchase unit when every one waiting uses it, else the item's own. */
export function countingUnit(waiting: WaitingItem | undefined, baseUnit: string): { unit: string; factor: string } {
  const all = waiting?.deliveries ?? [];
  const first = all[0];
  if (first?.unit && first.factor && !waiting!.unattributed && all.every((d) => d.unit === first.unit && d.factor === first.factor)) {
    return { unit: first.unit, factor: first.factor };
  }
  return { unit: baseUnit, factor: '1' };
}

export function recordedBy(waiting: WaitingItem, personId: string): boolean {
  return waiting.deliveries.some((d) => d.recorderIds.includes(personId));
}

export interface WaitingView {
  readonly manager: boolean;
  readonly waiting: ReadonlyMap<string, WaitingItem>;
  /** Items whose waiting number this person may not see. */
  readonly hiddenItems: ReadonlySet<string>;
  /** Deliveries with goods still waiting that this person did not record: their quantities and money are not shown. */
  readonly hiddenDeliveries: ReadonlySet<string>;
}

/** Only a manager of the store and the person who recorded the goods see how many are waiting. */
export async function waitingView(tx: Tx, actor: Actor, storeId: string): Promise<WaitingView> {
  const manager = await can(tx, actor, 'commit_count', { storeId });
  const waiting = await waitingAt(tx, actor.orgId, storeId);
  const hiddenItems = new Set<string>();
  const hiddenDeliveries = new Set<string>();
  if (!manager) {
    for (const w of waiting.values()) {
      const others = w.deliveries.filter((d) => !d.recorderIds.includes(actor.personId));
      if (others.length > 0 || w.unattributed) hiddenItems.add(w.itemId);
      for (const d of others) hiddenDeliveries.add(d.deliveryId);
    }
  }
  return { manager, waiting, hiddenItems, hiddenDeliveries };
}

/** What a list says beside a store total: how much of it waits, or only that some does. */
export function waitingNote(view: WaitingView, itemId: string): string | null {
  const w = view.waiting.get(itemId);
  if (!w) return null;
  return view.hiddenItems.has(itemId) ? '+ Waiting' : `(${w.onHand} waiting)`;
}

/** `a` minus `b`, never below zero. */
export function atLeastZero(a: Quantity, b: Quantity): Quantity {
  return compareQuantity(a, b) > 0 ? fromThousandths(toThousandths(a) - toThousandths(b)) : ZERO_QUANTITY;
}

export interface LateStore {
  readonly storeId: string;
  readonly storeName: string;
  /** Items waiting longer than the store's limit. */
  readonly items: number;
  readonly since: Date;
  readonly hours: number;
}

/** Stores where goods have waited in Receiving longer than their setting allows. */
export async function waitingTooLong(tx: Tx, orgId: string, only?: { readonly storeIds: readonly string[] }, now: Date = new Date()): Promise<LateStore[]> {
  const stores = await stockPutawayRepo.alertHoursByStore(tx, orgId);
  const holding = new Set((await stockPutawayRepo.waitingBalances(tx, orgId, null)).map((b) => b.store_id));
  const out: LateStore[] = [];
  for (const store of stores.filter((s) => holding.has(s.id) && (!only || only.storeIds.includes(s.id)))) {
    const limit = now.getTime() - store.hours * 3_600_000;
    const late = [...(await waitingAt(tx, orgId, store.id)).values()]
      .map((w) => w.deliveries[w.deliveries.length - 1]?.receivedAt)
      .filter((d): d is Date => !!d && d.getTime() <= limit);
    if (late.length === 0) continue;
    out.push({ storeId: store.id, storeName: store.name, items: late.length, since: new Date(Math.min(...late.map((d) => d.getTime()))), hours: store.hours });
  }
  return out;
}
