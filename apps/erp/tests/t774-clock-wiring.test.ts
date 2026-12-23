// @vitest-environment happy-dom
/**
 * T-774 - the pieces are really connected: the layout draws the worker registrar, the registrar asks for the `/clock` scope, and the page runs the update gate
 * (and holds it while FaceClock is part way through).
 */
import { createElement, act, isValidElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ faceBusy: false }));
vi.mock('@shareat/core/env', () => ({ env: () => ({ FIREBASE_STORAGE_BUCKET: 'private' }) }));
vi.mock('@shareat/auth', () => ({ resolvePosTablet: async () => null }));
vi.mock('../src/lib/session', () => ({ readPosTabletToken: async () => null }));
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
  resolveScan: vi.fn(),
  watchMirrors: (_db: unknown, _s: string, on: { config: (c: unknown) => void }) => {
    on.config({ clockMode: 'face', credentialNfc: true });
    return () => undefined;
  },
  mustChooseWorkedAs: () => false,
  watchPending: (_db: unknown, _d: string, on: (s: unknown) => void) => {
    on({ pending: 0, fromCache: false });
    return () => undefined;
  },
  writePunch: vi.fn(),
}));
vi.mock('../src/lib/terminal/face/queue', () => ({ indexedDbQueueStore: { list: async () => [] } }));
vi.mock('../src/app/clock/FaceClock', async () => {
  const { useEffect } = await import('react');
  return {
    FaceClock: ({ onBusy }: { onBusy?: (b: boolean) => void }) => {
      useEffect(() => onBusy?.(H.faceBusy), [onBusy]);
      return null;
    },
  };
});

import ClockLayout from '../src/app/clock/layout';
import { ClockWorker } from '../src/app/clock/ClockWorker';
import ClockTerminalPage from '../src/app/clock/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const posted = vi.fn();
const register = vi.fn(async () => ({ active: { postMessage: vi.fn() } }));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  H.faceBusy = false;
  posted.mockClear();
  register.mockClear();
  vi.stubEnv('NODE_ENV', 'production');
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: { register, controller: {}, addEventListener: vi.fn(), getRegistration: async (scope: string) => (scope === '/clock' ? { waiting: { postMessage: posted } } : undefined) },
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const holds = (node: ReactNode, type: unknown): boolean => {
  if (Array.isArray(node)) return node.some((n) => holds(n, type));
  if (!isValidElement<{ children?: ReactNode }>(node)) return false;
  return node.type === type || holds(node.props.children, type);
};

async function runPage() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await act(async () => root.render(createElement(ClockTerminalPage)));
  await act(async () => void (await vi.advanceTimersByTimeAsync(80_000)));
}

describe('T-774 the clock update and worker are wired', () => {
  it('the layout draws ClockWorker', async () => {
    expect(holds(await ClockLayout({ children: null }), ClockWorker)).toBe(true);
  });

  it('ClockWorker registers clock-sw.js for /clock only', async () => {
    await act(async () => root.render(createElement(ClockWorker)));
    expect(register).toHaveBeenCalledWith(expect.stringMatching(/^\/clock-sw\.js\?v=/), { scope: '/clock', updateViaCache: 'none' });
  });

  it('the page lets a waiting worker in once nothing waits and nobody is using it', async () => {
    await runPage();
    expect(posted).toHaveBeenCalledWith({ type: 'clock-activate-now' });
  });

  it('the page holds it while FaceClock is part way through', async () => {
    H.faceBusy = true;
    await runPage();
    expect(posted).not.toHaveBeenCalled();
  });
});
