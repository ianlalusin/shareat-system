/**
 * T-785 S3 and S4 (WO-24, WO-25) — what the stockroom phone is given: names, units and what the person may do. No recorded number, amount, cost or price.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { itemsSalesTake } from '../pos/depletion-source';
import { businessDateOf } from '../pos/shared';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { itemsRepo, posV2Repo, stockLedgerRepo, stockLocationsRepo, storesRepo, type Tx } from '@shareat/db';
import { waitingForCount } from './put-away';
import { returnableLines } from './returnable';
import { waitingView } from './waiting';
import { compareQuantity, quantity, ZERO_QUANTITY } from './quantity';
import { OUT_RIGHT, type OutReason } from './stockroom-out';
import { WASTAGE_REASONS, WASTAGE_REASON_LABEL } from './wastage-reasons';

export interface StockroomItem {
  readonly itemId: string;
  readonly name: string;
  readonly unit: string;
  /** This person recorded the delivery, so another person counts it. */
  readonly recorded?: true;
}

export interface StockroomRoom {
  readonly id: string;
  readonly name: string;
  /** Stock is used from this room, so Used and Waste work there. */
  readonly use: boolean;
  /** The items that have stock here, by id. */
  readonly holds: readonly string[];
}

/** A reason is true only for a person who holds its right at this store. */
export type StockroomOut = Readonly<Record<OutReason, boolean>>;

/** A delivery goods can still go back from. */
export interface StockroomDelivery {
  readonly deliveryId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly label: string;
  readonly itemIds: readonly string[];
}

export interface StockroomView {
  readonly personId: string;
  readonly personName: string;
  readonly storeName: string;
  readonly rooms: readonly StockroomRoom[];
  readonly out: StockroomOut;
  /** Newest first. Empty without the Return right. */
  readonly deliveries: readonly StockroomDelivery[];
  /** Items a sale here already lowers, so Used warns on them. Empty without the Used right. */
  readonly saleItems: readonly string[];
  readonly wasteReasons: readonly { readonly value: string; readonly label: string }[];
  /** Oldest first. */
  readonly waiting: readonly StockroomItem[];
  /** Everything that can be searched for and counted, each in its own unit. */
  readonly items: readonly StockroomItem[];
}

export async function stockroomView(tx: Tx, actor: Actor, input: { storeId: string }): Promise<StockroomView> {
  await authorize(tx, actor, 'put_away_stock', { storeId: input.storeId });
  const store = await storesRepo.getById(tx, actor.orgId, input.storeId);
  const names = await posV2Repo.listPersonNames(tx, actor.orgId, [actor.personId]);
  const rooms = await stockLocationsRepo.listActiveLocations(tx, input.storeId);
  const waiting = await waitingForCount(tx, actor, input);
  const items = await itemsRepo.listUsableItems(tx, actor.orgId, input.storeId);
  const out = { move: false, used: false, waste: false, return: false } as Record<OutReason, boolean>;
  for (const reason of Object.keys(OUT_RIGHT) as OutReason[]) out[reason] = await can(tx, actor, OUT_RIGHT[reason], { storeId: input.storeId });
  const held = (await stockLedgerRepo.onHandByStore(tx, input.storeId)).filter((r) => compareQuantity(quantity(r.quantity), ZERO_QUANTITY) > 0);
  const deliveries = out.return ? await deliveriesToReturn(tx, actor, input.storeId) : [];
  const saleItems = out.used ? [...(await itemsSalesTake(tx, actor.orgId, input.storeId, await businessDateOf(tx, actor.orgId, input.storeId, undefined)))] : [];
  return {
    personId: actor.personId,
    personName: names.get(actor.personId) ?? '',
    storeName: store?.name ?? '',
    rooms: rooms
      .filter((r) => r.purpose !== 'receiving')
      .map((r) => ({ id: r.id, name: r.name, use: r.role === 'operating', holds: held.filter((h) => h.locationId === r.id).map((h) => h.itemId) })),
    out,
    deliveries,
    saleItems,
    wasteReasons: WASTAGE_REASONS.map((value) => ({ value, label: WASTAGE_REASON_LABEL[value] })),
    waiting: waiting.map((w) => ({ itemId: w.itemId, name: w.name, unit: w.unit, ...(w.recorded ? { recorded: true as const } : {}) })),
    items: items.map((i) => ({ itemId: i.id, name: i.name, unit: i.baseUnit })),
  };
}

/** A delivery still waiting for its count is not offered to someone who may not see its figures: `recordReturn` refuses it. */
async function deliveriesToReturn(tx: Tx, actor: Actor, storeId: string): Promise<StockroomDelivery[]> {
  const hidden = (await waitingView(tx, actor, storeId)).hiddenDeliveries;
  const out = new Map<string, StockroomDelivery & { itemIds: string[] }>();
  for (const l of await returnableLines(tx, storeId)) {
    if (hidden.has(l.delivery_id)) continue;
    const d = out.get(l.delivery_id) ?? { deliveryId: l.delivery_id, supplierId: l.supplier_id, supplierName: l.supplier_name, label: deliveryLabel(l), itemIds: [] };
    if (!d.itemIds.includes(l.item_id)) d.itemIds.push(l.item_id);
    out.set(l.delivery_id, d);
  }
  const all = [...out.values()];
  // shortcut: the newest 20 per supplier; older ones go back on the Supplier returns page.
  return all.filter((d, i) => all.slice(0, i).filter((e) => e.supplierId === d.supplierId).length < 20);
}

/** Two deliveries of one supplier on one day are told apart by the reference, else by when each was recorded. */
function deliveryLabel(l: { delivered_on: string; reference_no: string | null; recorded_at: string }): string {
  const which = l.reference_no ? `ref ${l.reference_no}` : formatBusinessDateTime(new Date(l.recorded_at), { timeStyle: 'short' });
  return `${formatBusinessDayLong(l.delivered_on)}, ${which}`;
}
