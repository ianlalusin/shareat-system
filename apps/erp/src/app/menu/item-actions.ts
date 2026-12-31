'use server';

/**
 * T-672 S4 - the server actions of the one-page menu's Flavours and À la carte & add-ons tabs, and the ONLINE price (also used by the Packages tab). Thin adapters, as
 * `package-actions.ts`: the gate lives INSIDE the domain functions (`set_menu_price` at the store, `manage_menu`, `record_sale` at the store), so a row control and the
 * older page refuse exactly the same people. Each returns a result the row shows in words; `revalidatePath` redraws the page.
 */
import { revalidatePath } from 'next/cache';
import { addFlavour, addStockItemToMenu, clearSoldOutForRow, editFlavour, keepMenuPrice, markSoldOut, moveMenuItemsToCategory, reorderMenuOptionValues, saveQuickStorePrice, setOnlinePriceRuleBatch, switchOptionValue, startFlavourList } from '@shareat/domain';
import { menuRepo, refuse } from '@shareat/db';
import { can } from '@shareat/auth';
import { assertFieldRules } from '@shareat/domain';
import { MENU_OPTION_PRICE_RULES, MENU_OPTION_VALUE_RULES } from '@shareat/domain/field-rules';
import { requireActor } from '../../lib/session';
import { isUuid, menuErrorMessage, withOrgPrincipal } from './lib';
import { field } from './package-save';
import { ruleFromForm } from './items-helpers';
import type { RowResult } from './package-actions';

const PATH = '/menu';
const fail = (err: unknown): RowResult => ({ ok: false, error: menuErrorMessage(err) });
const done = (message: string): RowResult => {
  revalidatePath(PATH);
  return { ok: true, message };
};
const needId = (v: string): string => {
  if (!isUuid(v)) throw refuse('menuOnePage: an id is not an id.', 'Reload the page and try again.');
  return v;
};

// ---------------------------------------------------------------------------------------------------------------------
// Online price (a la carte rows and the batch bar)
// ---------------------------------------------------------------------------------------------------------------------
/**
 * Set the online price rule of one or many variants at one store: `variantId` repeats once per variant, `kind` is same | pesos | percent | own | not_online, `value` the
 * signed figure (the typed price for own). One transaction through `setOnlinePriceRuleBatch` (all or nothing; the refusal names the first item that failed).
 */
