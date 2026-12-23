// @vitest-environment happy-dom
/**
 * T-774 audit 1, badge mode. An offline punch does not update the day feed, so a later clock-out read from it would also be sent as "in". When the tablet is offline, or the
 * day feed came from the cache, the person chooses in or out. Online with a fresh mirror nothing changes.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  writes: [] as { assertedIntent: string; workedAs?: string }[],
  fromCache: false,
  onShift: false,
  slicer: false,
}));
vi.mock('firebase/auth', () => ({
  signInWithCustomToken: vi.fn(),
  signOut: vi.fn(async () => undefined),
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    queueMicrotask(() => cb({ uid: 'u1', getIdTokenResult: async () => ({ claims: { deviceId: 'd', storeId: 's' } }), getIdToken: async () => 't' }));
    return () => undefined;
  },
}));
vi.mock('firebase/firestore', () => ({ disableNetwork: vi.fn(), enableNetwork: vi.fn() }));
vi.mock('../src/lib/terminal/firebase', () => ({ terminalFirebase: () => ({ auth: {}, db: {} }), requestPersistentStorage: async () => true }));
vi.mock('../src/lib/terminal/lane', () => ({
  resolveScan: (_c: unknown, v: string) => (v === 'BADGE' ? { credentialId: 'c', employmentId: 'e-ana', kind: 'fingerprint' } : null),
  watchMirrors: (_db: unknown, _s: string, on: Record<string, (...a: unknown[]) => void>) => {
    on.roster!([{ employmentId: 'e-ana', staffCode: 'SE-001', displayName: 'Ana Cruz', position: null, isSlicer: H.slicer }]);
    const row = { id: 'f', shiftDay: '2026-12-23', status: 'open', computedMinutes: 0, anchorMinute: 600, endMinute: null, staffCode: 'SE-001', displayName: 'Ana Cruz' };
    on.dayFeed!(H.onShift ? [row] : [], H.fromCache);
    return () => undefined;
  },
  mustChooseWorkedAs: (intent: string, who?: { isSlicer?: boolean }) => intent === 'in' && who?.isSlicer === true,
  watchPending: () => () => undefined,
  writePunch: (p: { assertedIntent: string; workedAs?: string }) => {
    H.writes.push(p);
    return { clientPunchId: 'x', acknowledged: Promise.resolve() };
  },
}));
vi.mock('../src/app/clock/FaceClock', () => ({ FaceClock: () => null }));

import ClockTerminalPage from '../src/app/clock/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let online = true;
beforeEach(() => {
  H.writes.length = 0;
  H.fromCache = false;
  H.onShift = false;
  H.slicer = false;
  online = true;
  vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
const text = () => host.textContent ?? '';
const button = (label: string) => [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === label);
const tap = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no button "${label}" in: ${text()}`);
  await act(async () => b.click());
  await settle();
};
async function open() {
  await act(async () => root.render(createElement(ClockTerminalPage)));
  await settle();
}
async function scan() {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Scan or tap your badge"]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(input, 'BADGE');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => void input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
}

describe('T-774 audit 1 badge mode', () => {
  it.each([
    ['the tablet is offline', () => void (online = false)],
    ['the day feed is from the cache', () => void (H.fromCache = true)],
  ])('%s: nothing is written until the person chooses, and the choice is what is sent', async (_n, arrange) => {
    arrange();
    await open();
    await scan();
    expect(H.writes).toEqual([]);
    expect(text()).toContain('Ana Cruz');
    await tap('Clock out');
    expect(H.writes.map((w) => w.assertedIntent)).toEqual(['out']);
    expect(text()).toContain('clocked out');
  });

  it('online with a fresh mirror: no extra tap, the intent comes from the mirror as before', async () => {
    H.onShift = true;
    await open();
    await scan();
    expect(button('Clock in')).toBeUndefined();
    expect(H.writes.map((w) => w.assertedIntent)).toEqual(['out']);
  });

  it('a slicer who chooses Clock in is then asked what they work as', async () => {
    online = false;
    H.slicer = true;
    await open();
    await scan();
    await tap('Clock in');
    expect(H.writes).toEqual([]);
    await tap('Slicer');
    expect(H.writes).toMatchObject([{ assertedIntent: 'in', workedAs: 'slicer' }]);
  });

  it('no choice in 30 seconds records nothing and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    online = false;
    await open();
    await scan();
    expect(button('Clock in')).toBeDefined();
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_100)));
    expect(button('Clock in')).toBeUndefined();
    expect(text()).toContain('nothing was recorded');
    expect(H.writes).toEqual([]);
  });

  it('the cooldown of the person still applies: a second scan asks nothing and writes nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    online = false;
    await open();
    await scan();
    await tap('Clock in');
    await act(async () => void (await vi.advanceTimersByTimeAsync(4100)));
    await scan();
    expect(button('Clock in')).toBeUndefined();
    expect(text()).toContain('Just recorded');
    expect(H.writes).toHaveLength(1);
  });
});
