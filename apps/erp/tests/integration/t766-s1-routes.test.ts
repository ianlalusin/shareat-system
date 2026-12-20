import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-766 S1 - the ERP's side of linking a tablet, called as Next calls it (real Request, real cookie jar, real Postgres on a "_test" database):
 *   (C1) a tablet whose POS switch is OFF is refused by a POS route that is NOT sign-in (`/api/pos/snapshot`, `/api/pos/events`), and the pages' pairing helper;
 *   (Q2) the claim action: SHAPE first (no limit hit, no database), then the per-IP limit (10 a minute; no `x-real-ip` = one shared bucket, never unlimited); the poll is not counted;
 *   the cookie the claim sets is the tablet cookie (same name and attributes) and opens nothing until a manager approves.
 */
const state = vi.hoisted(() => ({ jar: new Map<string, string>(), sets: [] as { name: string; value: string; options: Record<string, unknown> }[], deletes: [] as string[], realIp: null as string | null, ua: 'Mozilla/5.0 (Linux; Android 13; SM-X200) Chrome/120.0 Safari/537.36' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) => {
      state.jar.set(name, value);
      state.sets.push({ name, value, options });
    },
    delete: (name: string) => {
      state.jar.delete(name);
      state.deletes.push(name);
    },
  }),
  headers: async () => new Headers({ ...(state.realIp ? { 'x-real-ip': state.realIp } : {}), 'user-agent': state.ua }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('notFound() called');
  },
}));

import { POS_TABLET_COOKIE, newSessionToken, parseTabletLinkCode, resolvePosTablet, resolveTabletLinkStatus } from '@shareat/auth';
import { closeAll, fixture, sql, asOrg } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { approveTabletLink, createTabletLinkRequest, setTabletPosEnabled } from '../../../../packages/domain/src/pos/tablet-link';
import { claimBucket, TABLET_LINK_CLAIMS_PER_MINUTE, TABLET_LINK_LIMITER_KEY } from '../../src/lib/tablet-link-limit';

afterAll(closeAll);
beforeEach(() => {
  state.jar.clear();
  state.sets.length = 0;
  state.deletes.length = 0;
  state.realIp = '203.0.113.7';
  delete (globalThis as Record<string, unknown>)[TABLET_LINK_LIMITER_KEY];
});

const fakeCode = () => `shareat-tablet:${crypto.randomUUID()}.${newSessionToken()}`;

