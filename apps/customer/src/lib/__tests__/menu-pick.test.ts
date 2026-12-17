import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import { displayTotal, flatChoices, initialVariantId, missingGroups, needsSheet, ruleText, toggleChoice } from '../menu-pick';
import type { MenuOptionGroup, MenuVariant } from '@/data/types';

/** T-722 rule 5: the option sheet's rules, enforced on the phone. Each test names the rule it kills. */
const g = (over: Partial<MenuOptionGroup> = {}): MenuOptionGroup => ({
  id: 'g1',
  name: 'Sauce',
  mode: 'multi',
  min: 1,
  max: 2,
  values: [
    { id: 'a', name: 'A', priceDelta: money('0') },
    { id: 'b', name: 'B', priceDelta: money('15') },
    { id: 'c', name: 'C', priceDelta: money('-5') },
  ],
  ...over,
});
const v = (groups: MenuOptionGroup[], price: string | null = '200.00'): MenuVariant => ({ id: 'v', label: null, price: price === null ? null : money(price), soldOut: false, optionGroups: groups });

describe('T-722 option sheet rules', () => {
  it('words for the rule [kills: wrong wording]', () => {
    expect(ruleText({ min: 1, max: 1 })).toBe('Pick 1');
    expect(ruleText({ min: 0, max: 3 })).toBe('Pick up to 3');
    expect(ruleText({ min: 1, max: 2 })).toBe('Pick 1 to 2');
  });
  it('a group below its minimum is missing, and the sheet may add only when none is [kills: min not enforced]', () => {
    const variant = v([g({ min: 1 }), g({ id: 'g2', name: 'Egg', min: 0 })]);
    expect(missingGroups(variant, {})).toEqual(['Sauce']);
    expect(missingGroups(variant, { g1: ['a'] })).toEqual([]);
  });
  it('a multi group refuses a pick past its maximum; picking again unticks [kills: max not enforced]', () => {
    const group = g({ max: 2 });
    let c = toggleChoice(group, {}, 'a');
    c = toggleChoice(group, c, 'b');
    expect(toggleChoice(group, c, 'c')).toEqual(c);
    expect(toggleChoice(group, c, 'a')).toEqual({ g1: ['b'] });
  });
  it('a single group swaps its pick [kills: two picks in a single group]', () => {
    const group = g({ mode: 'single', min: 1, max: 1 });
    expect(toggleChoice(group, toggleChoice(group, {}, 'a'), 'b')).toEqual({ g1: ['b'] });
  });
  it('the displayed total adds the size price and the chosen changes in exact money, negative changes included; a refill has none [kills: float sums, missing delta]', () => {
    const variant = v([g()]);
    expect(displayTotal(variant, { g1: ['b', 'c'] })).toBe('210.00');
    expect(displayTotal(v([g()], '0.10'), { g1: ['a'] })).toBe('0.10');
    expect(displayTotal(v([], null), {})).toBeNull();
  });
  it('flat choices are sorted ids; the sheet is needed for several sizes or any group, not for a plain item [kills: sheet skipped]', () => {
    expect(flatChoices({ g1: ['b', 'a'], g2: ['c'] })).toEqual(['a', 'b', 'c']);
    expect(needsSheet([v([])])).toBe(false);
    expect(needsSheet([v([g()])])).toBe(true);
    expect(needsSheet([v([]), { ...v([]), id: 'w' }])).toBe(true);
  });
});

describe('initialVariantId (T-738 rule 7)', () => {
  const size = (id: string, over: Partial<MenuVariant> = {}): MenuVariant => ({ id, label: id, price: money('10'), soldOut: false, optionGroups: [], ...over });
  it('picks the size the menu marks as usual [kills: ignoring the mark]', () => {
    expect(initialVariantId([size('a'), size('b', { isDefault: true })])).toBe('b');
  });
  it('picks nothing when several sizes and no mark [kills: an invented default]', () => {
    expect(initialVariantId([size('a'), size('b')])).toBeNull();
  });
  it('a lone open size is the only choice; a lone sold-out size is none; a sold-out mark is skipped', () => {
    expect(initialVariantId([size('a')])).toBe('a');
    expect(initialVariantId([size('a', { soldOut: true })])).toBeNull();
    expect(initialVariantId([size('a', { isDefault: true, soldOut: true }), size('b')])).toBeNull();
  });
});
