import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-757 (audit S-07, S-08) - the lobby's two new address limits, with the database and the domain stubbed (the rules themselves are tested on PostgreSQL elsewhere):
 *  S-07  check-in has a brake in front of the lock: 30 attempts a minute per address bucket, counted before the cookie branch and before any database call; the stored address
 *        hash is the hash of the BUCKET (an IPv6 /64 is one network), so two addresses in one /64 share the hour count and two /64s do not.
 *  S-08  every cookie-owned route first asks an address cap (1200 a minute), so a new cookie value on every call buys nothing; 60 honest phones polling stay far under it.
 */
vi.mock('server-only', () => ({}));
const withLobby = vi.fn(async (_org: string, fn: (tx: unknown) => unknown) => fn({}));
vi.mock('@shareat/db', async () => ({
  ...(await vi.importActual<object>('@shareat/db')),
  withLobbyPrincipal: (org: string, fn: (tx: unknown) => unknown) => withLobby(org, fn),
  lobbyRepo: { getStoreIdByCode: async () => '44444444-4444-4444-8444-444444444444' },
}));
const checkInSpy = vi.fn();
const getMyEntrySpy = vi.fn();
vi.mock('@shareat/domain', async () => ({
  ...(await vi.importActual<object>('@shareat/domain')),
  checkIn: (...a: unknown[]) => checkInSpy(...a),
  getMyEntry: (...a: unknown[]) => getMyEntrySpy(...a),
}));

import { LOBBY_CHECKIN_ATTEMPT_LIMIT, LOBBY_DEVICE_ADDRESS_LIMIT } from '@shareat/core/lobby-limits';
import { handleCheckIn, handleMe } from '@/server/lobby/handlers';
import { resetLobbyReadLimiterForTests } from '@/server/lobby/rate-limit';

const SECRET = 'lobby-test-secret-Zk3-Qm9-Xv2-77bT-ab12cd34';
const ORG = '11111111-1111-4111-8111-111111111111';
const hmac = (v: string) => createHmac('sha256', SECRET).update(v).digest('hex');
const newCookie = () => randomBytes(32).toString('base64url');

function checkInReq(ip: string, cookie: string | null = newCookie()): Request {
  return new Request('http://x.test/api/lobby/check-in', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip, ...(cookie ? { cookie: `lobby_dev=${cookie}` } : {}) },
    body: JSON.stringify({ storeCode: 'LIPA1', displayName: 'Ana', partySize: 2, clientRequestId: randomUUID() }),
  });
}
const meReq = (ip: string, cookie: string = newCookie()): Request => new Request('http://x.test/api/lobby/me?s=LIPA1', { method: 'GET', headers: { 'x-real-ip': ip, cookie: `lobby_dev=${cookie}` } });

beforeEach(() => {
  process.env.LOBBY_HASH_SECRET = SECRET;
  process.env.LOBBY_ORG_ID = ORG;
  resetLobbyReadLimiterForTests();
  checkInSpy.mockReset();
  getMyEntrySpy.mockReset();
  withLobby.mockClear();
  checkInSpy.mockResolvedValue({ entryId: 'e1', code: 'ABCD', status: 'waiting', partiesAhead: 0, created: true });
  getMyEntrySpy.mockResolvedValue(null);
});

describe('T-757 S-07 the check-in brake', () => {
  it('the 31st attempt in a minute from one address is 429 and neither the database nor the domain is touched; another address is not refused [kills: no brake / wrong constant]', async () => {
    expect(LOBBY_CHECKIN_ATTEMPT_LIMIT).toBe(30);
    for (let i = 0; i < LOBBY_CHECKIN_ATTEMPT_LIMIT; i++) expect((await handleCheckIn(checkInReq('203.0.113.7'))).status, `attempt ${i + 1}`).toBe(200);
    checkInSpy.mockClear();
    withLobby.mockClear();
    const over = await handleCheckIn(checkInReq('203.0.113.7'));
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ ok: false, error: 'Please check in at the counter.' });
    expect(checkInSpy).not.toHaveBeenCalled();
    expect(withLobby).not.toHaveBeenCalled();
    expect((await handleCheckIn(checkInReq('198.51.100.9'))).status).toBe(200);
  });

  it('cookie-less attempts count too: the brake sits before the cookie branch [kills: brake placed after the cookie branch]', async () => {
    for (let i = 0; i < LOBBY_CHECKIN_ATTEMPT_LIMIT; i++) expect((await handleCheckIn(checkInReq('203.0.113.8', null))).status).not.toBe(429);
    expect((await handleCheckIn(checkInReq('203.0.113.8', null))).status).toBe(429);
  });

  it('the stored address hash is the hash of the /64: two addresses in one /64 share it, two /64s do not, IPv4 stays per address [kills: hashing the raw address]', async () => {
    const seen = async (ip: string): Promise<string> => {
      checkInSpy.mockClear();
      await handleCheckIn(checkInReq(ip));
      return (checkInSpy.mock.calls[0]![1] as { ipHash: string }).ipHash;
    };
    const a = await seen('2001:db8:1:2:aaaa::1');
    const b = await seen('2001:db8:1:2:bbbb:cccc:dddd:2');
    const c = await seen('2001:db8:1:3::1');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toBe(hmac('v6:2001:db8:1:2'));
    expect(await seen('203.0.113.7')).toBe(hmac('v4:203.0.113.7'));
    expect(await seen('203.0.113.8')).not.toBe(hmac('v4:203.0.113.7'));
  });
});

describe('T-757 S-08 a new cookie buys nothing past the address', () => {
  it('1201 /me calls in a minute from one address, each with a new cookie: the last is refused; a phone at another address is not [kills: no address cap]', async () => {
    expect(LOBBY_DEVICE_ADDRESS_LIMIT).toBe(1200);
    for (let i = 0; i < LOBBY_DEVICE_ADDRESS_LIMIT; i++) {
      const s = (await handleMe(meReq('203.0.113.50'))).status;
      if (s !== 404) throw new Error(`call ${i + 1} answered ${s}`);
    }
    expect((await handleMe(meReq('203.0.113.50'))).status).toBe(429);
    expect((await handleMe(meReq('203.0.113.51'))).status).toBe(404);
  });

  it('60 phones each polling /me 6 times in the minute from ONE address are never refused [kills: a cap low enough to lock out a full lobby]', async () => {
    const phones = Array.from({ length: 60 }, newCookie);
    for (let round = 0; round < 6; round++) for (const c of phones) expect((await handleMe(meReq('203.0.113.60', c))).status).toBe(404);
  });
});
