import { isTestDatabaseUrl } from '../../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * T-455 S4 (TESTER) - GET /api/lobby/store?s=CODE, the read the lobby screen needs for "store name" and the paused notice
 * (orchestrator ruling, 25 Oct). Handlers are called directly with a Request against real Postgres (TEST_DATABASE_URL, `_test` guard), as in lobby-routes.test.ts.
 *
 * Contract pinned here: 200 { ok:true, store:{ storeName, accepting, partyMax } } (T-581: no waiting count, ever; partyMax is the store's party-size SETTING, T-741 S2, not a busy count). A closed store (paused / disabled / POS unseen > 5 min / no lobby_stores row)
 * AND an unknown or missing code answer 200 { ok:true, store:{ storeName:'', accepting:false }, error:'Please check in at the counter.' } with the SAME keys,
 * so the reply never says whether a code exists. No cookie, no x-real-ip, no LOBBY_HASH_SECRET needed. GET only; other methods are not exported (Next answers 405);
 * a body/declared length over 16 KB answers 413. No org id, store id, price or person data in the body; no Set-Cookie; no-store.
 * RED TODAY: apps/customer/src/app/api/lobby/store/route.ts does not exist.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}
vi.mock('server-only', () => ({}));

const SECRET = 'lobby-test-secret-Zk3-Qm9-Xv2-77bT-ab12cd34';
const sql = postgres(url, { max: 4 });
let orgId = '';
let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${++seq}-${randomBytes(3).toString('hex')}Q`;
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const ORIGIN = 'http://order.test';
const COUNTER = 'Please check in at the counter.';

beforeAll(async () => {
  const code = uid('t455s4');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  orgId = org!.id;
  process.env.LOBBY_HASH_SECRET = SECRET;
  process.env.LOBBY_ORG_ID = orgId;
  process.env.DATABASE_URL = url;
});
afterAll(async () => {
  try {
    const db = await import('@shareat/db');
    await db.closeDb();
  } catch {
    /* module missing while red */
  }
  await sql.end({ timeout: 5 });
});

type Store = { id: string; code: string };
async function mkStore(o: { enabled?: boolean; paused?: boolean; posSeenMinutesAgo?: number | null; row?: boolean } = {}): Promise<Store> {
  const code = uid('ST');
  const [st] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${code}, 'Lipa Branch') returning id`;
  if (o.row !== false) {
    const seen = o.posSeenMinutesAgo === undefined ? ago(0) : o.posSeenMinutesAgo === null ? null : ago(o.posSeenMinutesAgo);
    await sql`insert into lobby_stores (org_id, store_id, enabled, paused, max_live_entries, pos_seen_at)
              values (${orgId}, ${st!.id}, ${o.enabled ?? true}, ${o.paused ?? false}, 60, ${seen})`;
  }
  return { id: st!.id, code };
}
const countEntries = async () => (await sql<{ n: number }[]>`select count(*)::int n from lobby_entries where org_id = ${orgId}`)[0]!.n;

