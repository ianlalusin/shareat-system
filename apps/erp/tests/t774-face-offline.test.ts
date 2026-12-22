// @vitest-environment happy-dom
/**
 * T-774 S3 - camera mode on a tablet with no internet. Two cold-start cases: the browser says offline, and the browser still says online (wifi up, internet down) with the
 * one-hour ID token expired, so `getIdToken` rejects. Both must reach the sealed queue, never stick on "Checking".
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  queued: [] as { clientPunchId: string }[],
  fetch: vi.fn(),
}));
vi.mock('firebase/storage', () => ({ ref: () => ({}), uploadBytes: vi.fn() }));
vi.mock('../src/lib/terminal/firebase', () => ({ terminalFirebase: () => ({ db: {} }), terminalStorage: () => ({}) }));
vi.mock('../src/lib/terminal/face/engine', () => ({ loadFaceEngine: async () => ({ read: async () => null, describe: async () => null, dispose: () => undefined }) }));
vi.mock('../src/lib/terminal/face/seal', () => ({ cacheSealKey: vi.fn(), cachedSealKey: () => 'key', sealFaceSecrets: async () => 'sealed' }));
vi.mock('../src/lib/terminal/face/queue', async (actual) => ({
  ...(await actual<typeof import('../src/lib/terminal/face/queue')>()),
  flushQueue: async () => ({ filed: [], filedWithoutPhoto: [], left: 0 }),
  indexedDbQueueStore: {
    put: async (i: { clientPunchId: string }) => void H.queued.push(i),
    list: async () => H.queued,
    remove: async () => undefined,
  },
}));
vi.mock('../src/app/clock/FaceEnrol', () => ({ FaceEnrol: () => null }));

import { FaceClock } from '../src/app/clock/FaceClock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  H.queued.length = 0;
  H.fetch.mockReset();
  H.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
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

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  });
const tap = async (label: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no button "${label}" in: ${host.textContent}`);
  await act(async () => b.click());
};
const expired = async (): Promise<string> => Promise.reject(Object.assign(new Error('Firebase: Error (auth/network-request-failed).'), { code: 'auth/network-request-failed' }));

async function clockIn(online: boolean, getIdToken: () => Promise<string>) {
  await act(async () =>
    root.render(createElement(FaceClock, { deviceId: 'd', storeId: 's', online, roster: [], onShiftCodes: new Set<string>(), getIdToken, photoBucket: null })),
  );
  await settle();
  for (const d of ['1', 'OK', '1', '1', '1', '1', '1', '1']) await tap(d);
  await settle();
}

describe('T-774 S3 camera mode from a cold start with no internet', () => {
  for (const [name, online] of [
    ['the tablet says offline', false],
    ['the tablet says online but nothing answers', true],
  ] as const)
    it(`${name}: ID and PIN reach the camera step, and the punch is sealed and queued`, async () => {
      await clockIn(online, expired);
      // happy-dom has no camera: the step says so and offers the PIN.
      expect(host.textContent).toContain('The camera is not available.');
      await tap('Use PIN');
      await settle();
      expect(H.queued).toHaveLength(1);
      expect(host.textContent).toContain('Saved on this tablet.');
    });

  it('a token refresh that never answers does not hold the person: after the wait the offline path runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await clockIn(true, () => new Promise<string>(() => undefined));
      expect(host.textContent).toContain('Checking');
      await act(async () => void (await vi.advanceTimersByTimeAsync(4100)));
      expect(host.textContent).toContain('The camera is not available.');
    } finally {
      vi.useRealTimers();
    }
  });
});
