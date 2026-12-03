import { describe, expect, it } from 'vitest';
import { refillLineName, refillText } from '../../src/pos/refill-text';

/**
 * T-670 S1 - how a refill reads (Ian, 1 Dec 2026: "refills are always 1 per order take out the qty", "Meats 1, sides keep a quantity").
 * v1 kitchen card: "Pork - Bulgogi" for a meat, "Rice 3" for a side.
 */
describe('T-670 refill text', () => {
  it('the stored name puts the flavour after a dash, never the "+" a dish uses', () => {
    expect(refillLineName('Pork', ['Bulgogi'])).toBe('Pork - Bulgogi');
    expect(refillLineName('Pork', [])).toBe('Pork');
  });

  it('a meat reads by its name alone', () => {
    expect(refillText({ name: 'Pork - Bulgogi', qty: 1, isSide: false })).toBe('Pork - Bulgogi');
  });

  it('a side keeps its quantity, even a quantity of 1', () => {
    expect(refillText({ name: 'Rice', qty: 3, isSide: true })).toBe('Rice 3');
    expect(refillText({ name: 'Cheese', qty: 1, isSide: true })).toBe('Cheese 1');
  });

  it('an old meat refill written with a quantity above 1 keeps its number (nobody under-cooks)', () => {
    expect(refillText({ name: 'Pork', qty: 3, isSide: false })).toBe('Pork 3');
  });
});
