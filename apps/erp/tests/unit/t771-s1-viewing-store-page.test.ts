import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * T-771 S1 - the REAL `viewingStoreFor` / `viewingStoreIdFor` and the 3-argument `viewingStoreId`. Only the top bar's store list (`headerStoresFor`)
 * and the cookie jar are faked. A page whose own `stores` lacks the top-bar store gets one honest sentence, never another store (no `stores[0]` fallback).
 */
const jar = vi.hoisted(() => ({ store: undefined as string | undefined, header: [] as { id: string; name: string; isActive: boolean }[] }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'shareat_store' && jar.store !== undefined ? { name, value: jar.store } : undefined) }),
}));
vi.mock('../../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('../../src/lib/header-stores', () => ({ headerStoresFor: async () => jar.header }));
beforeEach(() => {
  jar.store = undefined;
  jar.header = [];
});

const actor = { personId: 'p', orgId: 'o' } as never;
const A = { id: 'a', name: 'Alpha Store', isActive: true };
const B = { id: 'b', name: 'Bravo Store', isActive: true };
const PICK = 'Pick another store in the top bar.';
const text = (node: unknown) => renderToStaticMarkup(node as never).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('viewingStoreFor / viewingStoreIdFor / viewingStoreId(requested, stores, headerStores)', () => {
  it('header [A,B], stores [B], no cookie: no store, and a refusal naming A with the pick line', async () => {
    const { viewingStoreFor, viewingStoreIdFor } = await import('../../src/lib/viewing-store-page');
    const { viewingStoreId } = await import('../../src/lib/viewing-store');
    jar.header = [A, B];
    expect(await viewingStoreId(undefined, [{ id: 'b' }], jar.header)).toBeUndefined();
    expect(await viewingStoreIdFor(actor, undefined, [{ id: 'b' }])).toBeUndefined();
    const v = await viewingStoreFor(actor, undefined, [{ id: 'b' }]);
    expect('refusal' in v).toBe(true);
    if ('refusal' in v) {
      const t = text(v.refusal);
      expect(t).toContain("You can't open this page at Alpha Store.");
      expect(t).toContain(PICK);
    }
  });
  it('header [A,B], stores [B], cookie B: B', async () => {
    const { viewingStoreFor } = await import('../../src/lib/viewing-store-page');
    jar.header = [A, B];
    jar.store = 'b';
    expect(await viewingStoreFor(actor, undefined, [{ id: 'b' }])).toEqual({ storeId: 'b' });
  });
  it('header [A] only, stores []: a refusal without the pick line', async () => {
    const { viewingStoreFor } = await import('../../src/lib/viewing-store-page');
    jar.header = [A];
    const v = await viewingStoreFor(actor, undefined, []);
    expect('refusal' in v).toBe(true);
    if ('refusal' in v) {
      const t = text(v.refusal);
      expect(t).toContain("You can't open this page at Alpha Store.");
      expect(t).not.toContain('Pick another store');
    }
  });
  it('?store=B held: B, whatever the top bar shows', async () => {
    const { viewingStoreFor } = await import('../../src/lib/viewing-store-page');
    jar.header = [A, B];
    jar.store = 'a';
    expect(await viewingStoreFor(actor, 'b', [{ id: 'b' }])).toEqual({ storeId: 'b' });
  });
});
