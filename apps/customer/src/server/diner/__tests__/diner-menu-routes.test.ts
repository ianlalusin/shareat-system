import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-722 - the diner menu routes (handlers called with a Request; the domain and the transaction are stubbed: the rules themselves are tested on PostgreSQL in
 * packages/domain/tests/integration/t722-diner-live-menu.test.ts). Pinned here: the session cookie is required, the 503s when the environment is missing, a refusal is one plain
 * sentence, the photo address is the app's own route (never a storage link), a photo that is not allowed is ONE uniform 404, and nothing is cached.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async () => ({ ...(await vi.importActual<object>('@shareat/db')), withDinerPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
const loadMenu = vi.fn();
const loadHash = vi.fn();
const signPhoto = vi.fn();
vi.mock('@shareat/domain', async () => {
  const real = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  return { ...real, loadDinerMenu: (...a: unknown[]) => loadMenu(...a), loadDinerMenuHash: (...a: unknown[]) => loadHash(...a), signDinerMenuPhoto: (...a: unknown[]) => signPhoto(...a) };
});

import { dinerRefusal } from '@shareat/domain';
import { sessionSetCookie } from '@/server/diner/cookies';
import { handleMenu, handleMenuHash, handleMenuPhoto, MENU_HASH_LIMIT, MENU_HASH_WINDOW_MS, photoPath } from '@/server/diner/menu-handlers';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const SESSION = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';

const passCookie = (over: { exp?: number; participant?: string } = {}): string => {
  const set = sessionSetCookie({ sessionId: SESSION, participantId: over.participant ?? 'p1', version: 1, exp: over.exp ?? Math.floor(Date.now() / 1000) + 3600 }, SECRET, Math.floor(Date.now() / 1000));
  return set.split(';')[0]!;
};
const get = (path: string, o: { cookie?: string | null; ip?: string | null } = {}): Request =>
  new Request(`http://x.test${path}`, { method: 'GET', headers: { ...(o.ip === null ? {} : { 'x-real-ip': o.ip ?? '203.0.113.7' }), ...(o.cookie === null ? {} : { cookie: o.cookie ?? passCookie() }) } });

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  loadMenu.mockReset();
  loadHash.mockReset();
  signPhoto.mockReset();
});

describe('T-722 menu routes', () => {
  it('a menu call without the session cookie, or with an expired or forged one, is the "code has ended" sentence and reads nothing [kills: cookie not required]', async () => {
    for (const cookie of [null, passCookie({ exp: Math.floor(Date.now() / 1000) - 5 }), 'diner_sess=abc.def']) {
      const res = await handleMenu(get('/api/diner/menu', { cookie }));
      expect(res.status).toBe(410);
      expect((await res.json()).error).toMatch(/code has ended/);
    }
    expect(loadMenu).not.toHaveBeenCalled();
  });

  it('503 with the plain counter sentence when the settings are missing, never a default key [kills: fail-open on missing env]', async () => {
    delete process.env.DINER_JOIN_SECRET;
    const res = await handleMenu(get('/api/diner/menu'));
    expect(res.status).toBe(503);
    expect(loadMenu).not.toHaveBeenCalled();
  });

  it('503 without x-real-ip, like the join routes [kills: a different rule from T-721]', async () => {
    expect((await handleMenu(get('/api/diner/menu', { ip: null }))).status).toBe(503);
  });

  it('returns the menu with each photo as this app\'s own route, the raw version dropped, private and uncached [kills: storage link on the wire, cache]', async () => {
    const item = { id: ITEM, name: 'Pork', photoVersion: '1700000000000', variants: [] };
    loadMenu.mockResolvedValue({ storeId: 's', hash: 'h', categories: [], items: [item, { ...item, id: 'x', photoVersion: null }], refills: [] });
    const res = await handleMenu(get('/api/diner/menu'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.menu.items[0]).toMatchObject({ photoUrl: photoPath(ITEM, '1700000000000') });
    expect(body.menu.items[0].photoVersion).toBeUndefined();
    expect(body.menu.items[1].photoUrl).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/storage|signed|memory:/);
    expect(loadMenu.mock.calls[0]![1]).toEqual({ orgId: ORG, sessionId: SESSION, participantId: 'p1', version: 1 });
  });

  it('a refusal from the domain is its one sentence with its status, no code [kills: leaking a machine code]', async () => {
    loadMenu.mockRejectedValue(dinerRefusal('DINER_OFF', 'off'));
    const res = await handleMenu(get('/api/diner/menu'));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "Ordering from your phone isn't on at this store." });
  });

  it('an unexpected fault is a 500 with the counter sentence and no detail [kills: error text to the diner]', async () => {
    loadMenu.mockRejectedValue(new Error('relation "secret_table" does not exist'));
    const res = await handleMenu(get('/api/diner/menu'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret_table/);
  });

  it('the hash route answers the hash and is uncached [kills: hash route reading nothing]', async () => {
    loadHash.mockResolvedValue('abc123');
    const res = await handleMenuHash(get('/api/diner/menu/hash'));
    expect(await res.json()).toEqual({ ok: true, hash: 'abc123' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await handleMenuHash(get('/api/diner/menu/hash', { cookie: null }))).status).toBe(410);
  });
});

