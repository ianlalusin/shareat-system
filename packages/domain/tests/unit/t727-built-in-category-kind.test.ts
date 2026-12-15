/** Built-in categories (Ian, 15 Dec 2026): packages and refills are identified by name. [kills: a spelling or plural missed, a near-name caught] */
import { describe, expect, it } from 'vitest';
import { builtInCategoryKind } from '../../src/menu/built-in-categories';

describe('builtInCategoryKind', () => {
  it.each([
    ['Packages', 'package'], ['package', 'package'], ['  PACKAGES  ', 'package'],
    ['Refills', 'refill'], ['refill', 'refill'], ['Re-fills', null],
  ] as const)('%s -> %s', (name, kind) => expect(builtInCategoryKind(name)).toBe(kind));

  it('an ordinary category (flavours are an option group, so "Flavors" is ordinary), or a name that only contains one, is not built in', () => {
    for (const n of ['Drinks', 'Noodles', 'Alcohol', 'Package deals', 'Refill station', 'Flavored syrups', 'Flavors', 'Flavours', 'Flavor', '']) expect(builtInCategoryKind(n), n).toBeNull();
  });
  it('inner spaces are collapsed, not ignored', () => expect(builtInCategoryKind('Pack ages')).toBeNull());
});