describe('C1 - the POS switch is enforced by every POS caller, not only sign-in', () => {
  async function get(token: string): Promise<Response> {
    const { GET } = await import('../../src/app/api/pos/snapshot/route');
    state.jar.set(POS_TABLET_COOKIE, token);
    return GET(new Request('http://localhost:9008/api/pos/snapshot', { headers: { cookie: `${POS_TABLET_COOKIE}=${token}` } }));
  }
  async function post(token: string): Promise<Response> {
    const { POST } = await import('../../src/app/api/pos/events/route');
    state.jar.set(POS_TABLET_COOKIE, token);
    return POST(new Request('http://localhost:9008/api/pos/events', { method: 'POST', headers: { cookie: `${POS_TABLET_COOKIE}=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ pairingId: 'x', events: [] }) }));
  }

  it('POS on: the snapshot is served. POS off: the snapshot and the event inbox answer 401 "not paired" (mutant: posEnabled ignored by the route helper); on again: served', async () => {
    const f = await fixture();
    expect((await get(f.pairingToken)).status, 'switch on').toBe(200);

    await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: false }));
    const off = await get(f.pairingToken);
    expect(off.status).toBe(401);
    expect(((await off.json()) as { error: string }).error).toMatch(/not paired/);
    expect((await post(f.pairingToken)).status, 'the event inbox refuses too').toBe(401);
    expect((await resolvePosTablet(null, f.pairingToken))?.posEnabled, 'the door still resolves it: the refusal is the caller\'s').toBe(false);

    await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: true }));
    expect((await get(f.pairingToken)).status).toBe(200);
  });

  it('the /pos pages\' pairing helper treats a switched-off tablet as no pairing (it falls back to the unpaired-phone rules)', async () => {
    const f = await fixture();
    const { pairingInOrg } = await import('../../src/app/pos/lib');
    state.jar.set(POS_TABLET_COOKIE, f.pairingToken);
    expect((await asOrg(f.orgId, (tx) => pairingInOrg(tx, f.manager)))?.pairingId).toBe(f.pairingId);
    await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: false }));
    expect(await asOrg(f.orgId, (tx) => pairingInOrg(tx, f.manager))).toBeNull();
  });
});

describe('Q2 - the claim action: shape, then the per-IP limit, then the claim', () => {
  const claimAction = async () => (await import('../../src/app/sign-in/tablet-link-actions')).claimTabletLinkAction;
  const pollAction = async () => (await import('../../src/app/sign-in/tablet-link-actions')).pollTabletLinkAction;

  it('10 claims a minute per address: the 11th is refused before any claim; another address is not affected', async () => {
    const claim = await claimAction();
    for (let i = 0; i < TABLET_LINK_CLAIMS_PER_MINUTE; i++) {
      const r = await claim(fakeCode());
      expect(r.ok === false && r.message, `claim ${i + 1} reaches the (unknown) request`).toMatch(/not valid any more/);
    }
    const over = await claim(fakeCode());
    expect(over).toEqual({ ok: false, message: 'Too many tries. Wait a minute, then scan again.' });
    state.realIp = '203.0.113.8';
    const other = await claim(fakeCode());
    expect(other.ok === false && other.message, 'a different address has its own bucket').toMatch(/not valid any more/);
  });

  it('no x-real-ip header: ONE shared bucket, never unlimited (mutant: "no header = not limited")', async () => {
    const claim = await claimAction();
    state.realIp = null;
    for (let i = 0; i < TABLET_LINK_CLAIMS_PER_MINUTE; i++) await claim(fakeCode());
    const over = await claim(fakeCode());
    expect(over.ok === false && over.message).toMatch(/Too many tries/);
    expect(claimBucket(null)).toBe(claimBucket(''));
    expect(claimBucket('not an address')).toBe(claimBucket(undefined));
  });

  it('a string of the wrong SHAPE is refused before the limiter and the database: twenty of them leave the bucket untouched', async () => {
    const claim = await claimAction();
    for (let i = 0; i < 20; i++) expect(await claim(`junk-${i}`)).toEqual({ ok: false, message: 'That code is not valid any more. Ask the manager for a new one.' });
    const real = await claim(fakeCode());
    expect(real.ok === false && real.message, 'still inside the limit, so it reached the (unknown) request').toMatch(/not valid any more/);
  });

  it('the 3-second poll is NOT counted against the claim bucket', async () => {
    const claim = await claimAction();
    const poll = await pollAction();
    state.jar.set(POS_TABLET_COOKIE, newSessionToken());
    for (let i = 0; i < 40; i++) await poll();
    for (let i = 0; i < TABLET_LINK_CLAIMS_PER_MINUTE - 1; i++) await claim(fakeCode());
    const last = await claim(fakeCode());
    expect(last.ok === false && last.message, 'the 10th claim is still allowed after 40 polls').not.toMatch(/Too many tries/);
  });

  it('a real claim sets the tablet cookie (same name and attributes as a paired tablet\'s); it opens nothing; the poll says waiting, then approved after the manager approves', async () => {
    const f = await fixture();
    const made = await asOrg(f.orgId, (tx) => createTabletLinkRequest(tx, f.manager, { storeId: f.storeId }));
    const claim = await claimAction();
    const poll = await pollAction();
    const r = await claim(made.qr);
    expect(r.ok).toBe(true);
    expect(state.sets).toHaveLength(1);
    expect(state.sets[0]!.name).toBe(POS_TABLET_COOKIE);
    expect(state.sets[0]!.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
    const token = state.jar.get(POS_TABLET_COOKIE)!;
    expect(await resolvePosTablet(null, token)).toBeNull();
    expect(await poll()).toEqual({ state: 'waiting' });
    const match_code = (await sql<{ match_code: string }[]>`select match_code from tablet_link_requests where id = ${made.requestId}`)[0]!.match_code;
    expect(r.ok && r.matchCode).toBe(match_code);
    const out = await asOrg(f.orgId, (tx) => approveTabletLink(tx, f.manager, { requestId: made.requestId, storeId: f.storeId, typedCode: match_code, label: 'Counter 9', posEnabled: true }));
    expect(out.ok).toBe(true);
    expect(await poll()).toEqual({ state: 'approved' });
    expect(state.deletes, 'an approved tablet keeps its cookie').toHaveLength(0);
  });

  it('a declined tablet forgets its cookie when it asks; a LIVE paired tablet\'s cookie is never cleared by the poll', async () => {
    const f = await fixture();
    const poll = await pollAction();
    state.jar.set(POS_TABLET_COOKIE, newSessionToken());
    expect(await poll()).toEqual({ state: 'declined' });
    expect(state.deletes).toEqual([POS_TABLET_COOKIE]);
    state.deletes.length = 0;
    state.jar.set(POS_TABLET_COOKIE, f.pairingToken);
    expect(await poll(), 'an ordinary live tablet asking: not a decline').toEqual({ state: 'approved' });
    expect(state.deletes).toHaveLength(0);
    expect(await resolveTabletLinkStatus(null, f.pairingToken)).toBeNull();
  });

  it('a browser that is already a live tablet cannot claim another code (its cookie is not overwritten)', async () => {
    const f = await fixture();
    const made = await asOrg(f.orgId, (tx) => createTabletLinkRequest(tx, f.manager, { storeId: f.storeId }));
    state.jar.set(POS_TABLET_COOKIE, f.pairingToken);
    const claim = await claimAction();
    const r = await claim(made.qr);
    expect(r.ok === false && r.message).toMatch(/already linked/);
    expect(state.sets).toHaveLength(0);
    const claimed_at = (await sql<{ claimed_at: Date | null }[]>`select claimed_at from tablet_link_requests where id = ${made.requestId}`)[0]!.claimed_at;
    expect(claimed_at, 'the request was not claimed').toBeNull();
    expect(parseTabletLinkCode(made.qr)).not.toBeNull();
  });
});
