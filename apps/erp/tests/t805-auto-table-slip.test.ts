// @vitest-environment happy-dom
/**
 * T-805 slice 3 - the table's slip prints by itself when the server says a dine-in table of this tablet has started. The logic first, then its one
 * wiring into the shell's results handler (a single slot, so it shares it with the refusal notices).
 */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDS, id, PERSON } from './helpers/t527-menu';

const h = vi.hoisted(() => ({
  meta: new Map<string, unknown>(),
  mode: 'plugin' as 'plugin' | 'browser',
  asked: [] as { storeId: string; sessionId: string }[],
  answer: null as unknown,
  hang: false,
  printed: [] as { code: string }[],
  result: 'printed' as 'printed' | 'failed',
  reason: '' as string,
  handler: null as null | ((sent: unknown[], results: unknown[]) => void),
  handlers: 0,
  signedOut: false,
  offlineActor: null as null | Record<string, unknown>,
  snapshot: null as unknown,
}));
vi.mock('@/lib/pos-device', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getMeta: async (k: string) => (h.meta.get(k) as never) ?? null,
  setMeta: async (k: string, v: unknown) => void h.meta.set(k, v),
}));
vi.mock('@/lib/pos-print/adapter', () => ({
  printerMode: () => h.mode,
  printTableSlip: async (view: { code: string }) => {
    h.printed.push(view);
    return h.result;
  },
  printFailedNotice: (base: string) => (h.reason ? `${h.reason} ${base}` : base),
  printLines: async () => 'printed',
  lastPrintFailure: () => null,
}));
vi.mock('@/app/pos/table-code/actions', () => ({
  tableCodeAction: (input: { storeId: string; sessionId: string }) => {
    h.asked.push(input);
    return h.hang ? new Promise(() => undefined) : Promise.resolve(h.answer);
  },
  newTableCodeAction: vi.fn(),
}));

vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/pos', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock('@/app/sign-in/actions', () => ({ signOutAction: vi.fn() }));
vi.mock('@/app/pos/_shell/use-pos-state', () => ({ usePosState: () => ({ body: null, failures: 0, online: true, ...(h.signedOut ? { signedOut: true } : {}) }) }));
vi.mock('@/app/pos/_shell/use-device-sync', () => {
  const setResultsHandler = (fn: ((sent: unknown[], results: unknown[]) => void) | null) => {
    h.handler = fn;
    if (fn) h.handlers += 1;
  };
  return {
    useDeviceSync: () => ({
      offlineActor: h.offlineActor, setOfflineActor: () => undefined, pending: 0, sending: false, conflicts: 0, clearConflicts: () => undefined, needsInternet: false, unpaired: false,
      pendingEvents: [], ordersSnapshot: h.snapshot, requestDrain: () => undefined, setResultsHandler,
    }),
  };
});
vi.mock('@/app/pos/_shell/SwitchCashierDialog', () => ({ SwitchCashierDialog: () => null }));
vi.mock('@/app/pos/_lobby/use-lobby-poll', () => ({ useLobbyPoll: () => ({ list: null, loaded: false, error: null, refresh: async () => undefined }) }));
vi.mock('@/app/pos/_lobby/BirthdayPrompt', () => ({ BirthdayPrompt: () => null }));

import { seatEvent } from '@/app/pos/_orders/payloads';
import { reservationSeatedEvent, seatTableEvent } from '@/app/pos/_reservations/logic';
import { AUTO_SLIP_LINK_WAIT_MS, AUTO_SLIP_MAX_AGE_MS, TABLE_SLIP_FAILED, autoPrintTableSlips } from '@/app/pos/_shell/auto-table-slip';
import { PosShell } from '@/app/pos/_shell/PosShell';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORE = id(1);
const S1 = id(600);
const S2 = id(601);
const VIEW = { code: 'QX7M2K', version: 1, expiresAt: '2027-01-02T06:30:00.000Z', joinUrl: 'https://customer.shareat.net/join?t=x', tableLabel: 'Stand 4', storeName: 'Sample Store' };

