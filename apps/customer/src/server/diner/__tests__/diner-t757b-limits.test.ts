import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-757 b (S-25) - per-phone limits on the remaining diner routes (handlers called with a Request; the domain and the transaction are stubbed). Each route: limit+1 calls from one phone
 * in one window, the last is the diner family's 429 with the existing too-many sentence and the domain function is not called for it; a second phone at the same table is not affected.
 * The numbers are written out here on purpose (not read from the constants), so lifting a limit makes exactly its own test go red.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async () => ({ ...(await vi.importActual<object>('@shareat/db')), withDinerPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
const loadMenu = vi.fn();
const signPhoto = vi.fn();
const submitRequest = vi.fn();
const listRequests = vi.fn();
const loadBanners = vi.fn();
const checkParticipant = vi.fn();
const feedbackState = vi.fn();
const submitFeedback = vi.fn();
vi.mock('@shareat/domain', async () => {
  const real = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  return {
    ...real,
    loadDinerMenu: (...a: unknown[]) => loadMenu(...a),
    signDinerMenuPhoto: (...a: unknown[]) => signPhoto(...a),
    submitDinerRequest: (...a: unknown[]) => submitRequest(...a),
    listDinerRequests: (...a: unknown[]) => listRequests(...a),
    loadDinerBanners: (...a: unknown[]) => loadBanners(...a),
    checkDinerParticipant: (...a: unknown[]) => checkParticipant(...a),
    getDinerFeedbackState: (...a: unknown[]) => feedbackState(...a),
    submitDinerFeedback: (...a: unknown[]) => submitFeedback(...a),
  };
});

import { sessionSetCookie } from '@/server/diner/cookies';
import { handleBanners, handleFeedbackState, handleFeedbackSubmit } from '@/server/diner/handlers';
import { handleMenu, handleMenuPhoto } from '@/server/diner/menu-handlers';
import { handleRequestList, handleRequestSend } from '@/server/diner/order-handlers';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const SESSION = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const TOO_MANY = 'Too many tries. Wait a few minutes, then try again.';

const as = (participantId: string): string => sessionSetCookie({ sessionId: SESSION, participantId, version: 1, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET, Math.floor(Date.now() / 1000)).split(';')[0]!;
const get = (path: string, who: string): Request => new Request(`http://x.test${path}`, { method: 'GET', headers: { 'x-real-ip': '203.0.113.7', cookie: as(who) } });
const post = (path: string, who: string, body: unknown): Request =>
  new Request(`http://x.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7', cookie: as(who) }, body: JSON.stringify(body) });

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  for (const m of [loadMenu, signPhoto, submitRequest, listRequests, loadBanners, checkParticipant, feedbackState, submitFeedback]) m.mockReset();
  loadMenu.mockResolvedValue({ storeId: 's', hash: 'h', categories: [], items: [], refills: [] });
  signPhoto.mockResolvedValue({ url: 'https://files.test/p', expiresInSeconds: 120 });
  submitRequest.mockResolvedValue({ request: { id: 'r' }, replay: false });
  listRequests.mockResolvedValue([]);
  checkParticipant.mockResolvedValue({ storeId: 'store' });
  loadBanners.mockResolvedValue([]);
  feedbackState.mockResolvedValue({ sent: false });
  submitFeedback.mockResolvedValue({ managerAlerted: false, googleReviewUrl: null });
});

/** Runs `n` calls from `phone-<name>` (all must pass), then one more that must be the 429 and reach no domain function, then the same call from a second phone that must pass. */
async function pinLimit(name: string, n: number, run: (who: string) => Promise<Response>, domain: Array<ReturnType<typeof vi.fn>>): Promise<void> {
  const who = `t757b-${name}`;
  for (let i = 0; i < n; i++) expect((await run(who)).status, `${name} #${i + 1}`).not.toBe(429);
  for (const m of domain) m.mockClear();
  const over = await run(who);
  expect(over.status, `${name} over the limit`).toBe(429);
  expect(await over.json()).toEqual({ ok: false, error: TOO_MANY });
  for (const m of domain) expect(m, `${name}: the domain was asked on a refused call`).not.toHaveBeenCalled();
  expect((await run(`${who}-tablemate`)).status, `${name} tablemate`).not.toBe(429);
}

describe('T-757 b (S-25) per-phone limits on the remaining diner routes', () => {
  it('menu: the 61st read in a minute is refused [kills: no menu limit]', async () => {
    await pinLimit('menu', 60, (who) => handleMenu(get('/api/diner/menu', who)), [loadMenu]);
  });

  it('menu photo: the 601st picture in a minute is refused [kills: no photo limit]', async () => {
    await pinLimit('photo', 600, (who) => handleMenuPhoto(get(`/api/diner/menu-photo?item=${ITEM}&v=1`, who)), [signPhoto]);
  });

  it('order send: the 31st send in a minute is refused [kills: no send limit]', async () => {
    await pinLimit('send', 30, (who) => handleRequestSend(post('/api/diner/requests', who, { requestId: 'a', kind: 'addon', lines: [] })), [submitRequest]);
  });

  it('order list: the 61st read in a minute is refused [kills: no list limit]', async () => {
    await pinLimit('list', 60, (who) => handleRequestList(get('/api/diner/requests', who)), [listRequests]);
  });

  it('banners: the 31st read in a minute is refused, before the database is asked who the phone is [kills: no banners limit]', async () => {
    await pinLimit('banners', 30, (who) => handleBanners(get('/api/diner/banners', who)), [checkParticipant, loadBanners]);
  });

  it('feedback state: the 31st read in a minute is refused [kills: no feedback-read limit]', async () => {
    await pinLimit('fb-read', 30, (who) => handleFeedbackState(get('/api/diner/feedback', who)), [feedbackState]);
  });

  it('feedback send: the 11th send in a minute is refused [kills: no feedback-send limit]', async () => {
    await pinLimit('fb-send', 10, (who) => handleFeedbackSubmit(post('/api/diner/feedback', who, { rating: 5 })), [submitFeedback]);
  });

  it('a refused send reads no body: the sentence comes back even for a body that is not JSON [kills: limit after the body read]', async () => {
    const raw = (who: string) => new Request('http://x.test/api/diner/feedback', { method: 'POST', headers: { 'content-type': 'application/json', cookie: as(who) }, body: '{not json' });
    for (let i = 0; i < 10; i++) await handleFeedbackSubmit(raw('t757b-nobody'));
    const over = await handleFeedbackSubmit(raw('t757b-nobody'));
    expect(over.status).toBe(429);
  });

  it('a refused order send does not use up the phone\'s request id: the same id after the window is accepted once [kills: id consumed by a refusal]', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
      const who = 't757b-id';
      for (let i = 0; i < 30; i++) expect((await handleRequestSend(post('/api/diner/requests', who, { requestId: `other-${i}`, kind: 'addon', lines: [] }))).status).toBe(200);
      submitRequest.mockClear();
      expect((await handleRequestSend(post('/api/diner/requests', who, { requestId: 'wanted', kind: 'addon', lines: [] }))).status).toBe(429);
      expect(submitRequest).not.toHaveBeenCalled();
      vi.setSystemTime(new Date(Date.now() + 60_000));
      expect((await handleRequestSend(post('/api/diner/requests', who, { requestId: 'wanted', kind: 'addon', lines: [] }))).status).toBe(200);
      expect(submitRequest).toHaveBeenCalledTimes(1);
      expect(submitRequest.mock.calls[0]![2]).toMatchObject({ requestId: 'wanted' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a call with no valid pass is refused before it is counted [kills: counting unauthenticated callers]', async () => {
    const bare = () => new Request('http://x.test/api/diner/banners', { method: 'GET' });
    for (let i = 0; i < 40; i++) expect((await handleBanners(bare())).status).toBe(410);
    expect((await handleBanners(get('/api/diner/banners', 't757b-fresh'))).status).toBe(200);
  });
});
