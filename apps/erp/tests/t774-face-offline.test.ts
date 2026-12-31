// @vitest-environment happy-dom
/**
 * T-774 S3 - camera mode on a tablet with no internet. Two cold-start cases: the browser says offline, and the browser still says online (wifi up, internet down) with the
 * one-hour ID token expired, so `getIdToken` rejects. Both must reach the sealed queue, never stick on "Checking".
 * With no fresh answer from the server the tablet never guesses in or out: the person chooses, and the queued punch carries that choice.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MirroredRoster } from '../src/lib/terminal/lane';

interface Queued {
  clientPunchId: string;
  event: { assertedIntent: string; workedAs?: string };
}
const H = vi.hoisted(() => ({
  queued: [] as unknown[],
  cipher: 'sealed' as string | null,
  putFails: false,
  fetch: vi.fn(),
}));
vi.mock('firebase/storage', () => ({ ref: () => ({}), uploadBytes: vi.fn() }));
vi.mock('../src/lib/terminal/firebase', () => ({ terminalFirebase: () => ({ db: {} }), terminalStorage: () => ({}) }));
vi.mock('../src/lib/terminal/face/engine', () => ({ loadFaceEngine: async () => ({ read: async () => null, describe: async () => null, dispose: () => undefined }) }));
vi.mock('../src/lib/terminal/face/seal', () => ({ cacheSealKey: vi.fn(), cachedSealKey: () => 'key', sealFaceSecrets: async () => H.cipher }));
vi.mock('../src/lib/terminal/face/queue', async (actual) => ({
  ...(await actual<typeof import('../src/lib/terminal/face/queue')>()),
  flushQueue: async () => ({ filed: [], filedWithoutPhoto: [], left: 0 }),
  indexedDbQueueStore: {
    put: async (i: unknown) => {
      if (H.putFails) throw new Error('storage full');
      H.queued.push(i);
    },
    list: async () => H.queued,
    remove: async () => undefined,
  },
}));
vi.mock('../src/app/clock/FaceEnrol', () => ({ FaceEnrol: () => null }));

import { FaceClock } from '../src/app/clock/FaceClock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ANA: MirroredRoster = { employmentId: 'e-ana', staffCode: 'SE-001', displayName: 'Ana Cruz', position: 'Server' };
const BEN: MirroredRoster = { employmentId: 'e-ben', staffCode: 'SE-002', displayName: 'Ben Diaz', position: 'Slicer', isSlicer: true };

const queued = () => H.queued as Queued[];
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  H.queued.length = 0;
  H.cipher = 'sealed';
  H.putFails = false;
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
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  });
const button = (label: string) => [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === label);
const tap = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no button "${label}" in: ${host.textContent}`);
  await act(async () => b.click());
  await settle();
};
const text = () => host.textContent ?? '';
const coded = (code: string) => async (): Promise<string> => Promise.reject(Object.assign(new Error(`Firebase: Error (${code}).`), { code }));
const expired = coded('auth/network-request-failed');
const token = async () => 'tok';

async function enter(
  o: { online?: boolean; getIdToken?: () => Promise<string>; roster?: MirroredRoster[]; onShift?: string[]; id?: string; onBusy?: (b: boolean) => void } = {},
) {
  await act(async () =>
    root.render(
      createElement(FaceClock, {
        deviceId: 'd',
        storeId: 's',
        online: o.online ?? false,
        roster: o.roster ?? [ANA],
        onShiftCodes: new Set(o.onShift ?? []),
        getIdToken: o.getIdToken ?? expired,
        photoBucket: null,
        ...(o.onBusy ? { onBusy: o.onBusy } : {}),
      }),
    ),
  );
  await settle();
  for (const d of [...(o.id ?? '1'), 'OK', '1', '1', '1', '1', '1', '1']) await tap(d);
}

/** happy-dom has no camera: the camera step says so and offers the PIN. */
async function finishByPin() {
  expect(text()).toContain('The camera is not available.');
  await tap('Use PIN');
}

describe('T-774 S3 camera mode from a cold start with no internet', () => {
  for (const [name, online] of [
    ['the tablet says offline', false],
    ['the tablet says online but nothing answers', true],
  ] as const)
    it(`${name}: ID and PIN reach the camera step, and the punch is sealed and queued`, async () => {
      await enter({ online, roster: [ANA, BEN], id: '2' });
      await tap('Clock in');
      await tap('Slicer');
      await finishByPin();
      expect(queued()).toHaveLength(1);
      expect(queued()[0]!.event).toMatchObject({ assertedIntent: 'in', workedAs: 'slicer' });
      expect(text()).toContain('Saved on this tablet.');
    });

  it('a token refresh that never answers does not hold the person: after the wait the offline path runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await enter({ online: true, getIdToken: () => new Promise<string>(() => undefined) });
    expect(text()).toContain('Checking');
    await act(async () => void (await vi.advanceTimersByTimeAsync(4100)));
    expect(button('Clock out')).toBeDefined();
  });
});

