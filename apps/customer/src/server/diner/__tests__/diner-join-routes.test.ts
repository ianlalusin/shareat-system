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

import { DINER_CODE_JOINS_PAUSED_SENTENCE, DINER_WRONG_TRIES_GLOBAL, DINER_WRONG_TRIES_PER_CODE, DINER_WRONG_TRIES_PER_IP, DINER_WRONG_TRIES_WINDOW_MS, dinerRefusal, signJoinToken } from '@shareat/domain';
import { logger } from '@shareat/core/logger';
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

describe('T-721 global wrong-try ceiling', () => {
  it('pauses at 1000 wrong CODE tries across addresses, tells once per window, forgets after the window [kills: no global ceiling / window]', () => {
    let t = 0;
    const l = createWrongTryLimiter({ now: () => t });
    let told = 0;
    for (let i = 0; i < DINER_WRONG_TRIES_GLOBAL - 1; i++) if (l.record(`ip${i}`, `c${i}`, true)) told++;
    expect(l.paused()).toBe(false);
    if (l.record('ipX', 'cX', true)) told++;
    for (let i = 0; i < 20; i++) if (l.record(`ipY${i}`, `cY${i}`, true)) told++;
    expect(l.paused()).toBe(true);
    expect(told, 'the ceiling is announced once per window').toBe(1);
    t += DINER_WRONG_TRIES_WINDOW_MS;
    expect(l.paused()).toBe(false);
    for (let i = 0; i < DINER_WRONG_TRIES_GLOBAL; i++) if (l.record(`ip${i}`, `c${i}`, true)) told++;
    expect(told, 'a new window can pause and tell again').toBe(2);
  });

  it('a wrong try that is not a code (a forged QR) does not count towards the ceiling [kills: counting QR]', () => {
    const l = createWrongTryLimiter({ now: () => 0 });
    for (let i = 0; i < DINER_WRONG_TRIES_GLOBAL + 5; i++) l.record(`ip${i}`, `c${i}`);
    expect(l.paused()).toBe(false);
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
    expect((await blocked.json()).error, 'T-757: the address block tells the diner what to do').toBe(DINER_CODE_JOINS_PAUSED_SENTENCE);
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

describe('T-721 pause: code joins stop, QR joins keep working, one error line per window', () => {
  it('after 1000 wrong codes from many addresses a code join answers the plain sentence without touching the database; a QR join still joins; one error log, no code or address in it [kills: pause/QR/log]', async () => {
    const errors = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    joinCode.mockRejectedValue(dinerRefusal('DINER_NO_MATCH'));
    for (let i = 0; i < DINER_WRONG_TRIES_GLOBAL; i++) await handleJoinCode(req({ code: codeN(i) }, `10.${Math.floor(i / 250)}.${i % 250}.9`));
    joinCode.mockClear();
    joinCode.mockResolvedValue(joined);
    const paused = await handleJoinCode(req({ code: 'ABC234' }, '192.0.2.77'));
    expect(paused.status).toBe(429);
    expect(await paused.json()).toEqual({ ok: false, error: DINER_CODE_JOINS_PAUSED_SENTENCE });
    expect(DINER_CODE_JOINS_PAUSED_SENTENCE).toBe('Joining by code is paused for a few minutes. Scan the QR on your table slip, or ask a server.');
    await handleJoinCode(req({ code: 'ABC234' }, '192.0.2.78'));
    expect(joinCode).not.toHaveBeenCalled();
    joinQr.mockResolvedValue(joined);
    const token = signJoinToken({ s: STORE, i: SESSION, v: 1, e: Math.floor(Date.now() / 1000) + 600 }, SECRET);
    const viaQr = await handleJoinQr(new Request('http://x.test/api/diner/join-qr', { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.77' }, body: JSON.stringify({ token }) }));
    expect(viaQr.status).toBe(200);
    const pauseLines = errors.mock.calls.filter((c) => String(c[1]).includes('paused'));
    expect(pauseLines, 'one error line for the whole window').toHaveLength(1);
    const logged = JSON.stringify(pauseLines[0]);
    expect(logged).not.toMatch(/AAAA|ABC234|10\.\d+\.\d+\.9|192\.0\.2/);
    errors.mockRestore();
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

describe('T-757 (S-06) a good QR link is never refused for other people\'s wrong tries', () => {
  const qrFrom = (token: string, ip: string) => handleJoinQr(new Request('http://x.test/api/diner/join-qr', { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify({ token }) }));
  const goodToken = () => signJoinToken({ s: STORE, i: SESSION, v: 1, e: Math.floor(Date.now() / 1000) + 600 }, SECRET);

  it('after 40 wrong typed codes from one address: a typed join gets the pause sentence, a good QR join succeeds, a forged link is still refused [kills: QR skipping nothing / pause sentence / forged skip]', async () => {
    joinCode.mockRejectedValue(dinerRefusal('DINER_NO_MATCH'));
    for (let i = 0; i < DINER_WRONG_TRIES_PER_IP; i++) expect((await handleJoinCode(req({ code: codeN(i) }))).status).toBe(404);
    joinCode.mockClear();
    const typed = await handleJoinCode(req({ code: 'ZZZZZZ' }));
    expect(typed.status).toBe(429);
    expect(await typed.json()).toEqual({ ok: false, error: DINER_CODE_JOINS_PAUSED_SENTENCE });
    expect(joinCode).not.toHaveBeenCalled();
    joinQr.mockResolvedValue(joined);
    expect((await qrFrom(goodToken(), '203.0.113.7')).status, 'a good QR link from the blocked address joins').toBe(200);
    const forged = signJoinToken({ s: STORE, i: SESSION, v: 1, e: 9_999_999_999 }, 'a-different-secret-a-different-secret-12');
    joinQr.mockClear();
    const refused = await qrFrom(forged, '203.0.113.7');
    expect(refused.status).toBe(429);
    expect(joinQr).not.toHaveBeenCalled();
  });

  it('30 wrong tries on ONE table\'s QR key from several addresses do not stop a good link for that table [kills: per-code block on a verified QR]', async () => {
    // The table's own key (qr:<session id>) can be counted only through a link that verifies (an outsider cannot mint one: forged links count under qr:forged), so it is driven here
    // with a genuine-but-stale link whose database answer is "no match", from 30 addresses. A typed code on its own key stays blocked at 30 (the test above).
    joinQr.mockRejectedValue(dinerRefusal('DINER_NO_MATCH'));
    for (let i = 0; i < DINER_WRONG_TRIES_PER_CODE; i++) expect((await qrFrom(goodToken(), `198.51.100.${i + 1}`)).status).toBe(404);
    joinQr.mockReset();
    joinQr.mockResolvedValue(joined);
    expect((await qrFrom(goodToken(), '192.0.2.200')).status).toBe(200);
    expect(joinQr).toHaveBeenCalledTimes(1);
  });
});
