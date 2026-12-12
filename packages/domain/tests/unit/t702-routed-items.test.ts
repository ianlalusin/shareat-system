import { describe, expect, it } from 'vitest';
import { routedItemIds } from '../../src/menu/routed-items';

describe('T-702: routedItemIds is the one definition of "has a kitchen"', () => {
  it('counts only routes to a listed ACTIVE station', () => {
    const routes = [
      { menuItemId: 'a', stationId: 's1' },
      { menuItemId: 'b', stationId: 'retired' },
      { menuItemId: 'c', stationId: 'other-store' },
    ];
    expect([...routedItemIds(['s1'], routes)]).toEqual(['a']);
    expect(routedItemIds([], routes).size).toBe(0);
  });
});
