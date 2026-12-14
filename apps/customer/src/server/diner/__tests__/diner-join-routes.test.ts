import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-721 - the diner join routes (handlers called with a Request; the domain and the transaction are stubbed: the rules themselves are tested on PostgreSQL in
 * packages/domain/tests/integration/t721-diner-join.test.ts). Pinned here: the wrong-try limits (40 per address, 30 per code, 10 minutes, ONLY wrong codes count),
 * the cookies (device cookie set once; the signed session pass), the 503s when the environment is missing, a forged QR, and that no refusal carries a machine code.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async () => ({ ...(await vi.importActual<object>('@shareat/db')), withDinerPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
const joinCode = vi.fn();
const joinQr = vi.fn();
vi.mock('@shareat/domain', async () => {
  const real = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  return { ...real, joinTableByCode: (...a: unknown[]) => joinCode(...a), joinTableByQr: (...a: unknown[]) => joinQr(...a) };
});

import { DINER_WRONG_TRIES_PER_CODE, DINER_WRONG_TRIES_PER_IP, DINER_WRONG_TRIES_WINDOW_MS, dinerRefusal, signJoinToken } from '@shareat/domain';
import { handleJoinCode, handleJoinQr } from '@/server/diner/handlers';
import { createWrongTryLimiter, resetWrongTriesForTests } from '@/server/diner/limits';
import { readSessionPass, sessionSetCookie } from '@/server/diner/cookies';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const joined = { orgId: ORG, storeId: STORE, storeName: 'Lipa', sessionId: SESSION, participantId: 'p1', version: 1, tableLabel: 'Stand 4', expiresAt: new Date(Date.now() + 3_600_000) };

function req(body: unknown, ip = '203.0.113.7', cookie?: string): Request {
  return new Request('http://x.test/api/diner/join-code', { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A distinct valid-shaped code per i. */
const codeN = (i: number): string => `AAAA${ALPHA[Math.floor(i / 32) % 32]}${ALPHA[i % 32]}`;

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  resetWrongTriesForTests();
  joinCode.mockReset();
  joinQr.mockReset();
});

describe('T-721 wrong-try limiter', () => {
  it('blocks the address at 40 wrong tries and the code at 30, and forgets after the window [kills: rule 7 numbers/window]', () => {
    let t = 0;
    const l = createWrongTryLimiter({ now: () => t });
    for (let i = 0; i < DINER_WRONG_TRIES_PER_CODE - 1; i++) l.record('ip1', 'c1');
    expect(l.blocked('ip1', 'c1')).toBe(false);
    l.record('ip1', 'c1');
    expect(l.blocked('ip2', 'c1'), 'the code is blocked from every address').toBe(true);
    expect(l.blocked('ip1', 'other')).toBe(false);
    for (let i = 0; i < DINER_WRONG_TRIES_PER_IP; i++) l.record('ip9', `c${i}`);
    expect(l.blocked('ip9', 'fresh')).toBe(true);
    t += DINER_WRONG_TRIES_WINDOW_MS;
    expect(l.blocked('ip9', 'fresh')).toBe(false);
    expect(l.blocked('ip1', 'c1')).toBe(false);
  });
});

describe('T-721 /api/diner/join-code', () => {
  it('a right code answers the table, sets the device cookie once and a signed session pass [kills: cookies]', async () => {
    joinCode.mockResolvedValue(joined);
    const res = await handleJoinCode(req({ code: 'ABC234' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, session: { sessionId: SESSION, participantId: 'p1', tableLabel: 'Stand 4', store: { id: STORE, name: 'Lipa', googleReviewUrl: null } } });
    const cookies = res.headers.getSetCookie();
    const dev = cookies.find((c) => c.startsWith('diner_dev='))!;
    expect(dev).toMatch(/Path=\/api\/diner; HttpOnly; Secure; SameSite=Lax/);
    const sess = cookies.find((c) => c.startsWith('diner_sess='))!;
    expect(sess).toMatch(/Path=\/api\/diner; HttpOnly; Secure; SameSite=Lax/);
    const pass = readSessionPass(new Request('http://x.test', { headers: { cookie: sess.split(';')[0]! } }), SECRET, Math.floor(Date.now() / 1000));
    expect(pass).toMatchObject({ sessionId: SESSION, participantId: 'p1', version: 1 });
    const again = await handleJoinCode(req({ code: 'ABC234' }, '203.0.113.7', dev.split(';')[0]));
    expect(again.headers.getSetCookie().some((c) => c.startsWith('diner_dev=')), 'a returning device keeps its cookie').toBe(false);
  });

  it('a tampered, foreign or expired session pass reads as none [kills: unsigned cookie]', () => {
    const now = Math.floor(Date.now() / 1000);
    const good = sessionSetCookie({ sessionId: SESSION, participantId: 'p1', version: 1, exp: now + 100 }, SECRET, now).split(';')[0]!;
    const read = (c: string, secret = SECRET, at = now) => readSessionPass(new Request('http://x.test', { headers: { cookie: c } }), secret, at);
    expect(read(good)).not.toBeNull();
    expect(read(good, 'another-secret-another-secret-another-0')).toBeNull();
    expect(read(good.replace('diner_sess=', 'diner_sess=x'))).toBeNull();
    expect(read(good, SECRET, now + 200)).toBeNull();
  });

  it('40 wrong codes from one address block the next before the database is touched; another address is not blocked [kills: per-IP limit]', async () => {
    joinCode.mockRejectedValue(dinerRefusal('DINER_NO_MATCH'));
    for (let i = 0; i < DINER_WRONG_TRIES_PER_IP; i++) expect((await handleJoinCode(req({ code: codeN(i) }))).status).toBe(404);
    joinCode.mockClear();
    const blocked = await handleJoinCode(req({ code: 'ZZZZZZ' }));
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error).toBe('Too many tries. Wait a few minutes, then try again.');
    expect(joinCode).not.toHaveBeenCalled();
    expect((await handleJoinCode(req({ code: 'ZZZZZZ' }, '198.51.100.9'))).status).toBe(404);
  });

  it('30 wrong tries at one code value block it from ANY address [kills: per-code limit]', async () => {
    joinCode.mockRejectedValue(dinerRefusal('DINER_NO_MATCH'));
    for (let i = 0; i < DINER_WRONG_TRIES_PER_CODE; i++) await handleJoinCode(req({ code: 'GUESS2' }, `198.51.100.${i + 1}`));
    expect((await handleJoinCode(req({ code: 'GUESS2' }, '192.0.2.200'))).status).toBe(429);
    expect((await handleJoinCode(req({ code: 'OTHER2' }, '192.0.2.200'))).status).toBe(404);
  });

  it('only WRONG codes count: full / ended / off / right answers never fill the counters [kills: counting every try]', async () => {
    for (const code of ['DINER_FULL', 'DINER_ENDED', 'DINER_OFF', 'DINER_OLD_QR'] as const) {
      joinCode.mockRejectedValue(dinerRefusal(code));
      for (let i = 0; i < DINER_WRONG_TRIES_PER_IP + 5; i++) await handleJoinCode(req({ code: 'ABC234' }));
    }
    joinCode.mockResolvedValue(joined);
    for (let i = 0; i < DINER_WRONG_TRIES_PER_IP + 5; i++) expect((await handleJoinCode(req({ code: 'ABC234' }))).status).toBe(200);
  });

  it('plain refusals: the sentence is the diner text and the body carries no machine code [kills: leaking codes]', async () => {
    joinCode.mockRejectedValue(dinerRefusal('DINER_FULL'));
    const res = await handleJoinCode(req({ code: 'ABC234' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: 'This table is full. Ask your server.' });
  });

  it('503 when the secret is short or x-real-ip is absent [kills: fail-open]', async () => {
    process.env.DINER_JOIN_SECRET = 'short';
    expect((await handleJoinCode(req({ code: 'ABC234' }))).status).toBe(503);
    process.env.DINER_JOIN_SECRET = SECRET;
    const noIp = new Request('http://x.test/api/diner/join-code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"code":"ABC234"}' });
    delete process.env.LOBBY_TEST_IP_STANDIN;
    expect((await handleJoinCode(noIp)).status).toBe(503);
  });
});

describe('T-721 /api/diner/join-qr', () => {
  const qr = (token: string, ip = '203.0.113.7') => handleJoinQr(new Request('http://x.test/api/diner/join-qr', { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify({ token }) }));
  const good = (v = 1, e = Math.floor(Date.now() / 1000) + 600) => signJoinToken({ s: STORE, i: SESSION, v, e }, SECRET);

  it('a genuine link joins; a forged one is a wrong try and never reaches the domain [kills: unsigned QR]', async () => {
    joinQr.mockResolvedValue(joined);
    expect((await qr(good())).status).toBe(200);
    expect(joinQr).toHaveBeenCalledTimes(1);
    const forged = signJoinToken({ s: STORE, i: SESSION, v: 1, e: 9_999_999_999 }, 'a-different-secret-a-different-secret-12');
    const r = await qr(forged);
    expect(r.status).toBe(404);
    expect(joinQr).toHaveBeenCalledTimes(1);
  });

  it('an expired link is ended; an old version is "use the latest slip" [kills: QR expiry]', async () => {
    expect((await qr(good(1, Math.floor(Date.now() / 1000) - 5))).status).toBe(410);
    joinQr.mockRejectedValue(dinerRefusal('DINER_OLD_QR'));
    const r = await qr(good(1));
    expect(r.status).toBe(410);
    expect((await r.json()).error).toBe('Use the latest slip from your server.');
  });
});
