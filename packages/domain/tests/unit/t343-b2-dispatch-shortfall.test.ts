import { describe, expect, it } from 'vitest';
import { dispatchShortfall } from '../../src/trade/dispatch-shortfall';
import { roomStockKey } from '../../src/commissary/room-stock-key';
import { quantity } from '../../src/stock/quantity';

const q = quantity;
const names = new Map([['pork', 'Pork belly'], ['sauce', 'Sauce'], ['fee', 'Delivery fee']]);
const line = (itemId: string, qty: string, itemKind = 'raw_material', room = 'kitchen') =>
  ({ itemId, itemKind, sourceLocationId: room, sourceLocationName: room, fulfilledQuantity: q(qty) });
const held = (itemId: string, qty: string, room = 'kitchen') => ({ [roomStockKey(itemId, room)]: q(qty) });

describe('T-343 N1 — the dispatch shortfall is summed per item and room', () => {
  it('an item short on two lines is named once, with the total', () => {
    const short = dispatchShortfall([line('pork', '15'), line('pork', '15')], held('pork', '20'), names);
    expect(short).toEqual(['Pork belly in kitchen (needs 30.000, has 20.000)']);
  });

  it('an item that fits on each line alone but not in total is listed', () => {
    const short = dispatchShortfall([line('pork', '12'), line('pork', '12')], held('pork', '20'), names);
    expect(short).toHaveLength(1);
    expect(short[0]).toMatch(/^Pork belly in kitchen \(needs 24\.000/);
  });

  it('an item that fits in total is not listed', () => {
    expect(dispatchShortfall([line('pork', '10'), line('pork', '10')], held('pork', '20'), names)).toEqual([]);
  });
});

describe('DEF-1034 — the shortfall reads the ROOM, not the store total', () => {
  it('the store total is enough but one room is short: that room is named', () => {
    const short = dispatchShortfall(
      [line('pork', '12', 'raw_material', 'freezer'), line('pork', '5', 'raw_material', 'chiller')],
      { ...held('pork', '10', 'freezer'), ...held('pork', '50', 'chiller') },
      names,
    );
    expect(short).toEqual(['Pork belly in freezer (needs 12.000, has 10.000)']);
  });
});

describe('T-343 N2 — only service lines are skipped; an untracked stock item is listed', () => {
  it('a service line is not listed', () => {
    expect(dispatchShortfall([line('fee', '1', 'service')], {}, names)).toEqual([]);
  });

  it('an untracked non-service item is listed; the service line is not; a real shortfall still shows', () => {
    const short = dispatchShortfall(
      [line('fee', '1', 'service'), line('sauce', '5'), line('pork', '30')],
      { ...held('pork', '20'), ...held('fee', '0') },
      names,
    );
    expect(short).toEqual([
      "Sauce in kitchen (no stock record yet — set the commissary's inventory first)",
      'Pork belly in kitchen (needs 30.000, has 20.000)',
    ]);
  });
});
