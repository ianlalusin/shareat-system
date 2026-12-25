/**
 * T-785 S3 (WO-24) — what the stockroom phone is given: names and units. No recorded number, no cost, no price.
 */
import { authorize, type Actor } from '@shareat/auth';
import { itemsRepo, posV2Repo, stockLocationsRepo, storesRepo, type Tx } from '@shareat/db';
import { waitingForCount } from './put-away';

export interface StockroomItem {
  readonly itemId: string;
  readonly name: string;
  readonly unit: string;
  /** This person recorded the delivery, so another person counts it. */
  readonly recorded?: true;
}

export interface StockroomView {
  readonly personId: string;
  readonly personName: string;
  readonly storeName: string;
  readonly rooms: readonly { readonly id: string; readonly name: string }[];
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
  return {
    personId: actor.personId,
    personName: names.get(actor.personId) ?? '',
    storeName: store?.name ?? '',
    rooms: rooms.filter((r) => r.purpose !== 'receiving').map((r) => ({ id: r.id, name: r.name })),
    waiting: waiting.map((w) => ({ itemId: w.itemId, name: w.name, unit: w.unit, ...(w.recorded ? { recorded: true as const } : {}) })),
    items: items.map((i) => ({ itemId: i.id, name: i.name, unit: i.baseUnit })),
  };
}
