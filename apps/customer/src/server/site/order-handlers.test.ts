import { inspect } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  RefusalError: class extends Error {
    constructor(message: string, readonly userMessage: string, readonly status?: number) {
      super(message);
    }
  },
  placeSiteOrder: vi.fn(),
  getSiteOrderStatus: vi.fn(),
  listMySiteOrders: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@shareat/db', () => ({ withSitePrincipal: vi.fn(), siteRepo: {}, RefusalError: mocks.RefusalError }));
vi.mock('@shareat/core/logger', () => ({ logger: { error: mocks.error, warn: mocks.error, info: mocks.error, debug: mocks.error } }));
vi.mock('@shareat/domain', () => ({
  RefusalError: mocks.RefusalError,
  placeSiteOrder: mocks.placeSiteOrder,
  getSiteOrderStatus: mocks.getSiteOrderStatus,
  listMySiteOrders: mocks.listMySiteOrders,
}));

import * as orderRoute from '../../app/api/site/order/route';
import * as statusRoute from '../../app/api/site/order-status/route';
import * as mineRoute from '../../app/api/site/my-orders/route';
import { siteRateLimitTestControl } from './rate-limit';

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET = 'handler-test-secret-of-thirty-two-chars';
const UNAVAILABLE = 'Online ordering is temporarily unavailable. Please try again later.';

const ROUTES = [
  ['order', orderRoute, mocks.placeSiteOrder],
  ['order-status', statusRoute, mocks.getSiteOrderStatus],
  ['my-orders', mineRoute, mocks.listMySiteOrders],
] as const;

const BODY = {
  checkoutToken: 'the-checkout-token', sessionToken: 'the-session-token', token: 'the-order-token', orderId: 'o-1', store: 'LIPA',
  name: 'Secret Name', phone: '09171234567', email: 'secret@example.com', fulfilment: 'delivery', address: 'Secret Street', payMethod: 'cod',
  lines: [{ menuItemId: 'm', variantId: 'v', quantity: 1, unitPrice: '1.00' }], total: 215,
};

