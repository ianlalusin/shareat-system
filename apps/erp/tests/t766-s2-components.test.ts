// @vitest-environment happy-dom
/**
 * T-766 S2 - the clock page's three outcomes when the device has no sign-in (a token, "no clock", not a tablet), and the two buttons that join a tablet's two jobs, rendered for real in happy-dom.
 * The Firebase SDK, the lane and the camera are mocked; `fetch` is the server. Each case names the mutant it kills.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  signIn: vi.fn(async (..._args: unknown[]) => undefined),
  signOut: vi.fn(async (..._args: unknown[]) => undefined),
  fetch: vi.fn(),
}));
vi.mock('firebase/auth', () => ({
  signInWithCustomToken: H.signIn,
  signOut: H.signOut,
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    queueMicrotask(() => cb(null));
    return () => undefined;
  },
}));
vi.mock('firebase/firestore', () => ({ disableNetwork: vi.fn(), enableNetwork: vi.fn() }));
vi.mock('../src/lib/terminal/firebase', () => ({ terminalFirebase: () => ({ auth: { name: 'auth' }, db: { name: 'db' } }), requestPersistentStorage: async () => true }));
vi.mock('../src/lib/terminal/lane', () => ({
  resolveScan: vi.fn(),
  watchMirrors: () => () => undefined,
  mustChooseWorkedAs: () => false,
  watchPending: () => () => undefined,
  writePunch: vi.fn(),
}));
vi.mock('../src/app/clock/FaceClock', () => ({ FaceClock: () => null }));

import ClockTerminalPage from '../src/app/clock/page';
import { TabletJobsProvider } from '../src/app/clock/TabletJobsContext';
import { CashierSignInButton } from '../src/app/clock/CashierSignInButton';
import { ClockInButton } from '../src/app/sign-in/ClockInButton';
import { tabletJobs, NO_JOB_SENTENCE } from '../src/app/sign-in/tablet-jobs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  H.signIn.mockClear();
  H.signOut.mockClear();
  H.fetch.mockReset();
  vi.stubGlobal('fetch', H.fetch);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const reply = (status: number, body: Record<string, unknown>) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
async function openClock(posOnFromLayout = false): Promise<void> {
  await act(async () => {
    root.render(createElement(TabletJobsProvider, { posOn: posOnFromLayout, children: createElement(ClockTerminalPage) }));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
const text = () => host.textContent ?? '';

describe('the clock page with no device sign-in', () => {
  it('a token comes back: the device signs in with it, the exchange is asked ONCE, and the token is never drawn [kills: the page drawing the token; a second call]', async () => {
    H.fetch.mockResolvedValue(reply(200, { ok: true, result: 'token', customToken: 'fake-token-for-test', posEnabled: false }));
    await openClock();
    expect(H.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = H.fetch.mock.calls[0]!;
    expect(url).toBe('/api/clock/device-token');
    expect((init as RequestInit).method).toBe('POST');
    expect((init as RequestInit).credentials).toBe('same-origin');
    expect(H.signIn).toHaveBeenCalledTimes(1);
    expect(H.signIn.mock.calls[0]![1]).toBe('fake-token-for-test');
    expect(host.innerHTML).not.toContain('fake-token-for-test');
    expect(host.querySelector('textarea')).toBeNull();
  });

  it('"no clock": the one sentence, the device user is signed out, no pairing form; Cashier sign-in only when POS is on [kills: the sentence or the button shown when POS is off]', async () => {
    H.fetch.mockResolvedValue(reply(200, { ok: true, result: 'no_clock', posEnabled: true }));
    await openClock();
    expect(text()).toContain('This tablet is not set as a clock terminal. Ask a manager.');
    expect(H.signOut).toHaveBeenCalledTimes(1);
    expect(H.signIn).not.toHaveBeenCalled();
    expect(host.querySelector('textarea')).toBeNull();
    const link = host.querySelector('a[data-cashier-sign-in]') as HTMLAnchorElement | null;
    expect(link?.getAttribute('href')).toBe('/sign-in');
    act(() => root.unmount());
    root = createRoot(host);
    H.fetch.mockResolvedValue(reply(200, { ok: true, result: 'no_clock', posEnabled: false }));
    await openClock(true);
    expect(text()).toContain('This tablet is not set as a clock terminal. Ask a manager.');
    expect(host.querySelector('a[data-cashier-sign-in]')).toBeNull();
  });

  it('not a tablet (401): today\'s pairing screen, unchanged, with the pasted-token form [kills: the pasted-token path removed]', async () => {
    H.fetch.mockResolvedValue(reply(401, { ok: false, result: 'unpaired' }));
    await openClock();
    expect(text()).toContain('Pair this terminal');
    expect(host.querySelector('textarea[name="token"]')).not.toBeNull();
    expect(text()).not.toContain('not set as a clock terminal');
    expect(H.signOut).not.toHaveBeenCalled();
    expect(host.querySelector('a[data-cashier-sign-in]')).toBeNull();
  });

  it('the server cannot be reached: the pairing screen with one sentence about the connection, nothing signed in', async () => {
    H.fetch.mockRejectedValue(new Error('offline'));
    await openClock();
    expect(text()).toContain('Pair this terminal');
    expect(text()).toContain('Could not reach the server');
    expect(H.signIn).not.toHaveBeenCalled();
  });
});

describe('the two buttons that join a tablet\'s two jobs', () => {
  it('Clock in goes to /clock and Cashier sign-in goes to /sign-in; each is a 44 px tap with a visible focus ring and no arrow', () => {
    act(() => root.render(createElement('div', null, createElement(ClockInButton), createElement(CashierSignInButton))));
    const clock = host.querySelector('a[data-clock-in]') as HTMLAnchorElement;
    const cashier = host.querySelector('a[data-cashier-sign-in]') as HTMLAnchorElement;
    expect(clock.getAttribute('href')).toBe('/clock');
    expect(clock.textContent).toBe('Clock in');
    expect(cashier.getAttribute('href')).toBe('/sign-in');
    expect(cashier.textContent).toBe('Cashier sign-in');
    for (const a of [clock, cashier]) {
      expect(a.className).toContain('min-h-11');
      expect(a.className).toContain('focus-visible:ring-2');
      expect(a.textContent).not.toMatch(/[→←>]/);
    }
  });

  it('which job a tablet has, from its two switches: both, cashier only, clock only, none [kills: a swapped branch]', () => {
    expect(tabletJobs(true, true)).toBe('both');
    expect(tabletJobs(true, false)).toBe('cashier');
    expect(tabletJobs(false, true)).toBe('clock');
    expect(tabletJobs(false, false)).toBe('none');
    expect(NO_JOB_SENTENCE).toBe('This tablet is linked but has no job yet. Ask a manager.');
  });
});