const opened = (seq: number, sessionId = S1, over: { mode?: string; at?: Date } = {}) => {
  const at = (over.at ?? new Date()).toISOString();
  return { seq, kind: 'stand.opened' as const, personId: PERSON, occurredAtDevice: at, payload: { sessionId, mode: over.mode ?? 'dine_in', standId: IDS.stand5, headsCashier: 2, openedAtDevice: at, lines: [] } };
};
const result = (seq: number, status = 'applied') => ({ seq, status }) as never;
let notices: string[];
const run = (sent: unknown[], results: unknown[], over: Partial<Parameters<typeof autoPrintTableSlips>[2]> = {}) =>
  autoPrintTableSlips(sent as never, results as never, { storeId: STORE, on: true, signedIn: true, notify: (m) => notices.push(m), ...over });

beforeEach(() => {
  h.meta.clear();
  h.mode = 'plugin';
  h.asked = [];
  h.answer = { ok: true, view: VIEW };
  h.hang = false;
  h.printed = [];
  h.result = 'printed';
  h.reason = '';
  h.handler = null;
  h.handlers = 0;
  h.signedOut = false;
  h.offlineActor = null;
  h.snapshot = { stands: [], menu: { categories: [], items: [] }, payment: { store: { autoPrintTableCode: true } } };
  notices = [];
});

