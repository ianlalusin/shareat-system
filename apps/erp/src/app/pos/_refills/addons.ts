/**
 * T-671 S5 - a server's PHONE adds add-ons to an open table (v1's AddonsPOSModal). Pure: who may, what the picker may show, and the lines the Server Action sends.
 * The money and the rules stay in the domain: `addLines` re-prices every line, and refuses a package from a person who holds `request_pos_refill` and not `record_sale`.
 * The phone never offers a package (v1 lists none); a cashier's tablet keeps its own Orders tab ("Add items") and does not use this.
 */
import { standLabel } from '@shareat/domain/pos/stand-label';
import { asStoreMenu, type MenuLike } from '../_orders/menu-filter';
import type { CartLine } from '../_orders/payloads';

export const ADDON_NO_PACKAGE = 'A package is sold at the till. A phone adds add-ons only.';
export const ADDON_PICK_SOMETHING = 'Pick at least one item first.';
/** The most a request may carry (the domain's own limit is 100 lines). */
export const ADDON_MAX_LINES = 100;

/**
 * "Add items" (v1's AddonsPOSModal, offered on EVERY open table like v1's SessionCard): a person who may ask for refills (the Server position's right). A paired tablet sends it through
 * the outbox (`lines.added`), so it works offline like the till; a phone (no pairing) is a Server Action and needs the internet.
 */
export function addonAccess(a: { held: ReadonlySet<string>; paired: boolean; online: boolean }): { canAdd: boolean } {
  return { canAdd: a.held.has('request_pos_refill') && (a.paired || a.online) };
}

/** Every open dine-in table of the store (v1 lists all of them, a la carte only ones too), by stand number. Rows are the state poll's `openStands`. */
export function addonTables(rows: readonly { sessionId: string; standNumber: number | null; standName?: string | null; mode?: string }[] | null): { sessionId: string; standNumber: number; standName: string | null; label: string }[] {
  return (rows ?? [])
    .filter((r) => r.mode !== 'take_out' && r.standNumber !== null)
    .map((r) => ({ sessionId: r.sessionId, standNumber: r.standNumber as number, standName: r.standName ?? null, label: standLabel({ number: r.standNumber as number, name: r.standName }) }))
    .sort((a, b) => a.standNumber - b.standNumber);
}

/**
 * The menu the picker sees: add-ons only, like v1 (store-context `isAddon` + active), and no package. v2's flag for an add-on is `soldInPackageSession` (menu.ts: "sold in a package session";
 * the till's pickerCatalog shows an item with it while a package is open; GLOSSARY: addon = an extra item bought during a package session). With a search, only names with every typed word.
 */
export function addonMenu(menu: MenuLike, search = ''): MenuLike {
  const m = asStoreMenu(menu);
  const words = search.toLowerCase().split(/\s+/).filter((w) => w !== '');
  const items = m.items.filter((i) => i.itemType === 'a_la_carte' && i.soldInPackageSession && words.every((w) => i.name.toLowerCase().includes(w)));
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
