// @vitest-environment happy-dom
/**
 * T-774 S2 - a signed-in clock tablet that restarts with no internet. The Firebase ID token lives one hour; past that, `getIdTokenResult` tries to refresh and rejects with
 * `auth/network-request-failed`. The page must use the ids it saved at the last success, never show the pairing screen, and never leave a rejection unhandled.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeUser {
  uid: string;
  getIdTokenResult: () => Promise<{ claims: Record<string, unknown> }>;
  getIdToken: () => Promise<string>;
}
const H = vi.hoisted(() => ({
  emit: null as null | ((u: unknown) => void),
  first: null as unknown,
  watched: [] as string[],
  pendingFor: [] as string[],
  signOut: vi.fn(async (..._a: unknown[]) => undefined),
  fetch: vi.fn(),
}));
vi.mock('firebase/auth', () => ({
  signInWithCustomToken: vi.fn(),
  signOut: H.signOut,
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    H.emit = cb;
    queueMicrotask(() => cb(H.first));
    return () => undefined;
  },
}));
vi.mock('firebase/firestore', () => ({ disableNetwork: vi.fn(), enableNetwork: vi.fn() }));
vi.mock('../src/lib/terminal/firebase', () => ({ terminalFirebase: () => ({ auth: { name: 'auth' }, db: { name: 'db' } }), requestPersistentStorage: async () => true }));
vi.mock('../src/lib/terminal/lane', () => ({
  resolveScan: vi.fn(),
  watchMirrors: (_db: unknown, storeId: string) => {
    H.watched.push(storeId);
    return () => undefined;
  },
  mustChooseWorkedAs: () => false,
  watchPending: (_db: unknown, deviceId: string) => {
    H.pendingFor.push(deviceId);
    return () => undefined;
  },
  writePunch: vi.fn(),
}));
vi.mock('../src/app/clock/FaceClock', () => ({ FaceClock: () => null }));

import ClockTerminalPage from '../src/app/clock/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'shareat.clock.identity.v1';
const failing = (code: string) => async () => Promise.reject(Object.assign(new Error(`Firebase: Error (${code}).`), { code }));
const ok = (deviceId: string, storeId: string) => async () => ({ claims: { deviceId, storeId } });
const userOf = (uid: string, result: FakeUser['getIdTokenResult']): FakeUser => ({ uid, getIdTokenResult: result, getIdToken: async () => 't' });
let store = new Map<string, string>();
let blocked = false;
const fakeStorage = {
  getItem: (k: string) => {
    if (blocked) throw new Error('blocked');
    return store.get(k) ?? null;
  },
  setItem: (k: string, v: string) => {
    if (blocked) throw new Error('blocked');
    store.set(k, v);
  },
  removeItem: (k: string) => {
    if (blocked) throw new Error('blocked');
    store.delete(k);
  },
};
const saved = () => store.get(KEY) ?? null;
const save = (uid: string) => store.set(KEY, JSON.stringify({ uid, deviceId: 'dev-saved', storeId: 'store-saved' }));

let host: HTMLDivElement;
let root: Root;
let online = true;
beforeEach(() => {
  store = new Map();
  blocked = false;
  vi.stubGlobal('localStorage', fakeStorage);
  H.watched.length = 0;
  H.pendingFor.length = 0;
  H.signOut.mockClear();
  H.fetch.mockReset();
  H.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', H.fetch);
  online = false;
  vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
async function open(user: FakeUser | null): Promise<void> {
  H.first = user;
  await act(async () => root.render(createElement(ClockTerminalPage)));
  await settle();
}
const text = () => host.textContent ?? '';
const onClockScreen = () => text().includes('Clock in / out') && host.querySelector('input[aria-label="Scan or tap your badge"]') !== null;

describe('T-774 S2 the terminal knows itself offline', () => {
  it('a success saves the three ids, and only those', async () => {
    await open(userOf('u1', ok('dev-1', 'store-1')));
    expect(onClockScreen()).toBe(true);
    expect(JSON.parse(saved()!)).toEqual({ uid: 'u1', deviceId: 'dev-1', storeId: 'store-1' });
  });

  it('the refresh fails offline and the saved uid matches: the clock screen on the saved ids, not pairing', async () => {
    save('u1');
    await open(userOf('u1', failing('auth/network-request-failed')));
    expect(text()).not.toContain('Pair this terminal');
    expect(onClockScreen()).toBe(true);
    expect(H.watched).toContain('store-saved');
    expect(H.pendingFor).toContain('dev-saved');
  });

  it('a saved record of another uid is not used: a plain sentence, not pairing', async () => {
    save('someone-else');
    await open(userOf('u1', failing('auth/network-request-failed')));
    expect(onClockScreen()).toBe(false);
    expect(H.watched).toEqual([]);
    expect(text()).not.toContain('Pair this terminal');
    expect(text()).toContain('This tablet is offline and cannot check its sign-in');
  });

  it('an error that is not the network never falls back to the saved ids, and does not blame the internet', async () => {
    save('u1');
    online = true;
    await open(userOf('u1', failing('auth/internal-error')));
    expect(onClockScreen()).toBe(false);
    expect(H.watched).toEqual([]);
    expect(text()).toContain('This tablet could not check its sign-in');
    expect(text()).not.toMatch(/offline|internet|connection/i);
  });

  it('back online the real claims replace the saved ids', async () => {
    save('u1');
    let n = 0;
    await open(userOf('u1', async () => (n++ === 0 ? failing('auth/network-request-failed')() : ok('dev-real', 'store-real')())));
    expect(H.watched).toEqual(['store-saved']);
    online = true;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(H.watched).toEqual(['store-saved', 'store-real']);
    expect(H.pendingFor).toContain('dev-real');
    expect(JSON.parse(saved()!).deviceId).toBe('dev-real');
  });

  it('the SDK dropping the user clears the record', async () => {
    await open(userOf('u1', ok('dev-1', 'store-1')));
    await act(async () => H.emit!(null));
    await settle();
    expect(saved()).toBeNull();
  });

  it('"no clock" clears the record', async () => {
    online = true;
    let answer!: (v: unknown) => void;
    H.fetch.mockReturnValue(new Promise((r) => (answer = r)));
    await open(null);
    // saved after the missing user already cleared, so only the "no clock" answer can remove it
    save('u1');
    await act(async () => answer({ status: 200, ok: true, json: async () => ({ result: 'no_clock', posEnabled: false }) }));
    await settle();
    expect(saved()).toBeNull();
    expect(H.signOut).toHaveBeenCalledTimes(1);
  });

  it('blocked storage: a success still opens the clock, a network failure shows the sentence', async () => {
    blocked = true;
    await open(userOf('u1', ok('dev-1', 'store-1')));
    expect(onClockScreen()).toBe(true);
    await act(async () => H.emit!(userOf('u2', failing('auth/network-request-failed'))));
    await settle();
    expect(text()).toContain('cannot check its sign-in');
    expect(text()).not.toContain('Pair this terminal');
  });

  it('while the token refresh is still waiting, the screen says it is checking, not pairing', async () => {
    await open(userOf('u1', () => new Promise<never>(() => undefined)));
    expect(text()).toContain('Checking this tablet');
    expect(text()).not.toContain('Pair this terminal');
  });

  it('never signed in and offline: the pairing screen still says a terminal signs in once while online', async () => {
    await open(null);
    expect(text()).toContain('Pair this terminal');
    expect(text()).toContain('while the tablet is online');
  });
});

describe('T-774 audit nits: a slow or failing sign-in check', () => {
  afterEach(() => vi.useRealTimers());
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('no answer in 4 seconds uses the saved ids, and the late answer still wins', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    save('u1');
    let answer!: (v: { claims: Record<string, unknown> }) => void;
    await open(userOf('u1', () => new Promise((r) => (answer = r))));
    expect(text()).toContain('Checking this tablet');
    await wait(4100);
    expect(onClockScreen()).toBe(true);
    expect(H.watched).toEqual(['store-saved']);
    await act(async () => answer({ claims: { deviceId: 'dev-real', storeId: 'store-real' } }));
    await settle();
    expect(H.watched).toEqual(['store-saved', 'store-real']);
  });

  it('a retry that fails for another reason keeps the working clock screen and says so', async () => {
    save('u1');
    let n = 0;
    await open(userOf('u1', () => failing(n++ === 0 ? 'auth/network-request-failed' : 'auth/internal-error')()));
    online = true;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(n).toBe(2);
    expect(onClockScreen()).toBe(true);
    expect(text()).toContain('This tablet could not check its sign-in');
  });
});
