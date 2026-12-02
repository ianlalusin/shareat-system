/**
 * T-671 S5 - a server's PHONE adds add-ons to an open table (v1's AddonsPOSModal). Pure: who may, what the picker may show, and the lines the Server Action sends.
 * The money and the rules stay in the domain: `addLines` re-prices every line, and refuses a package from a person who holds `request_pos_refill` and not `record_sale`.
 * The phone never offers a package (v1 lists none); a cashier's tablet keeps its own Orders tab ("Add items") and does not use this.
 */
import { asStoreMenu, type MenuLike } from '../_orders/menu-filter';
import type { CartLine } from '../_orders/payloads';

export const ADDON_PHONE_OFFLINE_NOTE = 'Adding items needs the internet on this phone. Ask at the till.';
export const ADDON_NO_PACKAGE = 'A package is sold at the till. A phone adds add-ons only.';
export const ADDON_PICK_SOMETHING = 'Pick at least one item first.';
/** The most a request may carry (the domain's own limit is 100 lines). */
export const ADDON_MAX_LINES = 100;

/** The phone's "Add items": a phone (no pairing) whose person may ask for refills (the Server position's right), online. The tablet adds through its Orders tab. */
export function addonAccess(a: { held: ReadonlySet<string>; paired: boolean; online: boolean }): { canAdd: boolean; note: string | null } {
  if (a.paired || !a.held.has('request_pos_refill')) return { canAdd: false, note: null };
  return a.online ? { canAdd: true, note: null } : { canAdd: false, note: ADDON_PHONE_OFFLINE_NOTE };
}

/** The menu the phone's picker sees: no package at all, and (with a search) only the items whose name has every typed word. A category left empty goes with its items. */
export function addonMenu(menu: MenuLike, search = ''): MenuLike {
  const m = asStoreMenu(menu);
  const words = search.toLowerCase().split(/\s+/).filter((w) => w !== '');
  const items = m.items.filter((i) => i.itemType !== 'package' && words.every((w) => i.name.toLowerCase().includes(w)));
  return { ...m, items };
}

/** The Server Action's lines, with the caller's line ids (a resend carries the same ids). A package in the cart is refused here too; the server refuses it again. */
export function addonLines(i: { cart: readonly CartLine[]; menu: MenuLike; newId: () => string }): { lineId: string; menuItemId: string; variantId?: string; qty: number; optionValueIds?: string[]; note?: string }[] {
  if (i.cart.length === 0) throw new Error(ADDON_PICK_SOMETHING);
  if (i.cart.length > ADDON_MAX_LINES) throw new Error(`Add up to ${ADDON_MAX_LINES} lines at a time.`);
  const items = asStoreMenu(i.menu).items;
  return i.cart.map((l) => {
    if (items.find((x) => x.id === l.itemId)?.itemType === 'package') throw new Error(ADDON_NO_PACKAGE);
    const note = l.note?.trim() ?? '';
    return {
      lineId: i.newId(),
      menuItemId: l.itemId,
      ...(l.variantId ? { variantId: l.variantId } : {}),
      qty: l.qty,
      ...(l.optionValueIds && l.optionValueIds.length > 0 ? { optionValueIds: l.optionValueIds } : {}),
      ...(note ? { note } : {}),
    };
  });
}
