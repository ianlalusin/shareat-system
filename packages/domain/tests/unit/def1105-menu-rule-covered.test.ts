import { beforeEach, describe, expect, it, vi } from 'vitest';

const MOCKS = vi.hoisted(() => ({
  lowersStockAtEachSale: vi.fn(),
  clockNow: vi.fn(),
  offersInForce: vi.fn(),
  listActiveLinks: vi.fn(),
  rulesInForce: vi.fn(),
  getRecipesForExplosion: vi.fn(),
}));

vi.mock('../../src/pos/per-sale-gate', () => ({
  lowersStockAtEachSale: MOCKS.lowersStockAtEachSale,
}));

vi.mock('@shareat/db', () => ({
  menuRepo: {
    clockNow: MOCKS.clockNow,
    offersInForce: MOCKS.offersInForce,
    listActiveLinks: MOCKS.listActiveLinks,
    rulesInForce: MOCKS.rulesInForce,
  },
  posMappingRepo: {
    getRecipesForExplosion: MOCKS.getRecipesForExplosion,
  },
}));

import { menuRuleCoveredItemIds } from '../../src/pos/depletion-source';

describe('DEF-1105: menuRuleCoveredItemIds reads live offered variants', () => {
  const tx = {} as never;
  const now = new Date('2026-12-29T00:00:00.000Z');

  beforeEach(() => {
    vi.clearAllMocks();
    MOCKS.clockNow.mockResolvedValue(now);
  });

  it('returns empty set when the store does not lower stock at each sale', async () => {
    MOCKS.lowersStockAtEachSale.mockResolvedValue(false);
    const out = await menuRuleCoveredItemIds(tx, 'org-1', 'store-1', '2026-12-29');
    expect(out.size).toBe(0);
    expect(MOCKS.offersInForce).not.toHaveBeenCalled();
    expect(MOCKS.listActiveLinks).not.toHaveBeenCalled();
  });

  it('covers direct items and active recipe lines from non-withdrawn offers without reading v1 links', async () => {
    MOCKS.lowersStockAtEachSale.mockResolvedValue(true);
    MOCKS.offersInForce.mockResolvedValue([
      { variantId: 'v-direct', withdrawn: false },
      { variantId: 'v-direct', withdrawn: false },
      { variantId: 'v-recipe', withdrawn: false },
      { variantId: 'v-gone', withdrawn: true },
    ]);
    MOCKS.rulesInForce.mockResolvedValue(
      new Map([
        ['v-direct', { mode: 'direct', itemId: 'item-pork', recipeId: null }],
        ['v-recipe', { mode: 'recipe', itemId: null, recipeId: 'rec-1' }],
      ]),
    );
    MOCKS.getRecipesForExplosion.mockResolvedValue([
      { id: 'rec-1', status: 'active', lines: [{ itemId: 'item-sauce' }, { itemId: 'item-garlic' }] },
    ]);

    const out = await menuRuleCoveredItemIds(tx, 'org-1', 'store-1', '2026-12-29');
    expect([...out].sort()).toEqual(['item-garlic', 'item-pork', 'item-sauce']);
    expect(MOCKS.listActiveLinks).not.toHaveBeenCalled();
    expect(MOCKS.offersInForce).toHaveBeenCalledWith(tx, 'store-1', now);
    expect(MOCKS.rulesInForce).toHaveBeenCalledWith(tx, 'org-1', ['v-direct', 'v-recipe'], now);
  });
});
