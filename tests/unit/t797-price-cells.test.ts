/**
 * T-797 - the pure halves: what a Prices cell shows for a channel not on sale (and what its form starts from), what the price of a channel
 * not on sale is, which slots the store screen draws, and a size with a kept store price.
 */
import { describe, expect, it } from 'vitest';

import { offPriceOf, offSlotDayparts, sizeFollowsMain, sizeLinkInput } from '@shareat/domain';

import { offCellOf } from '../../apps/erp/src/app/prices/off-cell';

const offPrices = new Map([['v', { store: '100.00', online: '120.00' }]]);
const cell = (channel: 'store' | 'online', over: Partial<Parameters<typeof offCellOf>[0]> = {}) =>
  offCellOf({ itemType: 'a_la_carte', channel, variantId: 'v', slots: [], offPrices, ...over });

describe('offCellOf', () => {
  it('a channel not on sale shows its price, "Off" for the store and "Not online" online, and the form starts from it', () => {
    expect(cell('store')).toEqual({ price: '100.00', label: 'Off' });
    expect(cell('online')).toEqual({ price: '120.00', label: 'Not online' });
  });

  it('a withdrawn row is not on sale', () => {
    expect(cell('store', { slots: [{ variantId: 'v', channel: 'store', withdrawn: true }] })).toEqual({ price: '100.00', label: 'Off' });
  });

  it('nothing for a live channel, another kind of item, or no price', () => {
    expect(cell('store', { slots: [{ variantId: 'v', channel: 'store', withdrawn: false }] })).toBeNull();
    expect(cell('online', { itemType: 'package' })).toBeNull();
    expect(cell('store', { itemType: 'refill' })).toBeNull();
    expect(cell('store', { offPrices: new Map() })).toBeNull();
  });
});

describe('offPriceOf', () => {
  const plain = { daypartId: null, pricingMode: 'fixed' as const, amount: '90.00', bundleHeads: null };
  it('the kept price first, else the last live plain amount', () => {
    expect(offPriceOf('100.00', plain)).toBe('100.00');
    expect(offPriceOf(null, plain)).toBe('90.00');
  });
  it('a last row that followed the store, a bundle, or by menu hour gives none', () => {
    expect(offPriceOf(null, { ...plain, pricingMode: 'percent_markup', amount: null })).toBeNull();
    expect(offPriceOf(null, { ...plain, daypartId: 'lunch' })).toBeNull();
    expect(offPriceOf(null, { ...plain, bundleHeads: 2 })).toBeNull();
    expect(offPriceOf(null, undefined)).toBeNull();
  });
});

describe('offSlotDayparts', () => {
  const hours = ['lunch', 'dinner'];
  it('an a la carte item never priced by hour here gets one all-day slot', () => {
    expect(offSlotDayparts('a_la_carte', hours, false)).toEqual([null]);
  });
  it('one that had by-hour prices, and a package, get one slot per menu hour', () => {
    expect(offSlotDayparts('a_la_carte', hours, true)).toEqual(hours);
    expect(offSlotDayparts('package', hours, false)).toEqual(hours);
  });
  it('a refill, or a store with no menu hours, gets one', () => {
    expect(offSlotDayparts('refill', hours, true)).toEqual([null]);
    expect(offSlotDayparts('package', [], false)).toEqual([null]);
  });
});

describe('a size with a kept store price has a price of its own', () => {
  const never = { amount: null, special: false };
  it('does not copy the main price', () => {
    expect(sizeFollowsMain(sizeLinkInput({ inheritMainPrice: true, keptStorePrice: '250.00' }, never), '199.00')).toBe(false);
    expect(sizeFollowsMain(sizeLinkInput({ inheritMainPrice: true, keptStorePrice: null }, never), '199.00')).toBe(true);
    expect(sizeFollowsMain(sizeLinkInput(undefined, never), '199.00')).toBe(true);
  });
  it('a size on sale is judged by its live price', () => {
    expect(sizeFollowsMain(sizeLinkInput({ inheritMainPrice: true, keptStorePrice: '250.00' }, { amount: '199.00', special: false }), '199.00')).toBe(true);
  });
});
