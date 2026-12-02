import { describe, expect, it } from 'vitest';

/**
 * T-671 S5 - the server phone's "Add items" (v1's AddonsPOSModal), pure parts: who may, what the picker shows (no package, a search), and the lines the action sends.
 * MUTANTS (each goes red): `addonAccess` ignoring `paired` or the right or `online`; `addonMenu` keeping packages or ignoring the search; `addonLines` letting a package through,
 * accepting an empty cart, dropping the note/options/variant, or minting ids twice.
 */
import { ADDON_NO_PACKAGE, ADDON_PICK_SOMETHING, ADDON_PHONE_OFFLINE_NOTE, addonAccess, addonLines, addonMenu } from '../src/app/pos/_refills/addons';
import type { MenuLike } from '../src/app/pos/_orders/menu-filter';

const menu = {
  categories: [],
  items: [
    { id: 'pkg', name: 'Unli Pork', itemType: 'package', variants: [] },
    { id: 'cola', name: 'Cola', itemType: 'a_la_carte', variants: [] },
    { id: 'rice', name: 'Extra Rice', itemType: 'a_la_carte', variants: [] },
    { id: 'rf', name: 'Pork refill', itemType: 'refill', variants: [] },
  ],
} as unknown as MenuLike;
const ids = () => {
  let n = 0;
  return () => `id-${++n}`;
};
const held = (...r: string[]) => new Set(r);

describe('T-671 S5 - addonAccess', () => {
  it('a phone (no pairing), online, holding request_pos_refill may add', () => {
    expect(addonAccess({ held: held('request_pos_refill'), paired: false, online: true })).toEqual({ canAdd: true, note: null });
  });
  it('✗ without the right: no button, no note', () => {
    expect(addonAccess({ held: held('serve_pos_ticket'), paired: false, online: true })).toEqual({ canAdd: false, note: null });
  });
  it('✗ the paired tablet adds through its Orders tab, not here', () => {
    expect(addonAccess({ held: held('request_pos_refill'), paired: true, online: true }).canAdd).toBe(false);
  });
  it('✗ offline: no add, and the phone is told why', () => {
    expect(addonAccess({ held: held('request_pos_refill'), paired: false, online: false })).toEqual({ canAdd: false, note: ADDON_PHONE_OFFLINE_NOTE });
  });
});

describe('T-671 S5 - addonMenu (no package, a search)', () => {
  const names = (m: MenuLike) => ('items' in m ? m.items.map((i) => i.name) : []);
  it('never lists a package', () => {
    expect(names(addonMenu(menu))).toEqual(['Cola', 'Extra Rice', 'Pork refill']);
  });
  it('the search keeps only items whose name has every typed word, in any case', () => {
    expect(names(addonMenu(menu, 'rice'))).toEqual(['Extra Rice']);
    expect(names(addonMenu(menu, ' EXTRA  ric '))).toEqual(['Extra Rice']);
    expect(names(addonMenu(menu, 'unli'))).toEqual([]); // a package is not found even by name
  });
});

describe('T-671 S5 - addonLines', () => {
  it('one line per cart row, with a fresh id each, the variant, options and a trimmed note; no price anywhere', () => {
    const lines = addonLines({ menu, newId: ids(), cart: [{ itemId: 'cola', variantId: 'v1', qty: 2, note: '  no ice ', optionValueIds: ['o1'] }, { itemId: 'rice', qty: 1 }] });
    expect(lines).toEqual([
      { lineId: 'id-1', menuItemId: 'cola', variantId: 'v1', qty: 2, optionValueIds: ['o1'], note: 'no ice' },
      { lineId: 'id-2', menuItemId: 'rice', qty: 1 },
    ]);
  });
  it('✗ a package in the cart is refused in words (the server refuses it again)', () => {
    expect(() => addonLines({ menu, newId: ids(), cart: [{ itemId: 'cola', qty: 1 }, { itemId: 'pkg', qty: 2 }] })).toThrow(ADDON_NO_PACKAGE);
  });
  it('✗ an empty cart is refused', () => {
    expect(() => addonLines({ menu, newId: ids(), cart: [] })).toThrow(ADDON_PICK_SOMETHING);
  });
  it('✗ more than 100 lines is refused before sending', () => {
    const cart = Array.from({ length: 101 }, () => ({ itemId: 'cola', qty: 1 }));
    expect(() => addonLines({ menu, newId: ids(), cart })).toThrow(/up to 100/);
  });
});
