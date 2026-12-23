import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  listSiteStores: vi.fn(),
  loadSiteShopMenu: vi.fn(),
  loadSitePackagesFeed: vi.fn(),
  quoteSiteOrder: vi.fn(),
  getLiveStoreByRef: vi.fn(),
}));

vi.mock('@shareat/db', () => ({
  withSitePrincipal: vi.fn(async (_orgId: string, _ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({})),
  siteRepo: {
    getLiveStoreByRef: mocks.getLiveStoreByRef,
  },
}));

vi.mock('@shareat/domain', () => ({
  isStoreLiveOnDate: () => true,
  listSiteStores: mocks.listSiteStores,
  loadSiteShopMenu: mocks.loadSiteShopMenu,
  loadSitePackagesFeed: mocks.loadSitePackagesFeed,
  quoteSiteOrder: mocks.quoteSiteOrder,
}));

import { SITE_QUOTE_LIMIT, SITE_READ_LIMIT } from '@shareat/core/site-limits';
import { handleSitePreflight, siteCorsHeaders } from './cors';
import { handleSiteMenu, handleSitePackages, handleSiteQuote, handleSiteStores } from './handlers';
import { siteRateLimitTestControl } from './rate-limit';

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STORE_ID = '11111111-1111-4111-8111-111111111111';

const LIVE_STORE = {
  storeId: STORE_ID,
  code: 'LIPA',
  name: 'Lipa',
  timezone: 'Asia/Manila',
  liveFrom: '2026-01-01',
  openMode: 'open' as const,
  opensAt: '10:00:00',
  closesAt: '22:00:00',
  pickupOn: true,
  deliveryOn: true,
  deliveryFee: '50.00',
  deliveryRadiusKm: null,
  minOrder: null,
  prepMinutes: 30,
  lat: null,
  lng: null,
  contactPhone: '09171234567',
  serviceNote: null,
  hasSettings: true,
};

function mkReq(url: string, opts: { method?: string; ip?: string; origin?: string; body?: string; xff?: string } = {}): Request {
  const headers = new Headers();
  if (opts.ip) headers.set('x-real-ip', opts.ip);
  if (opts.xff) headers.set('x-forwarded-for', opts.xff);
  if (opts.origin) headers.set('origin', opts.origin);
  if (opts.body !== undefined) headers.set('content-type', 'application/json');
  return new Request(url, { method: opts.method ?? 'GET', headers, body: opts.body });
}

const origEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  siteRateLimitTestControl.reset();
  process.env.LOBBY_ORG_ID = ORG_ID;
  process.env.SITE_ALLOWED_ORIGINS = 'https://shareat.net, https://www.shareat.net';
  mocks.listSiteStores.mockResolvedValue([{ storeId: STORE_ID, code: 'LIPA', name: 'Lipa', openNow: true }]);
  mocks.getLiveStoreByRef.mockResolvedValue(LIVE_STORE);
  mocks.loadSiteShopMenu.mockResolvedValue({
    ok: true,
    open: true,
    storeId: STORE_ID,
    storeCode: 'LIPA',
    storeName: 'Lipa',
    currency: 'PHP',
    hash: 'h1',
    categories: [],
    items: [],
    config: { pickupEnabled: true, deliveryEnabled: true, deliveryFee: '50.00', deliveryRadiusKm: null, minOrder: null, prepEtaMinutes: 30, contactPhone: null, serviceAreaNote: '' },
  });
  mocks.loadSitePackagesFeed.mockResolvedValue({
    ok: true,
    storeId: STORE_ID,
    storeCode: 'LIPA',
    storeName: 'Lipa',
    currency: 'PHP',
    packages: [],
  });
  mocks.quoteSiteOrder.mockResolvedValue({
    ok: true,
    storeId: STORE_ID,
    storeCode: 'LIPA',
    storeName: 'Lipa',
    fulfilment: 'pickup',
    currency: 'PHP',
    lines: [],
    subtotal: '215.00',
    deliveryFee: '0.00',
    total: '215.00',
    prepEtaMinutes: 30,
    distanceKm: null,
  });
});

afterEach(() => {
  process.env.LOBBY_ORG_ID = origEnv.LOBBY_ORG_ID;
  process.env.SITE_ALLOWED_ORIGINS = origEnv.SITE_ALLOWED_ORIGINS;
});

