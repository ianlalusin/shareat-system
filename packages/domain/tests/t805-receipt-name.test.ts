import { describe, expect, it } from 'vitest';
import { receiptLineName } from '../src/pos/receipt-name';

/** T-805 slice 4 - the customer's receipt names a line without its flavours; sizes and paid extras stay, and so does anything that does not match. */
describe('receiptLineName', () => {
  it.each([
    ['Pork belly - Large + Garlic, Cheese', ['Garlic'], 'Pork belly - Large + Cheese'],
    ['Pork belly - Large + Garlic', ['Garlic'], 'Pork belly - Large'],
    ['Unli Grill + Garlic, Spicy', ['Spicy', 'Garlic'], 'Unli Grill'],
    ['Unli Grill + Garlic, Spicy (up to 4)', ['Garlic', 'Spicy'], 'Unli Grill (up to 4)'],
    ['Unli Grill + Garlic (extra head)', ['Garlic'], 'Unli Grill (extra head)'],
    ['Unli Grill + Garlic (up to 4) - extra head', ['Garlic'], 'Unli Grill (up to 4) - extra head'],
    ['Unli Grill - Set A + Cheese, Garlic (up to 4)', ['Garlic'], 'Unli Grill - Set A + Cheese (up to 4)'],
    ['Surf + Turf + Garlic', ['Garlic'], 'Surf + Turf'],
  ])('%s without %j', (name, flavours, want) => {
    expect(receiptLineName(name, flavours)).toBe(want);
  });

  it.each([
    ['no flavour on the line', 'Surf + Turf', []],
    ['an option renamed since', 'Unli Grill + Garlic', ['Roast Garlic']],
    ['only some of them match', 'Unli Grill + Garlic, Hot', ['Garlic', 'Spicy']],
    ['no option list', 'Garlic rice', ['Garlic']],
    ['the word is only in the item name', 'Garlic + Butter', ['Garlic']],
  ])('is left alone: %s', (_why, name, flavours) => {
    expect(receiptLineName(name, flavours)).toBe(name);
  });
});