describe('when a table starts', () => {
  it('an applied dine-in table asks for its code and prints once; the same answer again prints nothing', async () => {
    await run([opened(1)], [result(1)]);
    expect(h.asked).toEqual([{ storeId: STORE, sessionId: S1 }]);
    expect(h.printed).toEqual([VIEW]);
    await run([opened(1)], [result(1)]);
    await run([opened(1)], [result(1, 'duplicate')]);
    expect(h.printed).toHaveLength(1);
    expect(notices).toEqual([]);
  });

  it('a "duplicate" after a lost answer means the server holds the table: it prints', async () => {
    await run([opened(1)], [result(1, 'duplicate')]);
    expect(h.printed).toHaveLength(1);
  });

  it('two answers arriving together still print one slip [kills: check and remember not in turn]', async () => {
    await Promise.all([run([opened(1)], [result(1)]), run([opened(1)], [result(1, 'duplicate')])]);
    expect(h.printed).toHaveLength(1);
  });

  it('remembers across a reload, keeping the last 200', async () => {
    await run([opened(1)], [result(1)]);
    vi.resetModules();
    const fresh = await import('@/app/pos/_shell/auto-table-slip');
    await fresh.autoPrintTableSlips([opened(1)], [result(1)], { storeId: STORE, on: true, signedIn: true, notify: (m) => notices.push(m) });
    expect(h.printed).toHaveLength(1);
    const [key] = [...h.meta.keys()];
    h.meta.set(key!, Array.from({ length: 200 }, (_, i) => `s${i}`));
    await run([opened(2, S2)], [result(2)]);
    const kept = h.meta.get(key!) as string[];
    expect(kept).toHaveLength(200);
    expect(kept.at(-1)).toBe(S2);
    expect(kept).not.toContain('s0');
  });

  it.each([
    ['take-out', () => run([opened(1, S1, { mode: 'take_out' })], [result(1)])],
    ['the switch off', () => run([opened(1)], [result(1)], { on: false })],
    ['retry', () => run([opened(1)], [result(1, 'retry')])],
    ['conflict', () => run([opened(1)], [result(1, 'conflict')])],
    ['quarantined', () => run([opened(1)], [result(1, 'quarantined')])],
    ['signed out or an offline sign-in', () => run([opened(1)], [result(1)], { signedIn: false })],
    ['a table started more than 15 minutes ago', () => run([opened(1, S1, { at: new Date(Date.now() - AUTO_SLIP_MAX_AGE_MS - 1000) })], [result(1)])],
    ['an event that is no table', () => run([{ ...opened(1), kind: 'lines.added' }], [result(1)])],
    ['a browser', () => ((h.mode = 'browser'), run([opened(1)], [result(1)]))],
  ])('%s prints nothing and says nothing', async (_name, go) => {
    await go();
    expect(h.asked).toEqual([]);
    expect(h.printed).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('a table started 14 minutes ago still prints', async () => {
    await run([opened(1, S1, { at: new Date(Date.now() - 14 * 60_000) })], [result(1)]);
    expect(h.printed).toHaveLength(1);
  });

  it('the diner app off is silent; another refusal says the slip did not print', async () => {
    h.answer = { ok: false, error: "Ordering from your phone isn't on at this store.", noSlip: true };
    await run([opened(1)], [result(1)]);
    expect(notices).toEqual([]);
    h.answer = { ok: false, error: 'Something else.' };
    await run([opened(2, S2)], [result(2)]);
    expect(notices).toEqual([TABLE_SLIP_FAILED]);
    expect(h.printed).toEqual([]);
  });

  it('a redirect answer says nothing', async () => {
    h.answer = undefined;
    await run([opened(1)], [result(1)]);
    expect(h.printed).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('a printer failure gives the printer\'s own reason, then what to do', async () => {
    h.result = 'failed';
    h.reason = 'No printer chosen yet. Open the Printer screen and pick one.';
    await run([opened(1)], [result(1)]);
    expect(notices).toEqual(['No printer chosen yet. Open the Printer screen and pick one. The table QR did not print. Open Table code to print it.']);
  });

  it('a link that has not answered in 6 seconds is given up, and no old printer reason is shown', async () => {
    vi.useFakeTimers();
    try {
      h.hang = true;
      h.reason = 'Printer is out of paper.';
      const done = run([opened(1)], [result(1)]);
      await vi.advanceTimersByTimeAsync(AUTO_SLIP_LINK_WAIT_MS - 1);
      expect(notices).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(notices).toEqual([TABLE_SLIP_FAILED]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a lobby party and a reservation both print: the events their screens send', async () => {
    const now = new Date();
    const lobby = seatEvent({ personId: PERSON, now, newId: () => S1, menu: { categories: [], items: [] }, standId: IDS.stand5, heads: 2, cart: [] } as never);
    const stand = seatTableEvent({ personId: PERSON, now, sessionId: S2, standId: IDS.stand5, heads: 2 });
    const link = reservationSeatedEvent({ personId: PERSON, now, reservationId: id(5), sessionId: S2 });
    await run([{ seq: 1, ...lobby }, { seq: 2, ...stand }, { seq: 3, ...link }], [result(1), result(2), result(3)]);
    expect(h.asked.map((a) => a.sessionId)).toEqual([S1, S2]);
    expect(h.printed).toHaveLength(2);
  });
});

describe('in the shell', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
    (window as unknown as { Capacitor?: unknown }).Capacitor = undefined;
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const mount = () =>
    act(async () => root.render(createElement(PosShell, { person: { personId: PERSON, displayName: 'Test Cashier' }, heldPos: ['record_sale'], stores: [{ id: STORE, name: 'Sample Store' }], pairedStoreId: STORE, erpHref: null, children: createElement('p', null, 'page') })));
  const send = (sent: unknown[], results: unknown[]) =>
    act(async () => {
      h.handler!(sent, results);
      await new Promise((r) => setTimeout(r, 20));
    });

  it('one batch with a refused event and an opened table gives both the notice and the slip', async () => {
    await mount();
    const refused = { seq: 1, kind: 'heads.set', personId: PERSON, occurredAtDevice: new Date().toISOString(), payload: { sessionId: id(700), headsCashier: 1 } };
    await send([refused, opened(2)], [result(1, 'quarantined'), result(2)]);
    expect(host.querySelectorAll('[role="status"], [role="alert"], button').length).toBeGreaterThan(0);
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'OK')).toHaveLength(1);
    expect(h.printed).toHaveLength(1);
    expect(h.handlers, 'one handler, not a second one that replaces the notices').toBe(1);
  });

  it('a print failure shows on the shell, and the order is not touched', async () => {
    h.result = 'failed';
    await mount();
    await send([opened(1)], [result(1)]);
    expect(host.textContent).toContain(TABLE_SLIP_FAILED);
  });

  it.each([
    ['signed out', () => void (h.signedOut = true)],
    ['an offline sign-in', () => void (h.offlineActor = { personId: 'other', displayName: 'Offline Cashier', posCapabilities: ['record_sale'] })],
    ['the switch off in the snapshot', () => void (h.snapshot = { stands: [], menu: { categories: [], items: [] }, payment: { store: { autoPrintTableCode: false } } })],
    ['no snapshot read yet', () => void (h.snapshot = null)],
  ])('%s prints nothing', async (_name, set) => {
    set();
    await mount();
    await send([opened(1)], [result(1)]);
    expect(h.asked).toEqual([]);
    expect(h.printed).toEqual([]);
  });
});
