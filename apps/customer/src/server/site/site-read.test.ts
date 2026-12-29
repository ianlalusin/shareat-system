import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  RefusalError: class extends Error {
    constructor(message: string, readonly userMessage: string) {
      super(message);
    }
  },
  listSiteStores: vi.fn(),
  loadSiteMenuSource: vi.fn(),
  signSiteMenuPhoto: vi.fn(),
  siteShopMenuAt: vi.fn(),
  sitePackagesFeedOf: vi.fn(),
  priceQuoteFromShopMenu: vi.fn(),
  getLiveStoreByRef: vi.fn(),
}));

vi.mock('@shareat/db', () => ({
  withSitePrincipal: vi.fn(async (_orgId: string, ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({ ctx })),
  siteRepo: {
    getLiveStoreByRef: mocks.getLiveStoreByRef,
  },
}));

vi.mock('@shareat/domain', () => ({
  RefusalError: mocks.RefusalError,
  isStoreLiveOnDate: () => true,
  siteStoreCoords: () => null,
  listSiteStores: mocks.listSiteStores,
  loadSiteMenuSource: mocks.loadSiteMenuSource,
  signSiteMenuPhoto: mocks.signSiteMenuPhoto,
  siteShopMenuAt: mocks.siteShopMenuAt,
  sitePackagesFeedOf: mocks.sitePackagesFeedOf,
  priceQuoteFromShopMenu: mocks.priceQuoteFromShopMenu,
}));

import { SITE_PHOTO_LIMIT, SITE_QUOTE_LIMIT, SITE_READ_LIMIT } from '@shareat/core/site-limits';
import { handleSitePreflight, siteCorsHeaders } from './cors';
import { handleSiteMenu, handleSiteMenuPhoto, handleSitePackages, handleSiteQuote, handleSiteStores } from './handlers';
import { siteMenuCacheTestControl } from './menu-cache';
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
  siteMenuCacheTestControl.reset();
  process.env.LOBBY_ORG_ID = ORG_ID;
  process.env.SITE_ALLOWED_ORIGINS = 'https://shareat.net, https://www.shareat.net';
  mocks.listSiteStores.mockResolvedValue([{ storeId: STORE_ID, code: 'LIPA', name: 'Lipa', openNow: true }]);
  mocks.getLiveStoreByRef.mockResolvedValue(LIVE_STORE);
  mocks.loadSiteMenuSource.mockResolvedValue({ projected: {}, marks: [], photos: new Map(), walletEnabled: false });
  mocks.signSiteMenuPhoto.mockResolvedValue({ url: 'https://files.example/signed-photo', expiresInSeconds: 120 });
  mocks.siteShopMenuAt.mockImplementation(async (_store: unknown, _at: Date, load: () => Promise<unknown>) => {
    await load();
    return {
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
    };
  });
  mocks.sitePackagesFeedOf.mockReturnValue({
    ok: true,
    storeId: STORE_ID,
    storeCode: 'LIPA',
    storeName: 'Lipa',
    currency: 'PHP',
    packages: [],
  });
  mocks.priceQuoteFromShopMenu.mockReturnValue({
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

  it('menu-photo redirects on hit, answers plain 404 on miss, and uses its own photo rate limit', async () => {
    const ok = await handleSiteMenuPhoto(mkReq(`https://order.shareat.net/api/site/menu-photo?store=LIPA&item=${STORE_ID}`, { ip: '203.0.113.80' }));
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toBe('https://files.example/signed-photo');
    expect(ok.headers.get('cache-control')).toBe('private, max-age=110');

    mocks.signSiteMenuPhoto.mockResolvedValueOnce(null);
    const miss = await handleSiteMenuPhoto(mkReq(`https://order.shareat.net/api/site/menu-photo?store=LIPA&item=${STORE_ID}`, { ip: '203.0.113.80' }));
    expect(miss.status).toBe(404);
    expect(await miss.text()).toBe('');

    const bad = await handleSiteMenuPhoto(mkReq('https://order.shareat.net/api/site/menu-photo?store=LIPA', { ip: '203.0.113.80' }));
    expect(bad.status).toBe(404);

    // Exhaust SITE_READ_LIMIT on the same IP — photo route is unaffected because it has its own higher limit.
    for (let i = 0; i < SITE_READ_LIMIT + 1; i++) {
      await handleSiteStores(mkReq('https://order.shareat.net/api/site/stores', { ip: '203.0.113.81' }));
    }
    const stillOk = await handleSiteMenuPhoto(mkReq(`https://order.shareat.net/api/site/menu-photo?store=LIPA&item=${STORE_ID}`, { ip: '203.0.113.81' }));
    expect(stillOk.status).toBe(302);

    // Photo limit itself triggers 429 after SITE_PHOTO_LIMIT.
    expect(SITE_PHOTO_LIMIT).toBeGreaterThan(SITE_READ_LIMIT);
    for (let i = 0; i < SITE_PHOTO_LIMIT; i++) {
      const r = await handleSiteMenuPhoto(mkReq(`https://order.shareat.net/api/site/menu-photo?store=LIPA&item=${STORE_ID}`, { ip: '203.0.113.82' }));
      expect(r.status).toBe(302);
    }
    const blocked = await handleSiteMenuPhoto(mkReq(`https://order.shareat.net/api/site/menu-photo?store=LIPA&item=${STORE_ID}`, { ip: '203.0.113.82' }));
    expect(blocked.status).toBe(429);
  });
});

describe('T-778 WO-3 — bound store, reuse, and bad input', () => {
  const GET_MENU = 'https://order.shareat.net/api/site/menu?store=LIPA';
  const quoteBody = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ store: 'LIPA', fulfilment: 'pickup', lines: [{ menuItemId: 'i', variantId: 'v', quantity: 1 }], ...over });
  const postQuote = (body: string) =>
    handleSiteQuote(mkReq('https://order.shareat.net/api/site/quote', { method: 'POST', ip: '203.0.113.90', body }));

  it.each([
    ['menu', () => handleSiteMenu(mkReq(GET_MENU))],
    ['packages', () => handleSitePackages(mkReq('https://order.shareat.net/api/site/packages?store=LIPA'))],
    ['quote', () => postQuote(quoteBody())],
  ])('%s loads under the principal of the store it resolved', async (_name, call) => {
    expect((await call()).status).toBe(200);
    expect(mocks.loadSiteMenuSource.mock.calls).toEqual([[{ ctx: { storeId: STORE_ID } }, ORG_ID, STORE_ID]]);
  });

  it('reuses a loaded menu for 10 seconds, then loads again; a failed load is not kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      mocks.loadSiteMenuSource.mockRejectedValueOnce(new Error('db down'));
      expect((await handleSiteMenu(mkReq(GET_MENU))).status).toBe(500);
      await handleSiteMenu(mkReq(GET_MENU));
      await handleSitePackages(mkReq('https://order.shareat.net/api/site/packages?store=LIPA'));
      await postQuote(quoteBody());
      expect(mocks.loadSiteMenuSource).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(10_001);
      await handleSiteMenu(mkReq(GET_MENU));
      expect(mocks.loadSiteMenuSource).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused quote is a 422 with its sentence', async () => {
    mocks.priceQuoteFromShopMenu.mockImplementationOnce(() => {
      throw new mocks.RefusalError('closed', 'Lipa is closed for online orders right now.');
    });
    const res = await postQuote(quoteBody());
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe('Lipa is closed for online orders right now.');
  });

  it.each(['%00', 'LIPA%00', 'LI%1FPA'])('a store code with a control character (%s) is a plain 400', async (code) => {
    const res = await handleSiteMenu(mkReq(`https://order.shareat.net/api/site/menu?store=${code}`));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Please check your order details and try again.');
    expect(mocks.getLiveStoreByRef).not.toHaveBeenCalled();
  });

  it.each([
    { fulfilment: { toString: 1, valueOf: 1 } },
    { fulfilment: null },
    { store: 5 },
    { store: null, storeId: 'LIPA' },
    { storeId: {} },
    { store: 'LI\u0000PA' },
    { geoLat: '13.9' },
    { geoLng: {} },
    { lines: {} },
    { lines: [null] },
    { lines: [{ menuItemId: 'i', variantId: 'v', quantity: '1' }] },
    { lines: [{ menuItemId: 'i', variantId: 'v', quantity: 1, optionValueIds: null }] },
  ])('quote with a wrong-typed field %j is a plain 400', async (over) => {
    const res = await postQuote(quoteBody(over));
    expect(res.status).toBe(400);
    expect(mocks.priceQuoteFromShopMenu).not.toHaveBeenCalled();
  });
});
