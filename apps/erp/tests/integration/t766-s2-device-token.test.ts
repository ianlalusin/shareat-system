import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-766 S2 - `POST /api/clock/device-token`, called as Next calls it (a real Request, a real cookie jar, real Postgres on a "_test" database). The Firebase driver is a fake that records what it was asked and
 * returns an obviously fake string; nothing here reads a secret. Each rule has a case that goes red when the rule's line is removed (the mutant is named in the case).
 */
const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  minted: [] as { firebaseUid: string; claims: Record<string, string> }[],
  failMint: false,
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('notFound() called');
  },
}));
vi.mock('@shareat/sync-firestore', () => ({
  createFirestoreTerminalDriver: () => ({
    mintCustomToken: async (input: { firebaseUid: string; claims: Record<string, string> }) => {
      state.minted.push(input);
      if (state.failMint) throw new Error('could not sign fake-token-for-leak-check');
      return `fake-token-for-${input.firebaseUid}`;
    },
    disable: async () => undefined,
  }),
}));
const logged = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('@shareat/core/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/core/logger')>();
  const record = (...a: unknown[]) => void logged.lines.push(JSON.stringify(a));
  return { ...actual, logger: { ...actual.logger, error: record, warn: record, info: record, debug: record } };
});

import { POS_TABLET_COOKIE, newSessionToken } from '@shareat/auth';
import { closeAll, fixture, sql, asOrg, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { revokeTerminal, switchClockOn } from '../../../../packages/domain/src/attendance';
import { CLOCK_TOKEN_LIMITER_KEY, CLOCK_TOKENS_PER_HOUR } from '../../src/lib/clock-token-limit';

afterAll(closeAll);
beforeEach(() => {
  state.jar.clear();
  state.minted.length = 0;
  state.failMint = false;
  logged.lines.length = 0;
  delete (globalThis as Record<string, unknown>)[CLOCK_TOKEN_LIMITER_KEY];
});

const HOST = 'localhost:9008';
const fake = { mintCustomToken: async () => 'unused-fake-token', disable: async () => undefined };

async function call(token: string | null, o: { origin?: string | null; method?: string; body?: unknown } = {}): Promise<Response> {
  const route = await import('../../src/app/api/clock/device-token/route');
  if (token) state.jar.set(POS_TABLET_COOKIE, token);
  else state.jar.delete(POS_TABLET_COOKIE);
  const headers: Record<string, string> = { 'x-forwarded-host': HOST };
  if (o.origin !== null) headers.origin = o.origin ?? `http://${HOST}`;
  const init: RequestInit = { method: o.method ?? 'POST', headers };
  if (o.body !== undefined) init.body = JSON.stringify(o.body);
  return route.POST(new Request(`http://${HOST}/api/clock/device-token`, init));
}
async function clockOn(f: Fx, pairingId = f.pairingId): Promise<string> {
  const out = await asOrg(f.orgId, (tx) => switchClockOn(tx, f.admin, fake, { pairingId }));
  return out.terminalId;
}
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe('who may ask, and what they get', () => {
  it('a tablet with a clock terminal gets a token for THAT terminal: its uid, the three claims, no-store, and the POS flag', async () => {
    const f = await fixture();
    const terminalId = await clockOn(f);
    const res = await call(f.pairingToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json(res);
    expect(body).toEqual({ ok: true, result: 'token', customToken: `fake-token-for-terminal:${terminalId}`, posEnabled: true });
    expect(state.minted).toEqual([{ firebaseUid: `terminal:${terminalId}`, claims: { deviceId: terminalId, storeId: f.storeId, orgId: f.orgId } }]);
    const row = (await sql<{ activated_at: Date | null }[]>`select activated_at from clock_terminals where id = ${terminalId}`)[0]!;
    expect(row.activated_at).not.toBeNull();
  });

  it('a body that names another terminal, store or org is ignored: the claims are still the cookie tablet\'s own [kills: the body used for the terminal id]', async () => {
    const f = await fixture();
    const mine = await clockOn(f);
    const other = await clockOn(f, f.pairingBId);
    const res = await call(f.pairingToken, { body: { terminalId: other, deviceId: other, storeId: f.store2Id, orgId: crypto.randomUUID(), pairingId: f.pairingBId } });
    expect(res.status).toBe(200);
    expect(state.minted).toHaveLength(1);
    expect(state.minted[0]!.claims).toEqual({ deviceId: mine, storeId: f.storeId, orgId: f.orgId });
    expect(state.minted[0]!.firebaseUid).toBe(`terminal:${mine}`);
  });

  it('no cookie, an unknown cookie and a cookie of the wrong shape are 401 and mint nothing', async () => {
    const f = await fixture();
    await clockOn(f);
    for (const token of [null, newSessionToken(), 'not-a-token']) {
      const res = await call(token);
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await json(res)).toEqual({ ok: false, result: 'unpaired' });
    }
    expect(state.minted).toEqual([]);
  });

  it('a removed tablet is 401 and mints nothing', async () => {
    const f = await fixture();
    await clockOn(f);
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    expect((await call(f.pairingToken)).status).toBe(401);
    expect(state.minted).toEqual([]);
  });

  it('a tablet unused for 30 days is 401 and mints nothing [kills: the dead-pairing refusal removed]', async () => {
    const f = await fixture();
    await clockOn(f);
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '31 days' where id = ${f.pairingId}`;
    expect((await call(f.pairingToken)).status).toBe(401);
    expect(state.minted).toEqual([]);
  });

  it('a revoked terminal gets no token, and a live tablet with no clock terminal gets the distinct "no clock" answer', async () => {
    const f = await fixture();
    const none = await call(f.pairingToken);
    expect(none.status).toBe(200);
    expect(await json(none)).toEqual({ ok: true, result: 'no_clock', posEnabled: true });
    const terminalId = await clockOn(f);
    await asOrg(f.orgId, (tx) => revokeTerminal(tx, f.admin, fake, { terminalId, reason: 'test' }));
    const revoked = await call(f.pairingToken);
    expect(await json(revoked)).toEqual({ ok: true, result: 'no_clock', posEnabled: true });
    expect(state.minted).toEqual([]);
  });

  it('a tablet whose POS switch is off still gets its clock token (the route ignores posEnabled) and is told POS is off', async () => {
    const f = await fixture();
    await clockOn(f);
    await sql`update pos_tablet_pairings set pos_enabled = false where id = ${f.pairingId}`;
    const body = await json(await call(f.pairingToken));
    expect(body.result).toBe('token');
    expect(body.posEnabled).toBe(false);
  });
});

describe('the request itself', () => {
  it('a cross-site Origin is refused (403) and mints nothing [kills: the Origin check removed]', async () => {
    const f = await fixture();
    await clockOn(f);
    for (const origin of ['http://evil.example', `http://${HOST}.evil.example`, 'null', 'not a url']) {
      const res = await call(f.pairingToken, { origin });
      expect(res.status, origin).toBe(403);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(state.minted).toEqual([]);
  });

  it('a missing Origin is refused (403) [kills: the Origin check removed]', async () => {
    const f = await fixture();
    await clockOn(f);
    expect((await call(f.pairingToken, { origin: null })).status).toBe(403);
    expect(state.minted).toEqual([]);
  });

  it('only POST is exported: a GET (or any other method) has no handler', async () => {
    const route = (await import('../../src/app/api/clock/device-token/route')) as Record<string, unknown>;
    expect(Object.keys(route).filter((k) => /^(GET|PUT|PATCH|DELETE|HEAD|OPTIONS|POST)$/.test(k))).toEqual(['POST']);
  });

  it('the 11th call in an hour from one tablet is 429; another tablet is not affected', async () => {
    const f = await fixture();
    await clockOn(f);
    await clockOn(f, f.pairingBId);
    for (let i = 0; i < CLOCK_TOKENS_PER_HOUR; i += 1) expect((await call(f.pairingToken)).status, `call ${i + 1}`).toBe(200);
    const eleventh = await call(f.pairingToken);
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get('cache-control')).toBe('no-store');
    expect(state.minted).toHaveLength(CLOCK_TOKENS_PER_HOUR);
    expect((await call(f.pairingBToken)).status).toBe(200);
  });

  it('a failure answers 500 with no message and the token is nowhere in the log', async () => {
    const f = await fixture();
    await clockOn(f);
    state.failMint = true;
    const res = await call(f.pairingToken);
    expect(res.status).toBe(500);
    expect(await json(res)).toEqual({ ok: false, result: 'error' });
    expect(logged.lines.join('\n')).not.toContain('fake-token');
  });
});
