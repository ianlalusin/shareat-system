import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * W-15 - (1) LOBBY_TEST_IP_STANDIN is ignored in production; (2) the eight cookie-owned lobby routes are limited PER DEVICE (60 per 60_000 ms per device hash), never per
 * client address (C1: diners on one Wi-Fi or carrier NAT share an address and the wait screen polls every 10 s); the anonymous store route stays limited per address.
 * No database: @shareat/db is mocked to find no entry, so a request that passes its limiter ends in 404.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async (orig) => ({ ...(await orig<Record<string, unknown>>()), withLobbyPrincipal: async () => null }));

import { LOBBY_READ_LIMIT, LOBBY_READ_WINDOW_MS } from '@shareat/core/lobby-limits';
import * as handlers from '@/server/lobby/handlers';
import { resetLobbyReadLimiterForTests } from '@/server/lobby/rate-limit';
import { clientIp, resetStandInWarningForTests } from '@/server/lobby/secrets';

const COUNTER = 'Please check in at the counter.';
const ORIGIN = 'http://order.test';

describe('W15-1 LOBBY_TEST_IP_STANDIN', () => {
  const noHeader = new Request(`${ORIGIN}/x`);
  beforeEach(() => resetStandInWarningForTests());
  afterEach(() => vi.restoreAllMocks());

  it('production: the stand-in is ignored, the real header IP is used, one warning without the value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { NODE_ENV: 'production', LOBBY_TEST_IP_STANDIN: 'secret-standin-value' };
    expect(clientIp(new Request(`${ORIGIN}/x`, { headers: { 'x-real-ip': '203.0.113.9' } }), env)).toBe('203.0.113.9');
    expect(clientIp(noHeader, env)).toBeNull();
    expect(clientIp(noHeader, env)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('secret-standin-value');
  });

  it('production without the env: no warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(clientIp(noHeader, { NODE_ENV: 'production' })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('test env: the stand-in is used when there is no header; the header still wins', () => {
    const env = { NODE_ENV: 'test', LOBBY_TEST_IP_STANDIN: 'standin-ip' };
    expect(clientIp(noHeader, env)).toBe('standin-ip');
    expect(clientIp(new Request(`${ORIGIN}/x`, { headers: { 'x-real-ip': '198.51.100.4' } }), env)).toBe('198.51.100.4');
  });
});

const SECRET = 's'.repeat(32);
const ORG = '11111111-1111-4111-8111-111111111111';
/** A well-formed device cookie (43 chars of base64url) for device number n. */
const cookieOf = (n: number): string => `lobby_dev=${String(n).padStart(43, 'd')}`;

type Call = (ip: string, device: number | null) => Promise<Response>;
const headers = (ip: string, device: number | null, extra: Record<string, string> = {}): Record<string, string> => ({
  'x-real-ip': ip,
  ...(device === null ? {} : { cookie: cookieOf(device) }),
  ...extra,
});
const get = (path: string, h: (r: Request) => Promise<Response>): Call => (ip, device) => h(new Request(`${ORIGIN}${path}`, { method: 'GET', headers: headers(ip, device) }));
const post = (path: string, h: (r: Request) => Promise<Response>): Call => (ip, device) =>
  h(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: headers(ip, device, { 'content-type': 'application/json' }), body: '{"storeCode":"A"}' }));

const ROUTES: Array<[string, Call]> = [
  ['GET /api/lobby/me', get('/api/lobby/me?s=A', handlers.handleMe)],
  ['POST /api/lobby/cancel', post('/api/lobby/cancel', handlers.handleCancel)],
  ['POST /api/lobby/birthday', post('/api/lobby/birthday', handlers.handleBirthdayRequest)],
  ['GET /api/lobby/birthday', get('/api/lobby/birthday?s=A', handlers.handleBirthdayRead)],
  ['POST /api/lobby/birthday/cancel', post('/api/lobby/birthday/cancel', handlers.handleBirthdayCancel)],
  ['POST /api/lobby/discount', post('/api/lobby/discount', handlers.handleClaimSubmit)],
  ['GET /api/lobby/discount', get('/api/lobby/discount?s=A', handlers.handleClaimRead)],
  ['POST /api/lobby/discount/cancel', post('/api/lobby/discount/cancel', handlers.handleClaimCancel)],
];