describe('T-778 WO-3 — cross-origin (CORS) helper', () => {
  it('allows an exact listed origin on reply and preflight, never emits *, and sets no credentials header', () => {
    const req = mkReq('https://order.shareat.net/api/site/stores', { origin: 'https://shareat.net' });
    const h = siteCorsHeaders(req, 'GET, OPTIONS');
    expect(h['access-control-allow-origin']).toBe('https://shareat.net');
    expect(h['access-control-allow-credentials']).toBeUndefined();
    expect(h.vary).toBe('Origin');

    const pre = handleSitePreflight(req, 'GET, OPTIONS');
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://shareat.net');
    expect(pre.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('rejects unlisted origin, empty SITE_ALLOWED_ORIGINS, and refuses wildcard * even if configured', () => {
    const evil = mkReq('https://order.shareat.net/api/site/stores', { origin: 'https://evil.example' });
    expect(siteCorsHeaders(evil, 'GET, OPTIONS')['access-control-allow-origin']).toBeUndefined();
    const preEvil = handleSitePreflight(evil, 'GET, OPTIONS');
    expect(preEvil.status).toBe(403);
    expect(preEvil.headers.get('access-control-allow-origin')).toBeNull();

    // Empty env allows nothing
    const emptyEnv = { SITE_ALLOWED_ORIGINS: '' };
    const goodOrigin = mkReq('https://order.shareat.net/api/site/stores', { origin: 'https://shareat.net' });
    expect(siteCorsHeaders(goodOrigin, 'GET, OPTIONS', emptyEnv)['access-control-allow-origin']).toBeUndefined();
    expect(handleSitePreflight(goodOrigin, 'GET, OPTIONS', emptyEnv).status).toBe(403);

    // Wildcard '*' in env is ignored (never allowed)
    const wildEnv = { SITE_ALLOWED_ORIGINS: '*' };
    expect(siteCorsHeaders(goodOrigin, 'GET, OPTIONS', wildEnv)['access-control-allow-origin']).toBeUndefined();
    expect(handleSitePreflight(goodOrigin, 'GET, OPTIONS', wildEnv).status).toBe(403);
  });
});

describe('T-778 WO-3 — rate limits (per address bucket, independent across addresses) and body cap', () => {
  it('returns 429 after SITE_READ_LIMIT for address A while address B still gets 200 (and ignores x-forwarded-for)', async () => {
    for (let i = 0; i < SITE_READ_LIMIT; i++) {
      const r = await handleSiteStores(mkReq('https://order.shareat.net/api/site/stores', { ip: '203.0.113.10', origin: 'https://shareat.net' }));
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('set-cookie')).toBeNull();
      expect(r.headers.get('access-control-allow-origin')).toBe('https://shareat.net');
    }

    // 61st request from address A -> 429 (even if x-forwarded-for is forged to another IP!)
    const blocked = await handleSiteStores(
      mkReq('https://order.shareat.net/api/site/stores', { ip: '203.0.113.10', xff: '198.51.100.99' }),
    );
    expect(blocked.status).toBe(429);

    // Address B is completely independent -> still 200
    const other = await handleSiteStores(mkReq('https://order.shareat.net/api/site/stores', { ip: '198.51.100.22' }));
    expect(other.status).toBe(200);
  });

  it('quote route enforces SITE_QUOTE_LIMIT per address bucket and 16 KB body cap (413)', async () => {
    const validBody = JSON.stringify({
      store: 'LIPA',
      fulfilment: 'pickup',
      lines: [{ menuItemId: 'item-1', variantId: 'var-1', quantity: 1 }],
    });

    // Oversized body (> 16 KB) -> 413
    const huge = await handleSiteQuote(
      mkReq('https://order.shareat.net/api/site/quote', {
        method: 'POST',
        ip: '203.0.113.50',
        body: JSON.stringify({ pad: 'x'.repeat(20_000) }),
      }),
    );
    expect(huge.status).toBe(413);

    // Exhaust quote limit on address C
    for (let i = 0; i < SITE_QUOTE_LIMIT; i++) {
      const r = await handleSiteQuote(mkReq('https://order.shareat.net/api/site/quote', { method: 'POST', ip: '203.0.113.60', body: validBody }));
      expect(r.status).toBe(200);
    }
    const blocked = await handleSiteQuote(mkReq('https://order.shareat.net/api/site/quote', { method: 'POST', ip: '203.0.113.60', body: validBody }));
    expect(blocked.status).toBe(429);

    // Address D is unaffected
    const other = await handleSiteQuote(mkReq('https://order.shareat.net/api/site/quote', { method: 'POST', ip: '203.0.113.61', body: validBody }));
    expect(other.status).toBe(200);
  });

  it('menu and packages routes resolve store and answer cookie-free no-store JSON', async () => {
    const menuRes = await handleSiteMenu(mkReq('https://order.shareat.net/api/site/menu?store=LIPA', { ip: '203.0.113.70' }));
    expect(menuRes.status).toBe(200);
    expect(menuRes.headers.get('cache-control')).toBe('no-store');
    expect(menuRes.headers.get('set-cookie')).toBeNull();

    const pkgRes = await handleSitePackages(mkReq('https://order.shareat.net/api/site/packages?store=LIPA', { ip: '203.0.113.70' }));
    expect(pkgRes.status).toBe(200);
    expect(pkgRes.headers.get('cache-control')).toBe('no-store');
  });
});
