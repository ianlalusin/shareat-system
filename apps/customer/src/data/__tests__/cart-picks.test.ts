import { describe, it, expect } from 'vitest';
import { emptyCart, addItem, removeItem, setQty, toOrderLines } from '@/lib/cart';

/** T-722: a cart line can carry the size and choices picked on the option sheet; the line is the item AND its pick. */
describe('T-722 cart lines with a size and choices', () => {
  it('the same item with a different size or different choices is a different line; the same pick merges in any order. Kills: pick ignored / order-sensitive merge', () => {
    let c = addItem(emptyCart(), 'a', { variantId: 'v1', optionIds: ['o2', 'o1'] });
    c = addItem(c, 'a', { variantId: 'v1', optionIds: ['o1', 'o2'] });
    c = addItem(c, 'a', { variantId: 'v2' });
    c = addItem(c, 'a');
    expect(toOrderLines(c)).toEqual([
      { itemId: 'a', qty: 2, variantId: 'v1', optionIds: ['o1', 'o2'] },
      { itemId: 'a', qty: 1, variantId: 'v2' },
      { itemId: 'a', qty: 1 },
    ]);
  });
  it('setQty and removeItem act on exactly the line they name. Kills: removing every line of the item', () => {
    const c = addItem(addItem(emptyCart(), 'a', { variantId: 'v1' }), 'a', { variantId: 'v2' });
    expect(toOrderLines(removeItem(c, 'a', { variantId: 'v1' }))).toEqual([{ itemId: 'a', qty: 1, variantId: 'v2' }]);
    expect(toOrderLines(setQty(c, 'a', 0, { variantId: 'v2' }))).toEqual([{ itemId: 'a', qty: 1, variantId: 'v1' }]);
  });
});
