'use server';

/**
 * Server actions for /menu (T-401 S4): categories, inline, and adding an item. docs/tasks/401-erp-menu-catalog-master.md section 5.
 *
 * Thin adapters: read the form, call the domain (packages/domain/src/menu), redirect with a banner. The gate lives INSIDE the
 * domain function (`manage_menu`, `add_menu_item`), not here. A blank text box means "not sent".
 */
import { assertFieldRules, createMenuCategory, createMenuItem, editMenuCategory, moveMenuItemsToCategory, retireMenuCategory, setNoStockForPackagesAndRefills } from '@shareat/domain';
import { authorize, can } from '@shareat/auth';
import { MENU_CATEGORY_RULES, MENU_ITEM_ADD_RULES } from '@shareat/domain/field-rules';
import type { MenuItemType } from '@shareat/db/schema';
import { requireActor } from '../../lib/session';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { refuse } from '@shareat/db';
import { isUuid, menuErrorMessage, opt, requireId, str, withOrgPrincipal } from './lib';
import { MENU_CATEGORY } from './typed-forms';
import { loadDestructiveTarget, retypeRefusalError } from '@/lib/destructive';
import { retypeMatches } from '@/lib/retype';

const PATH = '/menu';
/** T-794: the categories live on the À la carte tab; every category action returns there, at the store it was on. */
const BACK_TAB = 'items';
/** Header forms (+ Item, the Uses-no-stock bar) show on every tab: they post the tab and store they were on, and come back to it. The À la carte tab is the fallback. */
const backOf = (fd: FormData): { tab: string; store?: string } => ({ tab: opt(fd, 'tab') ?? BACK_TAB, ...(opt(fd, 'store') ? { store: opt(fd, 'store')! } : {}) });

export async function createCategoryAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  try {
    // The whole-number parser can refuse too; prove the domain's manage_menu gate before parsing.
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'manage_menu', {}));
    const parentId = opt(fd, 'parentId');
    await withOrgPrincipal(actor.orgId, (tx) =>
      createMenuCategory(actor, { name: str(fd, 'name'), ...(parentId ? { parentId } : {}) }, tx),
    );
  } catch (err) {
    return await redirectWithFlash(PATH, backOf(fd), { error: menuErrorMessage(err) });
  }
  return await redirectWithFlash(PATH, backOf(fd), { ok: 'Category added.' });
}

export async function editCategoryAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  const categoryId = str(fd, 'id');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'manage_menu', {}));
    const id = requireId(fd, 'id', 'Choose a category.');
    const name = opt(fd, 'name');
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): `editMenuCategory` also serves retire (no name), so the name check stays here, and runs only for a caller its
      // first authorize() ('manage_menu') would let in; anyone else is refused by that gate before any field sentence.
      // An edit that sends no name leaves the name alone ("a blank box is not sent"); one that sends it must send a real one.
      if (fd.has('name') && (await can(tx, actor, 'manage_menu', {}))) assertFieldRules(MENU_CATEGORY_RULES, fd);
      return editMenuCategory(actor, { id, ...(name !== undefined ? { name } : {}) }, tx);
    });
  } catch (err) {
    return await redirectWithFlash(PATH, backOf(fd), { error: menuErrorMessage(err), typed: keepTyping(fd, MENU_CATEGORY, categoryId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(PATH, backOf(fd), { ok: 'Category saved.' });
}

/** Refused (in a sentence) while the category still holds an active item: the database trigger is the last word. */
export async function retireCategoryAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  try {
    const id = requireId(fd, 'id', 'Choose a category.');
    // T-412 Tier R: the person retypes the category's name; the server compares it with the name IT loads.
    const target = await loadDestructiveTarget(actor, 'menu_category', id, ['manage_menu']);
    if (!retypeMatches(str(fd, 'confirmName'), target.name ?? '')) throw retypeRefusalError(target.name ?? '');
    await withOrgPrincipal(actor.orgId, (tx) => retireMenuCategory(actor, { id }, tx));
  } catch (err) {
    return await redirectWithFlash(PATH, backOf(fd), { error: menuErrorMessage(err) });
  }
  return await redirectWithFlash(PATH, backOf(fd), { ok: 'Category retired.' });
}

/** Super admin only (`add_menu_item`). Lands on the new item's own page. */
export async function createItemAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  let created: { id: string };
  try {
    // A package or refill is filed under its built-in category by the domain; only an a la carte item picks one.
    const itemType = str(fd, 'itemType') as MenuItemType;
    const categoryId = itemType === 'a_la_carte' ? requireId(fd, 'categoryId', 'Choose a category for the item.') : undefined;
    const description = opt(fd, 'description');
    created = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): `createMenuItem` also runs on a request's approval, so the field check stays here, and runs only for a caller
      // its first authorize() ('add_menu_item') would let in; anyone else is refused by that gate before any field sentence.
      if (await can(tx, actor, 'add_menu_item', {})) assertFieldRules(MENU_ITEM_ADD_RULES, fd);
      return createMenuItem(
        actor,
        { ...(categoryId ? { categoryId } : {}), name: str(fd, 'name'), itemType, ...(description !== undefined ? { description } : {}) },
        tx,
      );
    });
  } catch (err) {
    return await redirectWithFlash(PATH, backOf(fd), { error: menuErrorMessage(err) });
  }
  return await redirectWithFlash(`/menu/items/${created.id}`, {}, { ok: 'Item added.' });
}

/** T-648: every active package and refill variant to "Uses no stock", from now. The gate (`set_menu_depletion`) lives in the domain. */
export async function setNoStockForPackagesAndRefillsAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  let result;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) => setNoStockForPackagesAndRefills(actor, tx));
  } catch (err) {
    return await redirectWithFlash(PATH, backOf(fd), { error: menuErrorMessage(err) });
  }
  const { changed, skipped } = result;
  const names = [...new Set(skipped.map((s) => s.itemName))].join(', ');
  const word = (n: number) => (n === 1 ? 'variant' : 'variants');
  const note = skipped.length > 0 ? ` ${skipped.length} ${word(skipped.length)} skipped because a change is already scheduled: ${names}.` : '';
  return await redirectWithFlash(PATH, backOf(fd), { ok: `Set ${changed} ${word(changed)} to Uses no stock.${note}` });
}

/** T-730 S3: a category row's "Add items": every ticked à la carte item (`itemId` repeats) moves into `categoryId` in one transaction; one refusal moves none. */
export async function addItemsToCategoryAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  let moved: number;
  try {
    const categoryId = requireId(fd, 'categoryId', 'Choose a category.');
    const itemIds = fd.getAll('itemId').filter((v): v is string => typeof v === 'string' && v !== '');
    if (!itemIds.every(isUuid)) throw refuse('menu form: an itemId is not an id.', 'Reload the page and try again.');
    moved = (await withOrgPrincipal(actor.orgId, (tx) => moveMenuItemsToCategory(actor, { categoryId, itemIds }, tx))).moved;
  } catch (err) {
    return await redirectWithFlash(PATH, backOf(fd), { error: menuErrorMessage(err) });
  }
  return await redirectWithFlash(PATH, backOf(fd), { ok: moved === 1 ? 'Moved 1 item into the category.' : `Moved ${moved} items into the category.` });
}
