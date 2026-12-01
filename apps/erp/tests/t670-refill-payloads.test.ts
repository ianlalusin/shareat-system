import { describe, expect, it } from 'vitest';
import { refillEvent, refillRequestInput, splitCart, stepQty } from '../src/app/pos/_refills/payloads';

/**
 * T-670 S1 - what the Refills tab sends. Ian, 1 Dec 2026: "refills are always 1 per order take out the qty" (a meat), "Meats 1, sides keep a quantity".
 * A meat always goes with qty 1 whatever the cart says; a side keeps its quantity; a meat and a side are never in one request; the note is trimmed.
 */
const seq = (...xs: string[]) => () => xs.shift() ?? 'X';
const NOW = new Date('2026-12-01T10:00:00.000Z');

describe('T-670 refill payloads', () => {
  it('a meat goes with qty 1 even when the cart row says more', () => {
    const r = refillRequestInput({ sessionId: 's', newId: seq('L1'), cart: [{ itemId: 'pork', qty: 4 }] });
    expect(r.lines).toStrictEqual([{ lineId: 'L1', menuItemId: 'pork', qty: 1 }]);
  });

  it('a side keeps its quantity', () => {
    const r = refillRequestInput({ sessionId: 's', newId: seq('L1'), cart: [{ itemId: 'rice', qty: 3, isSide: true }] });
    expect(r.lines).toStrictEqual([{ lineId: 'L1', menuItemId: 'rice', qty: 3 }]);
  });

  it('a note travels trimmed on the line (tablet event and phone input alike); a blank note is left off', () => {
    const cart = [{ itemId: 'pork', qty: 1, note: '  well done ' }, { itemId: 'brisket', qty: 1, note: '   ' }];
    const e = refillEvent({ personId: 'p', sessionId: 's', cart, now: NOW, newId: seq('L1', 'L2') });
    expect((e.payload as { lines: unknown[] }).lines).toStrictEqual([
      { lineId: 'L1', menuItemId: 'pork', qty: 1, note: 'well done', addedAtDevice: NOW.toISOString() },
      { lineId: 'L2', menuItemId: 'brisket', qty: 1, addedAtDevice: NOW.toISOString() },
    ]);
  });

  it('a meat and a side are never in the same request: the cart splits in two, meats first, empty rows dropped', () => {
    const cart = [{ itemId: 'rice', qty: 2, isSide: true }, { itemId: 'pork', qty: 1 }, { itemId: 'cheese', qty: 0, isSide: true }];
    expect(splitCart(cart).map((part) => part.map((c) => c.itemId))).toEqual([['pork'], ['rice']]);
    expect(splitCart([{ itemId: 'pork', qty: 1 }])).toHaveLength(1);
    expect(splitCart([{ itemId: 'pork', qty: 0 }])).toEqual([]);
  });

  it('a side stepper stops at the maximum it is given (the business rule), never below 0', () => {
    expect(stepQty(19, 1, 20)).toBe(20);
    expect(stepQty(20, 1, 20)).toBe(20);
    expect(stepQty(0, -1, 20)).toBe(0);
  });
});
