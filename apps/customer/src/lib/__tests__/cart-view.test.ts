import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import type { MenuItem } from '@/data/types';
import { cartSummary, lineUnit } from '../cart-view';

/** T-738 rules 6 and 8: the cart bar and cart screen figures are display only, from the menu's own prices. */
const beef: MenuItem = {
  id: 'beef', name: 'Beef', category: 'Add-ons', kind: 'addon', price: money('100.00'),
  variants: [
    { id: 'v1', label: 'Small', price: money('100.00'), soldOut: false, optionGroups: [{ id: 'g', name: 'Sauce', mode: 'single', min: 0, max: 1, values: [{ id: 'spicy', name: 'Spicy', priceDelta: money('10.00') }] }] },
    { id: 'v2', label: 'Large', price: money('180.00'), soldOut: false, optionGroups: [] },
  ],
};
const dip: MenuItem = { id: 'dip', name: 'Dip', category: 'Add-ons', kind: 'addon', price: money('60.00') };
const pork: MenuItem = { id: 'pork', name: 'Pork', category: 'Refills', kind: 'refill', price: money('0.00') };
const byId = new Map([beef, dip, pork].map((m) => [m.id, m]));

describe('cart view', () => {
  it('prices a line from its size and choices [kills: the first size priced for every line]', () => {
    expect(lineUnit(beef, { variantId: 'v1', optionIds: ['spicy'] })).toBe('110.00');
    expect(lineUnit(beef, { variantId: 'v2' })).toBe('180.00');
    expect(lineUnit(dip, {})).toBe('60.00');
  });
  it('a refill and an item that left the menu have no price [kills: a refill billed]', () => {
    expect(lineUnit(pork, {})).toBeNull();
    expect(lineUnit(undefined, {})).toBeNull();
  });
  it('sums add-ons only, counts everything [kills: refills in the total; wrong count]', () => {
    const s = cartSummary([{ itemId: 'beef', qty: 2, variantId: 'v2' }, { itemId: 'dip', qty: 1 }, { itemId: 'pork', qty: 3 }], byId);
    expect(s).toEqual({ count: 6, refills: 3, addOns: 3, total: '420.00' });
  });
  it('an empty cart is zero', () => {
    expect(cartSummary([], byId)).toEqual({ count: 0, refills: 0, addOns: 0, total: '0.00' });
  });
});
