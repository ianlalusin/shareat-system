import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-771 S1 - `viewingStoreId(requested, stores)` keeps its signature but never silently switches store:
 * no valid ?store= -> the top-bar store when it is in `stores`, else undefined. NO `stores[0]` fallback.
 */
const jar = vi.hoisted(() => ({ store: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'shareat_store' && jar.store !== undefined ? { name, value: jar.store } : undefined) }),
}));
beforeEach(() => {
  jar.store = undefined;
});

const stores = [{ id: 'a' }, { id: 'b' }];

describe('viewingStoreId', () => {
  it('cookie = X, `stores` lacks X -> undefined (today: stores[0])', async () => {
    const { viewingStoreId } = await import('../../src/lib/viewing-store');
    jar.store = 'x';
    expect(await viewingStoreId(undefined, stores)).toBeUndefined();
  });
  it('cookie = X, X in `stores` -> X', async () => {
    const { viewingStoreId } = await import('../../src/lib/viewing-store');
    jar.store = 'b';
    expect(await viewingStoreId(undefined, stores)).toBe('b');
  });
  it('?store= Y held -> Y, whatever the cookie says', async () => {
    const { viewingStoreId } = await import('../../src/lib/viewing-store');
    jar.store = 'a';
    expect(await viewingStoreId('b', stores)).toBe('b');
  });
  it('no cookie, one store -> that store', async () => {
    const { viewingStoreId } = await import('../../src/lib/viewing-store');
    expect(await viewingStoreId(undefined, [{ id: 'a' }])).toBe('a');
  });
});