describe('T-774 audit 1: with no answer the person says in or out', () => {
  it.each([
    ['offline', { online: false }],
    ['the token is refused for lack of network', { online: true }],
    ['the server does not answer "who is this"', { online: true, getIdToken: token }],
  ])('%s: a clock-out is queued as out and says so, though the mirror shows nobody on shift', async (_n, o) => {
    await enter(o);
    expect(queued()).toHaveLength(0);
    await tap('Clock out');
    await finishByPin();
    expect(queued().map((q) => q.event.assertedIntent)).toEqual(['out']);
    expect(text()).toContain('Clocked out.');
    expect(text()).not.toContain('Clocked in');
  });

  it('a mirror that says on shift does not decide: Clock in is still honoured', async () => {
    await enter({ onShift: ['SE-001'] });
    await tap('Clock in');
    await finishByPin();
    expect(queued()[0]!.event.assertedIntent).toBe('in');
  });

  it('no choice in 30 seconds records nothing and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await enter();
    expect(button('Clock in')).toBeDefined();
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_100)));
    expect(button('Clock in')).toBeUndefined();
    expect(text()).toContain('nothing was recorded');
    expect(queued()).toHaveLength(0);
  });

  it('when the server answers "who is this" there is no extra question', async () => {
    H.fetch.mockImplementation(async (url: string) => {
      if (url !== '/api/clock/face/begin') throw new TypeError('Failed to fetch');
      return { status: 200, ok: true, json: async () => ({ ok: true, firstName: 'Ana', employmentId: 'e-ana', enrolled: true, challenge: { kind: 'blink', nonce: 'n', seconds: 8 } }) };
    });
    await enter({ online: true, getIdToken: token });
    expect(button('Clock out')).toBeUndefined();
    expect(text()).toContain('The camera is not available.');
  });
});

describe('T-774 audit 2: the slicer question with no answer', () => {
  it.each([
    ['2', 'Slicer', 'slicer'],
    ['002', 'Regular staff', 'regular'],
  ])('Employee ID %s is found in the roster: asked, and %s is queued', async (id, label, workedAs) => {
    await enter({ roster: [ANA, BEN], id });
    await tap('Clock in');
    expect(text()).toContain('Ben Diaz');
    expect(queued()).toHaveLength(0);
    await tap(label);
    await finishByPin();
    expect(queued()[0]!.event).toMatchObject({ assertedIntent: 'in', workedAs });
  });

  it('a found person who is not a slicer is not asked', async () => {
    await enter({ roster: [ANA, BEN], id: '1' });
    await tap('Clock in');
    expect(button('Slicer')).toBeUndefined();
  });

  it('clocking out is never asked', async () => {
    await enter({ roster: [BEN], id: '2' });
    await tap('Clock out');
    expect(button('Slicer')).toBeUndefined();
  });

  it('an ID the roster does not know is asked when the store has a slicer', async () => {
    await enter({ roster: [ANA, BEN], id: '9' });
    await tap('Clock in');
    expect(button('Slicer')).toBeDefined();
  });

  it('an ID the roster does not know is not asked when the store has no slicer', async () => {
    await enter({ roster: [ANA], id: '9' });
    await tap('Clock in');
    expect(button('Slicer')).toBeUndefined();
    expect(text()).toContain('The camera is not available.');
  });

  it('an unanswered slicer question records nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await enter({ roster: [BEN], id: '2' });
    await tap('Clock in');
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_100)));
    expect(button('Slicer')).toBeUndefined();
    expect(text()).toContain('nothing was recorded');
    expect(queued()).toHaveLength(0);
  });
});

describe('T-774 audit 3: one person files one punch', () => {
  const taps = async (label: string) => {
    const b = button(label)!;
    await act(async () => {
      b.click();
      b.click();
    });
    await settle();
  };

  it('two taps before the screen changes queue one punch', async () => {
    await enter();
    await tap('Clock in');
    await taps('Use PIN');
    expect(queued()).toHaveLength(1);
  });

  it('the screen leaves the tappable stage at once, while the token is still awaited', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    await enter({ online: true, getIdToken: () => (calls++ < 2 ? Promise.resolve('tok') : new Promise<string>(() => undefined)) });
    await tap('Clock in');
    await tap('Use PIN');
    expect(button('Use PIN')).toBeUndefined();
    expect(text()).toContain('Checking');
    // run the wait out here, so its punch cannot land in a later test
    await act(async () => void (await vi.advanceTimersByTimeAsync(4100)));
    await settle();
    expect(queued()).toHaveLength(1);
  });

  it('a tablet that cannot seal yet records nothing and still lets the manager try', async () => {
    H.cipher = null;
    await enter();
    await tap('Clock in');
    await tap('Use PIN');
    expect(text()).toContain('cannot save a clock-in');
    H.cipher = 'sealed';
    await tap('Manager');
    for (const d of ['3', 'OK', '2', '2', '2', '2', '2', '2']) await tap(d);
    expect(queued()).toHaveLength(1);
  });

  it('a punch that cannot be saved says so and does not stick on Checking', async () => {
    H.putFails = true;
    await enter();
    await tap('Clock in');
    await tap('Use PIN');
    expect(text()).toContain('could not be saved');
    expect(text()).not.toContain('Checking');
  });
});

describe('T-774 audit nits', () => {
  it('a disabled tablet is not told the punch is saved', async () => {
    await enter({ online: true, getIdToken: coded('auth/user-disabled') });
    expect(button('Clock in')).toBeUndefined();
    expect(text()).toContain('could not check its sign-in');
    expect(queued()).toHaveLength(0);
  });

  it('a tablet disabled between the PIN and the send saves nothing', async () => {
    let calls = 0;
    await enter({ online: true, getIdToken: () => (calls++ < 2 ? Promise.resolve('tok') : coded('auth/user-disabled')()) });
    await tap('Clock in');
    await tap('Use PIN');
    expect(queued()).toHaveLength(0);
    expect(text()).toContain('could not check its sign-in');
    expect(text()).not.toContain('Saved on this tablet');
  });

  it('tells the update gate while someone is part way through, and when they are done', async () => {
    const seen: boolean[] = [];
    const onBusy = (b: boolean) => void seen.push(b);
    await enter({ onBusy });
    expect(seen.at(-1)).toBe(true);
    await tap('Clock in');
    const cancelBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Cancel')!;
    await act(async () => cancelBtn.click());
    expect(seen.at(-1)).toBe(false);
  });
});
