import { describe, expect, it } from 'vitest';
import { dispatchShortfall } from '../../src/trade/dispatch-shortfall';
import { quantity } from '../../src/stock/quantity';

const q = quantity;
const names = new Map([['pork', 'Pork belly'], ['sauce', 'Sauce'], ['fee', 'Delivery fee']]);
const line = (itemId: string, qty: string, itemKind = 'raw_material') => ({ itemId, itemKind, fulfilledQuantity: q(qty) });

describe('T-343 N1 — the dispatch shortfall is summed per item', () => {
  it('an item short on two lines is named once, with the total', () => {
    const short = dispatchShortfall([line('pork', '15'), line('pork', '15')], { pork: q('20') }, names);
    expect(short).toEqual(['Pork belly (needs 30.000, has 20.000)']);
  });

  it('an item that fits on each line alone but not in total is listed', () => {
    const short = dispatchShortfall([line('pork', '12'), line('pork', '12')], { pork: q('20') }, names);
    expect(short).toHaveLength(1);
    expect(short[0]).toMatch(/^Pork belly \(needs 24\.000/);
  });

  it('an item that fits in total is not listed', () => {
    expect(dispatchShortfall([line('pork', '10'), line('pork', '10')], { pork: q('20') }, names)).toEqual([]);
  });
});

describe('T-343 N2 — only service lines are skipped; an untracked stock item is listed', () => {
  it('a service line is not listed', () => {
    expect(dispatchShortfall([line('fee', '1', 'service')], {}, names)).toEqual([]);
  });

  it('an untracked non-service item is listed; the service line is not; a real shortfall still shows', () => {
    const short = dispatchShortfall(
      [line('fee', '1', 'service'), line('sauce', '5'), line('pork', '30')],
      { pork: q('20'), fee: q('0') },
      names,
    );
    expect(short).toEqual([
      "Sauce (no stock record yet — set the commissary's inventory first)",
      'Pork belly (needs 30.000, has 20.000)',
    ]);
  });
});