function post(body: unknown, ip = '203.0.113.7', origin = 'https://shareat.net'): Request {
  return new Request('https://order.example/api/site/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip, origin },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const read = async (res: Response) => ({ status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> });

beforeEach(() => {
  vi.clearAllMocks();
  siteRateLimitTestControl.reset();
  process.env.LOBBY_ORG_ID = ORG_ID;
  process.env.SITE_CHECKOUT_TOKEN_SECRET = SECRET;
  process.env.SITE_ALLOWED_ORIGINS = 'https://shareat.net';
  mocks.placeSiteOrder.mockResolvedValue({ kind: 'placed', orderId: 'o-1', publicToken: 'pt', status: 'placed', total: '215.00', sessionToken: null });
  mocks.getSiteOrderStatus.mockResolvedValue({ ok: true, status: 'placed' });
  mocks.listMySiteOrders.mockResolvedValue({ ok: true, orders: [] });
});

describe.each(ROUTES)('POST /api/site/%s', (_name, route, domain) => {
  it('is POST only, cross-origin for listed sites, never cached', async () => {
    expect('GET' in route).toBe(false);
    const res = await read(await route.POST(post(BODY)));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBe('https://shareat.net');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(route.OPTIONS(new Request('https://order.example/x', { method: 'OPTIONS', headers: { origin: 'https://other.example' } })).status).toBe(403);
  });

  it('answers 503 without a secret of 32 characters and calls nothing', async () => {
    for (const secret of [undefined, 'x'.repeat(31)]) {
      if (secret === undefined) delete process.env.SITE_CHECKOUT_TOKEN_SECRET;
      else process.env.SITE_CHECKOUT_TOKEN_SECRET = secret;
      expect(await read(await route.POST(post(BODY)))).toMatchObject({ status: 503, body: { error: UNAVAILABLE } });
    }
    expect(domain).not.toHaveBeenCalled();
  });

  it('refuses a broken or too large body', async () => {
    expect((await route.POST(post('{'))).status).toBe(400);
    expect((await route.POST(post({ ...BODY, pad: 'x'.repeat(20_000) }))).status).toBe(413);
    expect(domain).not.toHaveBeenCalled();
  });

  it('passes a refusal through with its status, and logs nothing of the request when something else fails', async () => {
    domain.mockRejectedValueOnce(new mocks.RefusalError('no', 'Order not found.', 404));
    expect(await read(await route.POST(post(BODY)))).toMatchObject({ status: 404, body: { ok: false, error: 'Order not found.' } });
    const boom = Object.assign(new Error(`insert failed, params: ${Object.values(BODY).join(',')}`), { code: '23514' });
    domain.mockRejectedValueOnce(boom);
    const res = await read(await route.POST(post(BODY)));
    expect(res.status).toBe(500);
    const text = inspect([mocks.error.mock.calls, res.body], { depth: 8, breakLength: Infinity });
    expect(mocks.error).toHaveBeenCalled();
    for (const secret of ['09171234567', 'Secret', 'secret@', 'the-checkout-token', 'the-session-token', 'the-order-token']) expect(text).not.toContain(secret);
  });
});

describe('order', () => {
  it('hands the domain the typed fields, never a page price, and the secret of this request', async () => {
    const res = await read(await orderRoute.POST(post(BODY)));
    expect(res.body).toEqual({ ok: true, orderId: 'o-1', publicToken: 'pt', status: 'placed', total: '215.00', sessionToken: null });
    expect(mocks.placeSiteOrder.mock.calls[0]![0]).toMatchObject({
      orgId: ORG_ID, secret: SECRET, checkoutToken: 'the-checkout-token', store: 'LIPA', shownTotal: '215.00', geoLat: null, notes: '',
      lines: [{ menuItemId: 'm', variantId: 'v', quantity: 1 }],
    });
    expect(mocks.placeSiteOrder.mock.calls[0]![0].lines[0]).not.toHaveProperty('unitPrice');
  });

  it('sends a numeric total to two places and leaves text as it is', async () => {
    for (const total of [99.30000000000001, '99.3']) await orderRoute.POST(post({ ...BODY, total }));
    expect(mocks.placeSiteOrder.mock.calls.map((c) => c[0].shownTotal)).toEqual(['99.30', '99.3']);
  });

  it('answers 409 with the new quote when the price changed', async () => {
    mocks.placeSiteOrder.mockResolvedValueOnce({ kind: 'price_changed', quote: { total: '230.00' } });
    expect(await read(await orderRoute.POST(post(BODY)))).toMatchObject({
      status: 409,
      body: { ok: false, error: 'Prices changed. Please check your new total.', quote: { total: '230.00' } },
    });
  });

  it('refuses wrong types', async () => {
    for (const bad of [{ name: 5 }, { lines: 'x' }, { geoLat: 'a' }, { total: {} }, { store: '' }]) {
      expect((await orderRoute.POST(post({ ...BODY, ...bad }))).status, JSON.stringify(bad)).toBe(400);
    }
    expect(mocks.placeSiteOrder).not.toHaveBeenCalled();
  });

  it('lets one address write the configured number of orders per ten minutes, and another address is not affected', async () => {
    let now = Date.now();
    siteRateLimitTestControl.reset(() => now);
    mocks.placeSiteOrder.mockImplementation(async (input: { admitAddress: (n: number) => boolean }) => {
      if (!input.admitAddress(5)) throw new mocks.RefusalError('limit', 'Too many orders.', 429);
      return { kind: 'placed', orderId: 'o', publicToken: 'p', status: 'placed', total: '1.00', sessionToken: null };
    });
    const statuses = async (ip: string, n: number) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await orderRoute.POST(post(BODY, ip))).status);
      return out;
    };
    expect(await statuses('203.0.113.7', 6)).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await statuses('203.0.113.8', 1)).toEqual([200]);
    now += 9 * 60_000;
    expect(await statuses('203.0.113.7', 1)).toEqual([429]);
    now += 60_000;
    expect(await statuses('203.0.113.7', 1)).toEqual([200]);
  });
});
