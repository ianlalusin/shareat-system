/**
 * T-672 S5 - the pure words and ordering of the Hours and Kitchen stations tabs. Each case names the mutant it kills (hours-kitchen-helpers.ts).
 */
import { describe, expect, it } from 'vitest';
import { movedWords, moveIds, pricedWords, routingOrder, stationWords } from '../src/app/menu/hours-kitchen-helpers';

const R = (name: string, categoryName: string, stationId: string | null) => ({ itemId: name, name, categoryName, stationId });

describe('routingOrder - items with NO station come first', () => {
  it('lists unrouted items before routed ones, then by category and name [kills: unrouted not first / no secondary sort]', () => {
    const rows = [R('Rice', 'Appetizers', 's1'), R('Beer', 'Drinks', null), R('Cola', 'Drinks', 's1'), R('Ale', 'Drinks', null), R('Zucchini', 'Sides', null)];
    // The routed Rice sits in the alphabetically FIRST category and still comes after every item with no station.
    expect(routingOrder(rows).map((r) => r.name)).toEqual(['Ale', 'Beer', 'Zucchini', 'Rice', 'Cola']);
  });
  it('does not change the list it is given [kills: sorts in place]', () => {
    const rows = [R('B', 'x', 's'), R('A', 'x', null)];
    routingOrder(rows);
    expect(rows.map((r) => r.name)).toEqual(['B', 'A']);
  });
});

describe('pricedWords', () => {
  it('says so when nothing is priced in the slot, and counts one and many [kills: zero says "0 items priced" / plural wrong]', () => {
    expect(pricedWords(0)).toBe('No item priced in it');
    expect(pricedWords(1)).toBe('1 item priced');
    expect(pricedWords(4)).toBe('4 items priced');
  });
});

describe('stationWords', () => {
  it('shows minutes, printing and items; order only when it means something [kills: printing flag swapped / order 0 shown / negative order unnamed]', () => {
    expect(stationWords({ slaMinutes: 10, printOnOutage: true, sortOrder: 0, itemCount: 3 })).toBe('10 min · prints if the screen is down · 3 items');
    expect(stationWords({ slaMinutes: 8, printOnOutage: false, sortOrder: 2, itemCount: 1 })).toBe('8 min · no printing if the screen is down · 1 item · order 2');
    expect(stationWords({ slaMinutes: 8, printOnOutage: false, sortOrder: -1, itemCount: 0 })).toBe('8 min · no printing if the screen is down · no items · shows first');
  });
});

describe('moveIds - only items that actually change station', () => {
  const rows = [
    { itemId: 'a', stationId: null },
    { itemId: 'b', stationId: 's1' },
    { itemId: 'c', stationId: 's2' },
  ];
  it('skips ticked items already at the station and unticked ones [kills: includes the already-there item / ignores the ticks]', () => {
    expect(moveIds(rows, new Set(['a', 'b']), 's1')).toEqual(['a']);
    expect(moveIds(rows, new Set(['b']), 's1')).toEqual([]);
    expect(moveIds(rows, new Set(), 's1')).toEqual([]);
  });
});

describe('movedWords', () => {
  it('names the station, and says when nothing changed [kills: zero case claims a move / plural wrong]', () => {
    expect(movedWords(0, 'Grill')).toBe('Nothing changed: those items already cook at Grill.');
    expect(movedWords(1, 'Grill')).toBe('1 item now cooks at Grill.');
    expect(movedWords(5, 'Grill')).toBe('5 items now cook at Grill.');
  });
});
