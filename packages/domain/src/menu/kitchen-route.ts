/** T-702 - the switch-on gate: an item with no route to an active station at the store is not switched on (definition: `routed-items.ts`). */
import { kitchenRepo, menuRepo, storesRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { routedItemIds } from './routed-items';

/** Refuses, before any write, when the item has no route to an active station at the store. */
export async function assertItemHasKitchen(tx: Tx, orgId: string, input: { storeId: string; menuItemId: string; itemName: string }): Promise<void> {
  const [stations, routes] = await Promise.all([kitchenRepo.listStations(tx, orgId, input.storeId), kitchenRepo.listRoutes(tx, orgId, input.storeId)]);
  if (routedItemIds(stations.map((s) => s.id), routes).has(input.menuItemId)) return;
  const storeName = (await storesRepo.getById(tx, orgId, input.storeId))?.name ?? 'this store';
  throw refuse(
    `no kitchen: ${input.itemName} has no route to an active station at ${input.storeId}.`,
    `Pick a kitchen for ${input.itemName} at ${storeName} first, so its orders reach the kitchen screen.`,
  );
}

/**
 * For a caller that writes a store-channel offer itself (the older "Set a price" form): refuses when that write would switch the variant ON
 * (no live store-channel row yet) and its item has no kitchen. A re-price of a variant that is already on is left alone (T-702 R4).
 */
export async function assertVariantHasKitchenToSwitchOn(tx: Tx, orgId: string, input: { storeId: string; variantId: string }): Promise<void> {
  const variant = await menuRepo.getVariant(tx, orgId, input.variantId);
  if (!variant) return; // setMenuOffer states the missing-variant refusal itself
  const now = await menuRepo.dbNow(tx);
  const alreadyOn = (await menuRepo.offersInForce(tx, input.storeId, now)).some((r) => r.variantId === input.variantId && r.channel === 'store' && !r.withdrawn);
  if (alreadyOn) return;
  const item = await menuRepo.getItem(tx, orgId, variant.menuItemId);
  await assertItemHasKitchen(tx, orgId, { storeId: input.storeId, menuItemId: variant.menuItemId, itemName: item?.name ?? 'this item' });
}
