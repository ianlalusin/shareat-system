/**
 * T-696 R4b - "Add to the menu": ONE ticked stock item becomes ONE a la carte menu item with ONE default variant and ONE direct
 * depletion rule (quantity 1). Plus (T-702) its kitchen route at the store, written in the same transaction. Nothing else: no price, no offer (the variant is NOT switched on), no recipe, no package.
 *
 * Gate: `set_menu_price` AT the store (super, admin, manager; `authorize()` also enforces the held store). It is NOT `add_menu_item`
 * (super admin only), which still guards every other way of creating a menu item (`createMenuItem`, unchanged).
 */
import { authorize, type Actor } from '@shareat/auth';
import { itemsRepo, menuRepo, type Tx } from '@shareat/db';
import { decimal } from '@shareat/core/money';
import { gone, refuse } from '../shared/refusal';
import { notActiveItemSentence } from '../items/not-active';
import { setKitchenRoute } from '../kitchen';
import { audit, inTx } from './shared';
import { MENU_ORDER_STEP } from './order';

/** The category a stock item lands in until someone files it (there is no per-store default category). */
export const UNCATEGORISED = 'Uncategorised';

export async function addStockItemToMenu(
  tx: Tx | undefined,
  actor: Actor,
  input: { storeId: string; itemId: string; /** T-702: the kitchen station the item's orders go to at this store. Required. */ stationId: string },
): Promise<{ menuItemId: string; variantId: string }> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'set_menu_price', { storeId: input.storeId });
    if (!input.stationId) throw refuse('addStockItemToMenu: no kitchen station given.', 'Pick a kitchen for it first, so its orders reach the kitchen screen.');
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`addStockItemToMenu: item ${input.itemId} does not exist.`, 'item');
    if (item.status !== 'active') {
      throw refuse(`addStockItemToMenu: ${item.name} is ${item.status}.`, notActiveItemSentence(item.status, 'put on the menu'));
    }
    if (item.kind === 'service') {
      throw refuse(`addStockItemToMenu: ${item.name} is a service.`, 'A service (rent, power, water...) is only bought. It cannot be put on the menu.');
    }
    const here = await itemsRepo.sellabilityAt(trx, actor.orgId, item.id, input.storeId);
    if (!here?.sellableRetail) {
      throw refuse(`addStockItemToMenu: ${item.name} is not sold a la carte at ${input.storeId}.`, `"${item.name}" is not ticked as sold a la carte at this store. Tick it first.`);
    }
    const using = await menuRepo.variantsUsingStockItem(trx, actor.orgId, item.id);
    if (using.some((u) => u.how === 'direct')) {
      throw refuse(`addStockItemToMenu: ${item.name} already has a direct variant.`, `"${item.name}" is already on the menu.`);
    }
    if (await menuRepo.findItemByTypeAndName(trx, actor.orgId, 'a_la_carte', item.name)) {
      throw refuse(
        `addStockItemToMenu: an a_la_carte item named "${item.name}" exists.`,
        `There is already a menu item called "${item.name}". Open it on the Menu and point it at this stock item, or rename one of them.`,
      );
    }

    let category = await menuRepo.findCategoryByName(trx, actor.orgId, UNCATEGORISED);
    if (category && category.status !== 'active') {
      throw refuse(`addStockItemToMenu: category ${UNCATEGORISED} is ${category.status}.`, `The "${UNCATEGORISED}" menu category is retired. Ask a super admin to restore it, then try again.`);
    }
    if (!category) {
      category = await menuRepo.insertCategory(trx, {
        orgId: actor.orgId,
        name: UNCATEGORISED,
        sortOrder: await menuRepo.nextSortOrder(trx, { kind: 'categories', orgId: actor.orgId }, MENU_ORDER_STEP),
        createdBy: actor.personId,
      });
      await audit(trx, actor, 'menu_category_create', null, category.id, null, category);
    }

    const menuItem = await menuRepo.insertItem(trx, {
      orgId: actor.orgId,
      categoryId: category.id,
      name: item.name,
      itemType: 'a_la_carte',
      soldALaCarte: true,
      soldInPackageSession: true, // T-730: derived from the type (a la carte)
      dinerOrderable: true,
      refillIsSide: false,
      sortOrder: await menuRepo.nextSortOrder(trx, { kind: 'items', orgId: actor.orgId, categoryId: category.id }, MENU_ORDER_STEP),
      createdBy: actor.personId,
    });
    // T-702 R3: the route is written in this same transaction, through the kitchen's own writer and its own gate (`manage_store_settings` at the store), so a refusal leaves neither.
    await setKitchenRoute(trx, actor, { storeId: input.storeId, menuItemId: menuItem.id, stationId: input.stationId });
    const variant = await menuRepo.insertVariant(trx, { orgId: actor.orgId, menuItemId: menuItem.id, label: null, isDefault: true, createdBy: actor.personId });
    const rule = await menuRepo.insertRule(trx, {
      orgId: actor.orgId,
      variantId: variant.id,
      mode: 'direct',
      itemId: item.id,
      recipeId: null,
      quantityPerSale: decimal('1', '14,6'),
      createdBy: actor.personId,
    });
    // `menu_item_create` is org-scoped in the catalogue, so the store goes in the body, not the row's store column.
    await audit(trx, actor, 'menu_item_create', null, menuItem.id, null, {
      ...menuItem,
      defaultVariantId: variant.id,
      addedFromStockItemId: item.id,
      ruleId: rule.id,
      storeId: input.storeId,
    });
    return { menuItemId: menuItem.id, variantId: variant.id };
  });
}