const getRoute = async () => await import('@/app/api/lobby/store/route');
async function store(code: string | null, headers: Record<string, string> = {}) {
  const mod = await getRoute();
  const res = await mod.GET(new Request(`${ORIGIN}/api/lobby/store${code === null ? '' : `?s=${encodeURIComponent(code)}`}`, { method: 'GET', headers }));
  const text = await res.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { unparsable: text };
  }
  return { res, status: res.status, body, text };
}
async function joinLine(s: Store, name: string) {
  const { POST } = await import('@/app/api/lobby/check-in/route');
  const cookie = randomBytes(32).toString('base64url'); // T-491: a check-in only commits when the phone already holds its cookie
  const r = await POST(
    new Request(`${ORIGIN}/api/lobby/check-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `lobby_dev=${cookie}`, 'x-real-ip': `198.51.${++seq % 250}.${(seq * 7) % 250}` },
      body: JSON.stringify({ storeCode: s.code, displayName: name, partySize: 2, clientRequestId: randomUUID() }),
    }),
  );
  expect(r.status).toBe(200);
  return { res: r, cookie };
}

describe('GET /api/lobby/store', () => {
  it('S1 an open store answers 200 { ok, store:{ storeName, accepting:true } }, JSON, no-store, no Set-Cookie [kills: wrong shape/status; cacheable reply; a cookie set on a read]', async () => {
    const s = await mkStore();
    const r = await store(s.code);
    expect(r.status).toBe(200);
    expect(r.res.headers.get('content-type')).toMatch(/application\/json/);
    expect(r.res.headers.get('cache-control')).toMatch(/no-store/);
    expect(r.res.headers.get('set-cookie')).toBeNull();
    expect(Object.keys(r.body).sort()).toEqual(['ok', 'store']);
    expect(Object.keys(r.body.store).sort()).toEqual(['accepting', 'partyMax', 'storeName']);
    expect(r.body).toEqual({ ok: true, store: { storeName: 'Lipa Branch', accepting: true, partyMax: 30 } });
  });

  it('S2 T-581: an open store with a live line carries no waiting count and no number anywhere in store; a closed store has none either [kills: leaking how busy a store is]', async () => {
    const a = await mkStore();
    await joinLine(a, 'One');
    await joinLine(a, 'Two');
    const open = await store(a.code);
    expect(open.body.store).not.toHaveProperty('partiesWaiting');
    // partyMax is the store's party-size setting (30 by default), not a busy count; every OTHER value must be non-numeric.
    expect(open.body.store.partyMax).toBe(30);
    expect(Object.entries(open.body.store).filter(([k, v]) => k !== 'partyMax' && typeof v === 'number')).toEqual([]);
    const closed = await store((await mkStore({ paused: true })).code);
    expect(closed.body.store).not.toHaveProperty('partiesWaiting');
    expect(Object.values(closed.body.store).filter((v) => typeof v === 'number')).toEqual([]);
  });

  it('S3 paused, disabled, POS unseen > 5 min, never seen, and no lobby_stores row all answer accepting:false with the counter sentence [kills: fail-open on any one switch]', async () => {
    const closed = [
      await mkStore({ paused: true }),
      await mkStore({ enabled: false }),
      await mkStore({ posSeenMinutesAgo: 6 }),
      await mkStore({ posSeenMinutesAgo: null }),
      await mkStore({ row: false }),
    ];
    for (const s of closed) {
      const r = await store(s.code);
      expect(r.status, s.code).toBe(200);
      expect(r.body.store.accepting, s.code).toBe(false);
      expect(r.body.error, s.code).toBe(COUNTER);
    }
  });

  it('S4 POS seen 4 minutes ago is still open [kills: a staleness window shorter than the 5 minutes of 4.1]', async () => {
    const s = await mkStore({ posSeenMinutesAgo: 4 });
    expect((await store(s.code)).body.store.accepting).toBe(true);
  });

  it('S5 an unknown code, a missing code and an empty code are byte-identical in shape to a paused store [kills: an existence leak (404, different keys, different sentence)]', async () => {
    const paused = await mkStore({ paused: true });
    const shape = (b: any) => JSON.stringify({ top: Object.keys(b).sort(), store: Object.keys(b.store).sort(), error: b.error });
    const ref = shape((await store(paused.code)).body);
    for (const code of ['NOPE-NOT-A-STORE', '', null]) {
      const r = await store(code);
      expect(r.status, String(code)).toBe(200);
      expect(r.body.store.accepting).toBe(false);
      expect(r.body.store).not.toHaveProperty('partiesWaiting');
      expect(shape(r.body), String(code)).toBe(ref);
    }
  });

  it('S6 the body carries no org id, store id, price or person data [kills: returning the row]', async () => {
    const s = await mkStore();
    await joinLine(s, 'Zanzibar Quillfeather');
    const { text } = await store(s.code);
    expect(text).not.toContain(orgId);
    expect(text).not.toContain(s.id);
    expect(text).not.toMatch(/Zanzibar|Quillfeather|phone|email|price|amount|total|device|ip_hash/i);
  });

  it('S7 needs no cookie, no x-real-ip and no LOBBY_HASH_SECRET [kills: reusing the check-in glue that fails 401/503]', async () => {
    const s = await mkStore();
    const saved = process.env.LOBBY_HASH_SECRET;
    delete process.env.LOBBY_HASH_SECRET;
    try {
      const r = await store(s.code);
      expect(r.status).toBe(200);
      expect(r.body.store.accepting).toBe(true);
    } finally {
      process.env.LOBBY_HASH_SECRET = saved;
    }
  });

  it('S8 it is read-only: no entry rows are written [kills: a GET that creates or stamps rows]', async () => {
    const s = await mkStore();
    const before = await countEntries();
    await store(s.code);
    await store('NOPE');
    expect(await countEntries()).toBe(before);
  });

  it('S9 GET only: the module exports GET and no POST/PUT/PATCH/DELETE, so every other method is a 405 [kills: a write method on a public read route]', async () => {
    const mod = (await getRoute()) as Record<string, unknown>;
    expect(typeof mod.GET).toBe('function');
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(mod[m], m).toBeUndefined();
  });

  it('S10 a declared body over 16 KB is refused 413 with the too-large sentence [kills: no size rule on this route]', async () => {
    const s = await mkStore();
    const r = await store(s.code, { 'content-length': String(16 * 1024 + 1) });
    expect(r.status).toBe(413);
    expect(r.body).toEqual({ ok: false, error: 'That request is too large.' });
  });
});

// ================================================================================================ T-455 S9a item 3: the per-IP read limiter
describe('S9a-3 the per-IP limit on the public store read', () => {
  const asIp = (ip: string) => ({ 'x-real-ip': ip });

  it('S11 the 61st read from one IP inside a minute answers 429 with the counter sentence; a different IP is still served; the 60 before it were 200 [kills: no limit; limit 59 or 61; one global counter; a different sentence or a code in the body]', async () => {
    const { resetLobbyReadLimiterForTests } = await import('@/server/lobby/rate-limit');
    resetLobbyReadLimiterForTests();
    const s = await mkStore();
    for (let i = 1; i <= 60; i++) expect((await store(s.code, asIp('203.0.113.77'))).status, `read ${i}`).toBe(200);
    const over = await store(s.code, asIp('203.0.113.77'));
    expect(over.status).toBe(429);
    expect(over.body).toEqual({ ok: false, error: COUNTER });
    expect(over.res.headers.get('cache-control')).toMatch(/no-store/);
    expect(over.res.headers.get('set-cookie')).toBeNull();
    expect((await store(s.code, asIp('203.0.113.78'))).status).toBe(200);
  });

  it('S12 the limiter does not touch check-in: an IP that is over the read limit can still check in (the domain\'s own per-hour limits apply there) [kills: the read limiter wired into the check-in route]', async () => {
    const { resetLobbyReadLimiterForTests } = await import('@/server/lobby/rate-limit');
    resetLobbyReadLimiterForTests();
    const s = await mkStore();
    for (let i = 0; i < 61; i++) await store(s.code, asIp('203.0.113.90'));
    expect((await store(s.code, asIp('203.0.113.90'))).status).toBe(429);
    const { POST } = await import('@/app/api/lobby/check-in/route');
    const cookie = randomBytes(32).toString('base64url');
    const r = await POST(
      new Request(`${ORIGIN}/api/lobby/check-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `lobby_dev=${cookie}`, 'x-real-ip': '203.0.113.90' },
        body: JSON.stringify({ storeCode: s.code, displayName: 'Limit Test', partySize: 2, clientRequestId: randomUUID() }),
      }),
    );
    expect(r.status).toBe(200);
  });

  it('S13 an over-limit read does not reach the database: no query runs once the IP is refused [kills: limiting after the lookup]', async () => {
    const { resetLobbyReadLimiterForTests } = await import('@/server/lobby/rate-limit');
    resetLobbyReadLimiterForTests();
    const s = await mkStore();
    for (let i = 0; i < 60; i++) await store(s.code, asIp('203.0.113.91'));
    // pause the store in the database: if the 61st read still reached the lookup it would answer the closed-store 200, not 429
    await sql`update lobby_stores set paused = true where store_id = ${s.id}`;
    const over = await store(s.code, asIp('203.0.113.91'));
    expect(over.status).toBe(429);
  });
});
