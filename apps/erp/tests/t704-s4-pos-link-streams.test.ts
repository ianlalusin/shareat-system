import { createElement, Suspense } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveAsyncTree } from './helpers/resolve-async-tree';

/**
 * T-704 S4 - `/settings/pos-link` paints from the database alone; the old POS and old ERP reads fill in after.
 * The three outbound readers (the old POS store list, a store's old-POS payment methods, the old ERP's channels) never settle here.
 * The page function must still resolve, and its tree must carry the saved link rows of both stores.
 * No database: the repositories are stubbed. Red on origin/main: the page awaited those readers, so it never resolved.
 */
const never = <T>() => new Promise<T>(() => undefined);

vi.mock('../src/lib/page-access', () => ({
  requirePageAccess: async () => ({ actor: { personId: 'p1', orgId: 'o1' }, refusal: null }),
}));
vi.mock('../src/lib/store-scope', async () => ({
  // T-771 S2: the page asks storeListScope; here it is the same gate as the mocked requirePageAccess, with no store narrowing.
  storeListScope: async (route: string) => {
    const { requirePageAccess } = await import('../src/lib/page-access');
    const r = await requirePageAccess(route);
    return r.refusal ? { refusal: r.refusal } : { actor: r.actor, stores: [{ id: 's1', name: 'Alpha', code: 'A' }, { id: 's2', name: 'Beta', code: 'B' }], all: true, storeId: undefined, storeIds: undefined };
  },
}));
vi.mock('../src/lib/flash', async (orig) => ({ ...(await orig<Record<string, unknown>>()), withFlash: async (sp: Promise<object>) => await sp }));
vi.mock('../src/app/expenses/lib', () => ({
  listStores: async () => [
    { id: 's1', name: 'Alpha', code: 'A' },
    { id: 's2', name: 'Beta', code: 'B' },
  ],
  withOrgPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock('../src/app/settings/sales-channels/lib', () => ({ channelsForStore: async () => [] }));
vi.mock('@shareat/auth', async (orig) => ({ ...(await orig<Record<string, unknown>>()), can: async () => true }));
vi.mock('@shareat/db', async (orig) => {
  const link = (storeId: string, posStoreId: string) => ({
    storeId,
    posStoreId,
    posStoreName: `POS ${posStoreId}`,
    salesChannelId: 'c1',
    posTaxType: 'vat_inclusive',
    v1ErpStoreId: `erp-${storeId}`,
    v1LastDay: null,
    unlinkedAt: null,
    unlinkedBy: null,
    unlinkReason: null,
  });
  return {
    ...(await orig<Record<string, unknown>>()),
    posV1Repo: {
      listLinks: async () => [link('s1', 'pos-1'), link('s2', 'pos-2')],
      countVerifiedFeedDays: async () => 0,
      unverifiedFeedDates: async () => [],
      listTendersByStore: async () => [],
      listPaymentOptions: async () => [],
      countTendersOfOption: async () => ({ active: 0, total: 0 }),
      listV1ErpChannelLinks: async () => [],
    },
    moneyAccountsRepo: { listMoneyAccounts: async () => [] },
    personsRepo: { getPersonById: async () => null },
  };
});
vi.mock('@shareat/domain', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchPosV1Stores: () => never(),
  fetchPosV1PaymentMethods: () => never(),
  liveV1ErpReader: () => ({ storeChannels: () => never() }),
}));

/** Every plain object or element reachable from a React tree, children and props alike. */
function walk(node: unknown, seen = new Set<unknown>(), out: unknown[] = []): unknown[] {
  if (node === null || typeof node !== 'object' || seen.has(node)) return out;
  seen.add(node);
  out.push(node);
  for (const v of Array.isArray(node) ? node : Object.values(node)) walk(v, seen, out);
  return out;
}

// Cold import of the page (db + domain) is slow; do it once, outside the 2 s race.
let Page: typeof import('../src/app/settings/pos-link/page').default;
beforeAll(async () => {
  Page = (await import('../src/app/settings/pos-link/page')).default;
}, 120_000);

describe('T-704 S4: pos-link page streams the old-system reads', () => {
  it('resolves with the saved link rows while every old-system read is still out', async () => {
    const tree = await Promise.race([
      Page({ searchParams: Promise.resolve({}) }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('page still waiting on an old-system read after 2 s')), 2000)),
    ]);
    const rows = walk(tree).filter((o) => (o as { storeId?: string }).storeId && (o as { link?: unknown }).link);
    const byStore = new Map(rows.map((r) => [(r as { storeId: string }).storeId, r as { storeName: string; link: { posStoreId: string } }]));
    expect([...byStore.keys()].sort()).toEqual(['s1', 's2']);
    expect(byStore.get('s1')).toMatchObject({ storeName: 'Alpha', link: { posStoreId: 'pos-1' } });
    expect(byStore.get('s2')).toMatchObject({ storeName: 'Beta', link: { posStoreId: 'pos-2' } });
  }, 15_000);

  it('the test helper renders async parts the way the server does once their reads arrive', async () => {
    const Part = async () => createElement('b', null, 'LOADED');
    const el = createElement('div', null, createElement(Suspense, { fallback: 'WAIT' }, createElement(Part)));
    expect(renderToStaticMarkup(el)).toBe('<div>WAIT</div>');
    expect(renderToStaticMarkup((await resolveAsyncTree(el)) as never)).toBe('<div><b>LOADED</b></div>');
  });
});
