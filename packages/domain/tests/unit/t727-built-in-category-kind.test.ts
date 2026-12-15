/** Built-in categories (Ian, 15 Dec 2026): packages, refills and flavours are identified by name. [kills: a spelling or plural missed, a near-name caught] */
import { describe, expect, it } from 'vitest';
import { builtInCategoryKind } from '../../src/menu/built-in-categories';

describe('builtInCategoryKind', () => {
  it.each([
    ['Packages', 'package'], ['package', 'package'], ['  PACKAGES  ', 'package'],
    ['Refills', 'refill'], ['refill', 'refill'], ['Re-fills', null],
    ['Flavors', 'flavour'], ['Flavour', 'flavour'], ['flavours', 'flavour'], ['Flavor', 'flavour'],
  ] as const)('%s -> %s', (name, kind) => expect(builtInCategoryKind(name)).toBe(kind));

  it('an ordinary category, or a name that only contains one, is not built in', () => {
    for (const n of ['Drinks', 'Noodles', 'Alcohol', 'Package deals', 'Refill station', 'Flavored syrups', '']) expect(builtInCategoryKind(n), n).toBeNull();
  });
  it('inner spaces are collapsed, not ignored', () => expect(builtInCategoryKind('Pack ages')).toBeNull());
});
