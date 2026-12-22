/*
 * T-774 - the clock tablet opens with no internet. Registered with scope /clock by apps/erp/src/app/clock/clock-sw.ts, so only /clock is ever controlled.
 * Separate from sw.js (POS) on purpose: that shell is one signed-in person's page with its own purge rules, and one tablet can run both.
 *
 *   /api/*            -> not intercepted (network only).
 *   /_next/static/*   -> cache-first (content-hashed).
 *   /models/human/*   -> cache-first. NOT hashed, so they live in the build-versioned cache and are saved again after every deploy.
 *   navigation /clock -> network-first (5 s). Saved as the shell only when it is the plain /clock 200; a redirect or 4xx deletes it; a 5xx changes nothing.
 *   everything else   -> not intercepted (other origins such as Firebase, Server Actions, RSC fetches).
 *
 * The saved page carries `photoBucket` and `posOn` from the last online visit: both belong to the tablet, not to a person.
 * A new worker WAITS; the page lets it in only when no punch is waiting on the device (clock-sw.ts mayActivateClockUpdate).
 * The message names differ from sw.js's so that the POS page can never tell this worker to take over.
 */
'use strict';

const PREFIX = 'shareat-clock-';
const SHELL_KEY = '/clock-shell';
const ACTIVATE_NOW = 'clock-activate-now';
const PRECACHE = 'clock-precache';
const CACHE = PREFIX + (new URLSearchParams(self.location.search).get('v') || 'dev');
const NETWORK_TIMEOUT_MS = 5000;
const MODEL_FILES = ['blazeface.json', 'blazeface.bin', 'facemesh.json', 'facemesh.bin', 'faceres.json', 'faceres.bin'].map((f) => '/models/human/' + f);

function strategyFor(url, origin, method, mode) {
  let u;
  try {
    u = new URL(url, origin);
  } catch {
    return 'untouched';
  }
  if (u.origin !== origin || method !== 'GET') return 'untouched';
  const p = u.pathname;
  if (p.startsWith('/_next/static/') || p.startsWith('/models/human/')) return 'cache-first';
  if (mode === 'navigate' && p === '/clock') return 'shell';
  return 'untouched';
}

function chunkUrlsIn(html) {
  const found = new Set();
  const re = /(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s<>)]+/g;
  let m;
  while ((m = re.exec(String(html))) !== null) {
    const raw = m[0].split('\\u0026').join('&');
    found.add(raw.startsWith('/_next/') ? raw : '/_next/' + raw);
  }
  return [...found];
}

const isPlainClock = (res) => res.status === 200 && !res.redirected && res.type === 'basic' && new URL(res.url).pathname === '/clock';

/** The page is saved only after every file its HTML names is saved, so a saved page can always be drawn. One missing file leaves the old one in place. */
async function storeShell(cache, res) {
  if (res.status >= 500) return;
  if (!isPlainClock(res)) return void (await cache.delete(SHELL_KEY));
  await Promise.all(chunkUrlsIn(await res.clone().text()).map((u) => save(cache, u)));
  await cache.put(SHELL_KEY, res);
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.status === 200 && res.type === 'basic') await cache.put(request, res.clone());
  return res;
}

/** Fetch and save one file unless it is already saved. Throws when it could not be saved. */
async function save(cache, url) {
  if (await cache.match(url)) return;
  const res = await fetch(url);
  if (res.status !== 200 || res.type !== 'basic') throw new Error('not saved');
  await cache.put(url, res);
}

const staticOnly = (urls) => (Array.isArray(urls) ? urls : []).filter((u) => typeof u === 'string' && strategyFor(u, self.location.origin, 'GET', 'no-cors') === 'cache-first');

const withTimeout = (p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS))]);

const NOT_SAVED = () =>
  new Response(
    self.navigator.onLine === false
      ? 'This tablet is offline and the clock is not saved on it yet. Connect once, then open it again.'
      : 'The clock could not be opened. Try again in a moment.',
    { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );

/** `response` is for the page and is never held behind the saving; `saved` is what the event must stay alive for. */
async function navigation(request) {
  const cache = await caches.open(CACHE);
  let res;
  try {
    res = await withTimeout(fetch(request));
  } catch {
    return { response: (await cache.match(SHELL_KEY)) || NOT_SAVED() };
  }
  if (res.status >= 500) return { response: (await cache.match(SHELL_KEY)) || res };
  return { response: res, saved: storeShell(cache, res.clone()).catch(() => undefined) };
}

/** The shell and every file its HTML names. All or nothing: a failed install is thrown away and the old worker keeps its cache. */
async function installShell() {
  const cache = await caches.open(CACHE);
  const res = await fetch('/clock');
  if (!isPlainClock(res)) throw new Error('no clock page');
  await storeShell(cache, res);
}

let savingModels = null;

/** About 9 MB, one file at a time. A file that fails is fetched again at the next precache. */
function saveModels(cache) {
  savingModels =
    savingModels ||
    (async () => {
      for (const file of MODEL_FILES) await save(cache, file).catch(() => undefined);
      savingModels = null;
    })();
  return savingModels;
}

/** Sent by the page at each online start: the files it loaded (some before this worker controlled it, or after the HTML), the shell if missing, then the camera models. */
async function precache(urls) {
  const cache = await caches.open(CACHE);
  await Promise.all(staticOnly(urls).map((u) => save(cache, u).catch(() => undefined)));
  try {
    if (!(await cache.match(SHELL_KEY))) await installShell();
  } catch {
    // no answer: the next online start tries again
  }
  await saveModels(cache);
}

self.addEventListener('install', (event) => {
  event.waitUntil(installShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith(PREFIX) && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const r = event.request;
  const s = strategyFor(r.url, self.location.origin, r.method, r.mode);
  if (s === 'cache-first') event.respondWith(cacheFirst(r));
  else if (s === 'shell') {
    const work = navigation(r);
    event.respondWith(work.then((w) => w.response));
    event.waitUntil(work.then((w) => w.saved));
  }
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === PRECACHE) event.waitUntil(precache(event.data.urls));
  else if (event.data && event.data.type === ACTIVATE_NOW) self.skipWaiting();
});