export async function onlinePriceAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  let count = 0;
  let wording = '';
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantIds = fd.getAll('variantId').filter((v): v is string => typeof v === 'string' && v !== '').map(needId);
    const rule = ruleFromForm(field(fd, 'kind'), field(fd, 'value'));
    if (!rule) throw refuse('menuOnePage: unknown online rule.', 'Choose how the online price follows the store price.');
    const onlyIfOnline = field(fd, 'onlyIfOnline') === '1';
    const r = await withOrgPrincipal(actor.orgId, (tx) => setOnlinePriceRuleBatch(actor, { storeId, variantIds, rule, onlyIfOnline }, tx));
    count = variantIds.length;
    wording = r.changed === 0 ? 'It was already set that way.' : 'The website and the app show it within a minute.';
  } catch (err) {
    return fail(err);
  }
  return done(count > 1 ? `Online price set for ${count} items. ${wording}` : `Online price saved. ${wording}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The two price boxes of an item row (T-794)
// ---------------------------------------------------------------------------------------------------------------------
/** A typed counter price of an item on sale: the saved cost rule is kept and the sizes that copy it follow. */
export async function quickStorePriceAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  let sizes = 0;
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    const amount = field(fd, 'amount');
    sizes = (await withOrgPrincipal(actor.orgId, (tx) => saveQuickStorePrice(actor, { storeId, variantId, amount }, tx))).updatedVariationIds.length;
  } catch (err) {
    return fail(err);
  }
  return done(sizes === 0 ? 'Price saved.' : `Price saved. ${sizes} ${sizes === 1 ? 'size' : 'sizes'} updated too.`);
}

/** A price typed for a channel the item is not on sale in: kept, and nothing goes on sale. */
export async function keepPriceAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    const channel = field(fd, 'channel') === 'online' ? 'online' : 'store';
    const amount = field(fd, 'amount');
    await withOrgPrincipal(actor.orgId, (tx) => keepMenuPrice(actor, { storeId, variantId, channel, amount }, tx));
  } catch (err) {
    return fail(err);
  }
  return done('Price saved. It is not on sale yet.');
}

// ---------------------------------------------------------------------------------------------------------------------
// À la carte & add-ons
// ---------------------------------------------------------------------------------------------------------------------
/** "Sold out today" switch: the same `markSoldOut` / `clearSoldOut` the POS route calls (`record_sale` at the store); the mark is today's only. */
export async function soldOutTodayAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const soldOut = field(fd, 'soldOut') === '1';
  let wrote = true;
  try {
    const storeId = needId(field(fd, 'storeId'));
    const menuItemId = needId(field(fd, 'itemId'));
    const rawVariant = field(fd, 'variantId');
    const variantId = rawVariant === '' ? null : needId(rawVariant);
    const r = await withOrgPrincipal(actor.orgId, (tx) => (soldOut ? markSoldOut(tx, actor, { storeId, menuItemId, variantId }) : clearSoldOutForRow(tx, actor, { storeId, menuItemId, variantId })));
    wrote = r.wrote;
  } catch (err) {
    return fail(err);
  }
  if (!soldOut && !wrote) return done('Nothing to clear: it was not marked sold out.');
  return done(soldOut ? 'Marked sold out for today. Every tablet greys it within seconds.' : 'Available again. Every tablet shows it within seconds.');
}

/**
 * T-730 S2: move one or many à la carte items to a category (`itemId` repeats, `categoryId` is the target; built-in categories are never offered and the domain refuses them).
 * One transaction through `moveMenuItemsToCategory` (`manage_menu`); all or nothing.
 */
export async function moveCategoryAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  let moved = 0;
  try {
    const categoryId = needId(field(fd, 'categoryId'));
    const itemIds = fd.getAll('itemId').filter((v): v is string => typeof v === 'string' && v !== '').map(needId);
    moved = (await withOrgPrincipal(actor.orgId, (tx) => moveMenuItemsToCategory(actor, { categoryId, itemIds }, tx))).moved;
  } catch (err) {
    return fail(err);
  }
  return done(moved === 0 ? 'Already in that category.' : moved === 1 ? 'Moved to the new category.' : `Moved ${moved} items to the new category.`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Not on the menu yet (T-696 R4b)
// ---------------------------------------------------------------------------------------------------------------------
/**
 * "Add to the menu": one ticked stock item becomes one à la carte item with one variant and one direct stock rule, NOT switched on and with no price. The gate is INSIDE the
 * domain (`set_menu_price` at the store, which also enforces the held store); the button is only a courtesy for people who hold it.
 */
export async function addToMenuAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const itemId = needId(field(fd, 'itemId'));
    const stationId = needId(field(fd, 'stationId')); // T-702: the kitchen is required
    await withOrgPrincipal(actor.orgId, (tx) => addStockItemToMenu(tx, actor, { storeId, itemId, stationId }));
  } catch (err) {
    return fail(err);
  }
  return done('Added to the menu. Now set its price, then switch it on.');
}

// ---------------------------------------------------------------------------------------------------------------------
// Flavours
// ---------------------------------------------------------------------------------------------------------------------
export async function startFlavourListTabAction(): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    await withOrgPrincipal(actor.orgId, (tx) => startFlavourList(actor, tx));
  } catch (err) {
    return fail(err);
  }
  return done('Your flavour list is ready. Add the flavours below.');
}

export async function addFlavourTabAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // The field check runs only for a caller addFlavour's own authorize() lets in (T-440 S9 iii).
      if (await can(tx, actor, 'manage_menu', {})) assertFieldRules(MENU_OPTION_VALUE_RULES, fd);
      return addFlavour(actor, { name: field(fd, 'name') }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done('Flavour added. Switch it on at this store to offer it here.');
}

export async function renameFlavourTabAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const id = needId(field(fd, 'id'));
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'manage_menu', {})) assertFieldRules(MENU_OPTION_VALUE_RULES, fd);
      return editFlavour(actor, { id, name: field(fd, 'name') }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done('Flavour renamed.');
}

/** One flavour on or off at this store, with its price change: the same `switchOptionValue` the store page's flavour form calls. */
export async function flavourSwitchAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const on = field(fd, 'mode') === 'on';
  try {
    const storeId = needId(field(fd, 'storeId'));
    const optionValueId = needId(field(fd, 'optionValueId'));
    const priceDelta = field(fd, 'priceDelta');
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (on && (await can(tx, actor, 'set_menu_price', { storeId }))) assertFieldRules(MENU_OPTION_PRICE_RULES, { priceDelta });
      return switchOptionValue(actor, { storeId, optionValueId, on, ...(priceDelta !== '' ? { priceDelta } : {}) }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(on ? 'Flavour saved. The tablets show it within a minute.' : 'Flavour switched off at this store.');
}

/** Move a flavour one place up or down (the arranged order every package and refill shows), through `reorderMenuOptionValues`. */
export async function moveFlavourAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const dir = field(fd, 'direction') === 'up' ? -1 : 1;
  try {
    const optionGroupId = needId(field(fd, 'optionGroupId'));
    const id = needId(field(fd, 'id'));
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const values = (await menuRepo.valuesOfGroup(tx, actor.orgId, optionGroupId)).filter((v) => v.status === 'active').sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      const at = values.findIndex((v) => v.id === id);
      const to = at + dir;
      if (at < 0 || to < 0 || to >= values.length) throw refuse('menuOnePage: already at the end.', dir < 0 ? 'It is already first.' : 'It is already last.');
      const ids = values.map((v) => v.id);
      [ids[at], ids[to]] = [ids[to]!, ids[at]!];
      return reorderMenuOptionValues(actor, { optionGroupId, ids }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(dir < 0 ? 'Moved up.' : 'Moved down.');
}

/** Save a drag-reordered flavour list order in one call through `reorderMenuOptionValues`. */
export async function reorderFlavoursListAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const optionGroupId = needId(field(fd, 'optionGroupId'));
    const raw = field(fd, 'ids');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw refuse('menuOnePage: invalid flavour order payload.', 'Reload the page and try again.');
    }
    if (!Array.isArray(parsed) || !parsed.every((v): v is string => typeof v === 'string')) {
      throw refuse('menuOnePage: invalid flavour order payload.', 'Reload the page and try again.');
    }
    const ids = parsed.map(needId);
    await withOrgPrincipal(actor.orgId, (tx) => reorderMenuOptionValues(actor, { optionGroupId, ids }, tx));
  } catch (err) {
    return fail(err);
  }
  return done('Flavour order saved.');
}
