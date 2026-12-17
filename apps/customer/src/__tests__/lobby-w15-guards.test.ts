import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * W-15 - (1) LOBBY_TEST_IP_STANDIN is ignored in production; (2) every diner lobby route shares the one read limiter (60 per 60_000 ms per client address).
 * No database: the limiter answers before any config or query runs, so a request that passes the limiter ends in some other status (here 503, no config).
 */
vi.mock('server-only', () => ({}));

import { LOBBY_READ_LIMIT } from '@shareat/core/lobby-limits';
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

type Call = (ip: string) => Promise<Response>;
const get = (path: string, h: (r: Request) => Promise<Response>): Call => (ip) => h(new Request(`${ORIGIN}${path}`, { method: 'GET', headers: { 'x-real-ip': ip } }));
const post = (path: string, h: (r: Request) => Promise<Response>): Call => (ip) =>
  h(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'x-real-ip': ip, 'content-type': 'application/json' }, body: '{}' }));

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

describe('W15-2 the other lobby routes use the shared read limiter', () => {
  beforeEach(() => {
    resetLobbyReadLimiterForTests();
    delete process.env.LOBBY_HASH_SECRET;
    delete process.env.LOBBY_ORG_ID;
  });

  it('the limit is the shared constant, 60', () => expect(LOBBY_READ_LIMIT).toBe(60));

  it.each(ROUTES)('%s: first 60 in a minute pass the limiter, the 61st is 429 with the counter sentence', async (_n, call) => {
    for (let i = 1; i <= 60; i++) expect((await call('203.0.113.50')).status, `request ${i}`).not.toBe(429);
    const over = await call('203.0.113.50');
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ ok: false, error: COUNTER });
    expect((await call('203.0.113.51')).status, 'another address is unaffected').not.toBe(429);
  });
});
