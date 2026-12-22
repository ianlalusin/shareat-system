/**
 * T-774 S1 - the clock tablet's service worker (`public/clock-sw.js`), driven whole through a fake worker scope, and the page's side of it (`app/clock/clock-sw.ts`).
 * The real cold start is a browser; this is the part a unit can prove.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CLOCK_SW_ACTIVATE, CLOCK_SW_PRECACHE, CLOCK_SW_PREFIX, CLOCK_SW_SHELL_KEY, mayActivateClockUpdate, tryClockUpdate } from '../src/app/clock/clock-sw';

const APP = path.join(__dirname, '..');
const ORIGIN = 'https://erp2.example';
const SRC = readFileSync(path.join(APP, 'public', 'clock-sw.js'), 'utf8');
const POS_SRC = readFileSync(path.join(APP, 'public', 'sw.js'), 'utf8');

type Res = { status: number; type: string; redirected: boolean; url: string; clone(): Res; text(): Promise<string> };
const res = (url: string, o: Partial<Res> = {}): Res => {
  const r: Res = { status: 200, type: 'basic', redirected: false, url: ORIGIN + url, clone: () => r, text: async () => '', ...o };
  return r;
};
type Store = Map<string, Map<string, Res>>;

function boot(version: string, net: (pathname: string) => Res, store: Store = new Map(), o: { src?: string; onLine?: boolean } = {}) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const fetched: string[] = [];
  const skips = { n: 0 };
  const flight = { now: 0, max: 0 };
  const keyOf = (r: unknown) => new URL(typeof r === 'string' ? r : (r as { url: string }).url, ORIGIN).pathname;
  const caches = {
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const m = store.get(name)!;
      return {
        match: async (r: unknown) => m.get(keyOf(r)),
        put: async (r: unknown, v: Res) => void m.set(keyOf(r), v),
        delete: async (r: unknown) => m.delete(keyOf(r)),
      };
    },
    keys: async () => [...store.keys()],
    delete: async (n: string) => store.delete(n),
  };
  const self = {
    location: new URL(`${ORIGIN}/clock-sw.js?v=${version}`),
    navigator: { onLine: o.onLine ?? true },
    addEventListener: (t: string, h: (e: unknown) => void) => void (handlers[t] = h),
    skipWaiting: () => void (skips.n += 1),
    clients: { claim: async () => undefined },
  };
  class FakeResponse {
    status: number;
    constructor(
      public body: string,
      init: { status?: number } = {},
    ) {
      this.status = init.status ?? 200;
    }
  }
  vm.runInNewContext(o.src ?? SRC, {
    self,
    caches,
    URL,
    URLSearchParams,
    Promise,
    setTimeout,
    Response: FakeResponse,
    fetch: async (r: unknown) => {
      const p = keyOf(r);
      fetched.push(p);
      flight.max = Math.max(flight.max, ++flight.now);
      try {
        await Promise.resolve();
        return net(p);
      } finally {
        flight.now--;
      }
    },
  });
  const request = async (url: string, q: { method?: string; mode?: string } = {}) => {
    let given: Promise<unknown> | undefined;
    handlers.fetch!({ request: { url: url.startsWith('http') ? url : ORIGIN + url, method: q.method ?? 'GET', mode: q.mode ?? 'no-cors' }, respondWith: (p: Promise<unknown>) => void (given = p) });
    return given ? ((await given) as Res & { body?: string }) : ('passthrough' as const);
  };
  const fire = (name: string, data?: unknown) => {
    let p: Promise<unknown> = Promise.resolve();
    handlers[name]!({ data, waitUntil: (x: Promise<unknown>) => void (p = x) });
    return p;
  };
  return { request, install: () => fire('install'), activate: () => fire('activate'), message: (d: unknown) => fire('message', d), store, fetched, skips, flight };
}

const HTML = '<script src="/_next/static/chunks/clock-aaa.js"></script><link href="/_next/static/css/app-1.css">';
const online = (p: string): Res => res(p, p === '/clock' ? { text: async () => HTML } : {});
const offline = (): Res => {
  throw new TypeError('Failed to fetch');
};
const nav = { mode: 'navigate' };
const cacheOf = (store: Store, v = 't1') => store.get(`${CLOCK_SW_PREFIX}${v}`);
const MODELS = readdirSync(path.join(APP, 'public', 'models', 'human'))
  .filter((f) => !f.endsWith('.md'))
  .map((f) => `/models/human/${f}`)
  .sort();

describe('T-774 S1 clock-sw.js routes', () => {
  it('/api/*, Server Actions, RSC fetches, other origins and other pages are not intercepted and nothing is stored', async () => {
    const w = boot('t1', online);
    for (const [url, q] of [
      ['/api/clock/face/key', { mode: 'cors' }],
      ['/api/clock/face/punch', { mode: 'cors', method: 'POST' }],
      ['/clock', { mode: 'same-origin', method: 'POST' }],
      ['/clock', { mode: 'cors' }],
      ['https://firestore.googleapis.com/x', { mode: 'cors' }],
      ['/pos', nav],
      ['/sign-in', nav],
    ] as const)
      expect(await w.request(url, q)).toBe('passthrough');
    expect([...w.store.values()].flatMap((m) => [...m.keys()])).toEqual([]);
  });

  it('a hashed file and a model file are cache-first: the second load does not touch the network', async () => {
    const w = boot('t1', online);
    for (const url of ['/_next/static/a-1.js', '/models/human/faceres.bin']) {
      await w.request(url);
      await w.request(url);
    }
    expect(w.fetched).toEqual(['/_next/static/a-1.js', '/models/human/faceres.bin']);
    expect([...cacheOf(w.store)!.keys()]).toEqual(['/_next/static/a-1.js', '/models/human/faceres.bin']);
  });

  it('a plain 200 /clock is saved as the shell, and offline serves it', async () => {
    const store: Store = new Map();
    await boot('t1', online, store).request('/clock', nav);
    const shell = cacheOf(store)?.get(CLOCK_SW_SHELL_KEY);
    expect(shell).toBeDefined();
    expect(await boot('t1', offline, store).request('/clock', nav)).toBe(shell);
  });

  it.each([
    ['a redirect', { status: 0, type: 'opaqueredirect' }],
    ['a followed redirect', { redirected: true }],
    ['a 404', { status: 404 }],
    ['a 401', { status: 401 }],
  ])('%s deletes the saved shell and is returned as is', async (_n, over) => {
    const store: Store = new Map();
    await boot('t1', online, store).request('/clock', nav);
    const answer = res('/clock', over);
    expect(await boot('t1', () => answer, store).request('/clock', nav)).toBe(answer);
    expect(cacheOf(store)?.has(CLOCK_SW_SHELL_KEY)).toBe(false);
  });

  it('a 5xx changes nothing: the saved shell is kept and served', async () => {
    const store: Store = new Map();
    await boot('t1', online, store).request('/clock', nav);
    const shell = cacheOf(store)?.get(CLOCK_SW_SHELL_KEY);
    expect(await boot('t1', () => res('/clock', { status: 502 }), store).request('/clock', nav)).toBe(shell);
    expect(cacheOf(store)?.get(CLOCK_SW_SHELL_KEY)).toBe(shell);
  });

  it('nothing saved and no answer: words, not a throw; the internet is blamed only when the tablet is offline', async () => {
    const down = (await boot('t1', offline, new Map(), { onLine: false }).request('/clock', nav)) as unknown as { status: number; body: string };
    expect(down.status).toBe(503);
    expect(down.body).toMatch(/offline/);
    const other = (await boot('t1', offline).request('/clock', nav)) as unknown as { body: string };
    expect(other.body).not.toMatch(/offline|internet|connection/i);
  });
});

describe('T-774 S1 clock-sw.js install, activate and messages', () => {
  it('install saves the shell and every file it names, and does not skip waiting or fetch the models', async () => {
    const w = boot('t1', online);
    await w.install();
    expect([...cacheOf(w.store)!.keys()].sort()).toEqual(['/_next/static/chunks/clock-aaa.js', '/_next/static/css/app-1.css', CLOCK_SW_SHELL_KEY].sort());
    expect(w.skips.n).toBe(0);
  });

  it('install fails when the shell or a file of it cannot be saved, so the old worker and its cache stay', async () => {
    await expect(boot('t1', offline).install()).rejects.toThrow();
    await expect(boot('t1', (p) => (p === '/clock' ? res(p, { status: 502 }) : res(p))).install()).rejects.toThrow();
    await expect(boot('t1', (p) => (p.endsWith('.css') ? res(p, { status: 404 }) : online(p))).install()).rejects.toThrow();
  });

  it('a new version deletes only shareat-clock-* caches, never shareat-pos-*; and sw.js the reverse', async () => {
    const seed = (): Store =>
      new Map([
        [`${CLOCK_SW_PREFIX}old`, new Map()],
        [`${CLOCK_SW_PREFIX}t2`, new Map()],
        ['shareat-pos-old', new Map()],
        ['someone-elses', new Map()],
      ]);
    const a = seed();
    await boot('t2', online, a).activate();
    expect([...a.keys()].sort()).toEqual([`${CLOCK_SW_PREFIX}t2`, 'shareat-pos-old', 'someone-elses'].sort());
    const b = seed();
    await boot('t2', online, b, { src: POS_SRC }).activate();
    expect([...b.keys()].sort()).toEqual([`${CLOCK_SW_PREFIX}old`, `${CLOCK_SW_PREFIX}t2`, 'someone-elses'].sort());
  });

  it('activate does not fetch: the page is never held behind a download', async () => {
    const w = boot('t1', online);
    await w.activate();
    expect(w.fetched).toEqual([]);
  });

  it('the precache message saves the files, the shell, then every model file one at a time', async () => {
    const w = boot('t1', online);
    await w.message({ type: CLOCK_SW_PRECACHE, urls: [`${ORIGIN}/_next/static/chunks/engine.js`, `${ORIGIN}/api/secret`, 'https://cdn.other/_next/static/x.js', 42] });
    const saved = [...cacheOf(w.store)!.keys()];
    expect(saved).toContain('/_next/static/chunks/engine.js');
    expect(saved).toContain(CLOCK_SW_SHELL_KEY);
    expect(saved.filter((k) => k.startsWith('/models/')).sort()).toEqual(MODELS);
    expect(w.fetched).not.toContain('/api/secret');
    const only = boot('t1', online, new Map([[`${CLOCK_SW_PREFIX}t1`, new Map([[CLOCK_SW_SHELL_KEY, res('/clock')]])]]));
    await only.message({ type: CLOCK_SW_PRECACHE, urls: [] });
    expect(only.fetched.sort()).toEqual(MODELS);
    expect(only.flight.max).toBe(1);
  });

  it('a model that fails is fetched again at the next precache; the saved ones are not', async () => {
    const store: Store = new Map();
    const first = boot('t1', (p) => (p.endsWith('faceres.bin') ? offline() : online(p)), store);
    await first.message({ type: CLOCK_SW_PRECACHE, urls: [] });
    expect(cacheOf(store)?.has('/models/human/faceres.bin')).toBe(false);
    const second = boot('t1', online, store);
    await second.message({ type: CLOCK_SW_PRECACHE, urls: [] });
    expect(second.fetched).toEqual(['/models/human/faceres.bin']);
  });

  it('only its own activate message takes over; the POS message is ignored', async () => {
    const w = boot('t1', online);
    await w.message({ type: 'activate-now' });
    expect(w.skips.n).toBe(0);
    await w.message({ type: CLOCK_SW_ACTIVATE });
    expect(w.skips.n).toBe(1);
  });

  it('the page constants are the worker ones', () => {
    for (const c of [CLOCK_SW_PREFIX, CLOCK_SW_SHELL_KEY, CLOCK_SW_ACTIVATE, CLOCK_SW_PRECACHE]) expect(SRC).toContain(`'${c}'`);
  });

  it('the build serves the worker script uncached', () => {
    expect(readFileSync(path.join(APP, 'next.config.js'), 'utf8')).toContain("source: '/clock-sw.js'");
  });
});

describe('T-774 the update gate', () => {
  const ok = { pendingPunches: 0, facePhotos: 0, online: true, idle: true };
  it.each([
    [{}, true],
    [{ pendingPunches: 1 }, false],
    [{ pendingPunches: null }, false],
    [{ facePhotos: 1 }, false],
    [{ facePhotos: null }, false],
    [{ online: false }, false],
    [{ idle: false }, false],
  ])('%o -> %s', (over, want) => expect(mayActivateClockUpdate({ ...ok, ...over })).toBe(want));

  it('a waiting face photo or an unreadable queue blocks activation; an empty queue lets it through', async () => {
    let activated = 0;
    const activate = async () => void (activated += 1);
    const state = { pendingPunches: 0, online: true, idle: true };
    await tryClockUpdate(state, { facePhotos: async () => 1, activate });
    await tryClockUpdate(state, { facePhotos: async () => Promise.reject(new Error('blocked')), activate });
    await tryClockUpdate({ ...state, pendingPunches: 2 }, { facePhotos: async () => 0, activate });
    expect(activated).toBe(0);
    await tryClockUpdate(state, { facePhotos: async () => 0, activate });
    expect(activated).toBe(1);
  });
});