describe('T-722f hash route rate limit', () => {
  const hashAs = (participant: string) => handleMenuHash(get('/api/diner/menu/hash', { cookie: passCookie({ participant }) }));

  it('the poll over the limit is the diner family 429 with the too-many sentence, and reads nothing more [kills: no limiter on the hash route]', async () => {
    loadHash.mockResolvedValue('abc123');
    for (let i = 0; i < MENU_HASH_LIMIT; i++) expect((await hashAs('limit-a')).status).toBe(200);
    const res = await hashAs('limit-a');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false, error: 'Too many tries. Wait a few minutes, then try again.' });
    expect(loadHash).toHaveBeenCalledTimes(MENU_HASH_LIMIT);
  });

  it('the limit is per joined phone: another phone on the same address is not held back, and the window ends [kills: per-address key; no window]', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
      loadHash.mockResolvedValue('h');
      for (let i = 0; i < MENU_HASH_LIMIT; i++) await hashAs('limit-b');
      expect((await hashAs('limit-b')).status).toBe(429);
      expect((await hashAs('limit-c')).status, 'a neighbour on the same wifi').toBe(200);
      vi.setSystemTime(new Date(Date.now() + MENU_HASH_WINDOW_MS));
      expect((await hashAs('limit-b')).status, 'a new window').toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a call with no valid cookie is refused before it is counted [kills: counting unauthenticated callers]', async () => {
    loadHash.mockResolvedValue('h');
    for (let i = 0; i < MENU_HASH_LIMIT + 5; i++) expect((await handleMenuHash(get('/api/diner/menu/hash', { cookie: null }))).status).toBe(410);
    expect((await hashAs('limit-d')).status).toBe(200);
  });
});

describe('T-722 photo route', () => {
  it('redirects to the signed link, cached only for less than its own life [kills: long-lived cache of a short link]', async () => {
    signPhoto.mockResolvedValue({ url: 'https://bucket.example/signed?x=1', expiresInSeconds: 120 });
    const res = await handleMenuPhoto(get(`/api/diner/menu-photo?item=${ITEM}&v=1`));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://bucket.example/signed?x=1');
    expect(res.headers.get('cache-control')).toBe('private, max-age=110');
    expect(signPhoto.mock.calls[0]).toEqual([{ orgId: ORG, sessionId: SESSION, participantId: 'p1', version: 1 }, ITEM]);
  });

  it('no photo, or not allowed, is ONE uniform empty 404; no cookie is the join sentence; an ended table is 410 [kills: probing which items have photos]', async () => {
    signPhoto.mockResolvedValue(null);
    const none = await handleMenuPhoto(get(`/api/diner/menu-photo?item=${ITEM}&v=1`));
    expect(none.status).toBe(404);
    expect(await none.text()).toBe('');
    expect((await handleMenuPhoto(get(`/api/diner/menu-photo?item=${ITEM}&v=1`, { cookie: null }))).status).toBe(410);
    signPhoto.mockRejectedValue(dinerRefusal('DINER_ENDED', 'closed'));
    expect((await handleMenuPhoto(get(`/api/diner/menu-photo?item=${ITEM}&v=1`))).status).toBe(410);
  });
});