describe('W15-2 the cookie-owned lobby routes are limited per device, not per address', () => {
  beforeEach(() => {
    resetLobbyReadLimiterForTests();
    process.env.LOBBY_HASH_SECRET = SECRET;
    process.env.LOBBY_ORG_ID = ORG;
  });
  afterEach(() => {
    delete process.env.LOBBY_HASH_SECRET;
    delete process.env.LOBBY_ORG_ID;
  });

  it('the limit is the shared constant, 60 per minute', () => {
    expect(LOBBY_READ_LIMIT).toBe(60);
    expect(LOBBY_READ_WINDOW_MS).toBe(60_000);
  });

  it.each(ROUTES)('%s: one device gets 60 in a minute, the 61st is 429 with the counter sentence; another device on the same address is unaffected', async (_n, call) => {
    for (let i = 1; i <= 60; i++) expect((await call('203.0.113.50', 1)).status, `request ${i}`).toBe(404);
    const over = await call('203.0.113.50', 1);
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ ok: false, error: COUNTER });
    expect((await call('203.0.113.50', 2)).status, 'a second device behind the same address').toBe(404);
  });

  it('C1: 11 devices behind ONE address each poll /me 6 times in a minute (66 calls from one address): no 429', async () => {
    const me = ROUTES[0]![1];
    for (let round = 1; round <= 6; round++) {
      for (let device = 1; device <= 11; device++) expect((await me('198.51.100.7', device)).status, `device ${device} poll ${round}`).toBe(404);
    }
  });

  it('one device making 61 /me calls in a minute gets a 429 with the counter sentence on the 61st only', async () => {
    const me = ROUTES[0]![1];
    for (let i = 1; i <= 60; i++) expect((await me('198.51.100.8', 7)).status).not.toBe(429);
    const r = await me('198.51.100.8', 7);
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ ok: false, error: COUNTER });
  });

  it('a request with no cookie is 401 and never consumes a device bucket or an address bucket', async () => {
    const me = ROUTES[0]![1];
    for (let i = 0; i < 100; i++) expect((await me('198.51.100.9', null)).status).toBe(401);
    expect((await me('198.51.100.9', 3)).status).toBe(404);
    const store = (ip: string) => handlers.handleStore(new Request(`${ORIGIN}/api/lobby/store?s=A`, { headers: { 'x-real-ip': ip } }));
    expect((await store('198.51.100.9')).status, 'the address bucket is untouched').not.toBe(429);
  });

  it('a device bucket and an address bucket never share counts', async () => {
    const store = (ip: string) => handlers.handleStore(new Request(`${ORIGIN}/api/lobby/store?s=A`, { headers: { 'x-real-ip': ip } }));
    const me = ROUTES[0]![1];
    for (let i = 1; i <= 60; i++) await store('198.51.100.10');
    expect((await store('198.51.100.10')).status).toBe(429);
    expect((await me('198.51.100.10', 4)).status, 'cookie route from the exhausted address still works').toBe(404);
    for (let i = 1; i <= 60; i++) await me('198.51.100.11', 5);
    expect((await me('198.51.100.11', 5)).status).toBe(429);
    expect((await store('198.51.100.11')).status, 'store route from the exhausted device address still works').not.toBe(429);
  });

  it('the anonymous store route is still limited per address: 60 pass, the 61st is 429 with the counter sentence', async () => {
    const store = (ip: string) => handlers.handleStore(new Request(`${ORIGIN}/api/lobby/store?s=A`, { headers: { 'x-real-ip': ip } }));
    for (let i = 1; i <= 60; i++) expect((await store('203.0.113.60')).status, `request ${i}`).not.toBe(429);
    const over = await store('203.0.113.60');
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ ok: false, error: COUNTER });
    expect((await store('203.0.113.61')).status, 'another address is unaffected').not.toBe(429);
  });
});
