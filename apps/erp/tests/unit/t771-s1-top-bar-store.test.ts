import { describe, expect, it } from 'vitest';

/**
 * T-771 S1 - ONE top-bar store. `topBarStoreId(cookieValue, headerStores)` = the remembered single store when it is in `headerStores`,
 * else the first ACTIVE store, else the first. Pure. Fails today because `topBarStoreId` is not exported from lib/active-store.
 */
const A = { id: 'a', name: 'Alpha', isActive: true };
const B = { id: 'b', name: 'Bravo', isActive: true };
const CLOSED = { id: 'c0', name: 'Aaa Closed', isActive: false };

async function topBarStoreId(cookie: string | undefined, stores: readonly { id: string; isActive: boolean }[]): Promise<string | undefined> {
  const mod = (await import('../../src/lib/active-store')) as unknown as { topBarStoreId: (c: string | undefined, s: typeof stores) => string | undefined };
  return mod.topBarStoreId(cookie, stores);
}

describe('topBarStoreId', () => {
  it('keeps the cookie store when it is in the list', async () => {
    expect(await topBarStoreId('b', [A, B])).toBe('b');
  });
  it('ignores a cookie naming a store that is not in the list', async () => {
    expect(await topBarStoreId('zzz', [A, B])).toBe('a');
  });
  it('all:<id> gives <id> when held', async () => {
    expect(await topBarStoreId('all:b', [A, B])).toBe('b');
  });
  it('all:<id> naming a store not held falls to the first active', async () => {
    expect(await topBarStoreId('all:zzz', [A, B])).toBe('a');
  });
  it('no cookie gives the first ACTIVE store (a closed store sorting first is skipped)', async () => {
    expect(await topBarStoreId(undefined, [CLOSED, A, B])).toBe('a');
  });
  it('only closed stores: the first', async () => {
    expect(await topBarStoreId(undefined, [CLOSED])).toBe('c0');
  });
  it('an empty list gives undefined', async () => {
    expect(await topBarStoreId('a', [])).toBeUndefined();
  });
});
