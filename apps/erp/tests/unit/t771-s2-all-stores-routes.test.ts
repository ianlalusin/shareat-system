import { describe, expect, it } from 'vitest';
import { ALL_STORES_ROUTES, allStoresRouteFor, offersAllStores } from '../../src/lib/active-store';

/**
 * T-771 S2 - the five settings screens that show one row or card per store are all-stores routes, offered to every viewer with two or more stores
 * (not org-wide only). Fails today because none of the five is in ALL_STORES_ROUTES.
 */
const PATHS = ['/settings/face-clock', '/settings/tablets', '/settings/pos-link', '/settings/social', '/settings/ai-hub'];

describe('T-771 S2: the store tables offer All stores', () => {
  for (const path of PATHS) {
    it(`${path} is in ALL_STORES_ROUTES and is not orgWideOnly`, () => {
      const entry = ALL_STORES_ROUTES.find((r) => r.path === path);
      expect(entry, 'listed in ALL_STORES_ROUTES').toBeDefined();
      expect(entry?.orgWideOnly).toBeUndefined();
      expect(allStoresRouteFor(path)).toBeDefined();
    });
    it(`${path} offers All stores to a non-org-wide viewer with 2 stores, and not with 1`, () => {
      expect(offersAllStores(path, false, 2)).toBe(true);
      expect(offersAllStores(path, false, 1)).toBe(false);
    });
  }
});
