/**
 * T-785 S3 and S4 (WO-24, WO-25) — what the stockroom phone is given: names, units and what the person may do. No recorded number, amount, cost or price.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { itemsRepo, posV2Repo, stockLedgerRepo, stockLocationsRepo, storesRepo, type Tx } from '@shareat/db';
import { waitingForCount } from './put-away';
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

export interface StockroomView {
  readonly personId: string;
  readonly personName: string;
  readonly storeName: string;
  readonly rooms: readonly StockroomRoom[];
  readonly out: StockroomOut;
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
  return {
    personId: actor.personId,
    personName: names.get(actor.personId) ?? '',
    storeName: store?.name ?? '',
    rooms: rooms
      .filter((r) => r.purpose !== 'receiving')
      .map((r) => ({ id: r.id, name: r.name, use: r.role === 'operating', holds: held.filter((h) => h.locationId === r.id).map((h) => h.itemId) })),
    out,
    wasteReasons: WASTAGE_REASONS.map((value) => ({ value, label: WASTAGE_REASON_LABEL[value] })),
    waiting: waiting.map((w) => ({ itemId: w.itemId, name: w.name, unit: w.unit, ...(w.recorded ? { recorded: true as const } : {}) })),
    items: items.map((i) => ({ itemId: i.id, name: i.name, unit: i.baseUnit })),
  };
}
