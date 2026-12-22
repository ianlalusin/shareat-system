// @vitest-environment happy-dom
/**
 * The screens that used to poll on their own clock now refetch when `/api/pos/state`'s `x-pos-signals` fingerprint for them CHANGES (and only then), with a 60 s safety beat.
 * Rendered for real in happy-dom with a fake `PosContext`. Also: a hidden tab keeps diner check-in open with a stamp-only beat (never a list).
 */
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listPhoneRequestsAction: vi.fn(),
  listPhoneServiceAction: vi.fn(),
  listLobbyAction: vi.fn(),
  stampLobbySeenAction: vi.fn(),
  listBirthdaysAction: vi.fn(),
}));

vi.mock('../src/app/pos/refills/actions', () => ({
  acknowledgePhoneCallAction: vi.fn(),
  closePhoneBillRequestAction: vi.fn(),
  confirmPhoneGrillerAction: vi.fn(),
  confirmPhoneRequestAction: vi.fn(),
  declinePhoneGrillerAction: vi.fn(),
  declinePhoneRequestAction: vi.fn(),
  listPhoneRequestsAction: mocks.listPhoneRequestsAction,
  listPhoneServiceAction: mocks.listPhoneServiceAction,
}));
vi.mock('../src/app/pos/lobby/actions', () => ({
  listLobbyAction: mocks.listLobbyAction,
  stampLobbySeenAction: mocks.stampLobbySeenAction,
  approvedClaimsForSessionAction: vi.fn(),
  listBirthdaysAction: mocks.listBirthdaysAction,
  acceptBirthdayAction: vi.fn(),
  declineBirthdayAction: vi.fn(),
  markBirthdayPlayedAction: vi.fn(),
}));
vi.mock('../src/app/pos/_payment/GrillerConfirm', () => ({ GrillerConfirm: () => null }));
vi.mock('../src/lib/action-failure', () => ({ actionFailureSentence: () => 'Failed', isNavigating: () => false }));

import { PhoneRequests } from '../src/app/pos/_orders/PhoneRequests';
import { BirthdayPrompt } from '../src/app/pos/_lobby/BirthdayPrompt';
import { useLobbyPoll } from '../src/app/pos/_lobby/use-lobby-poll';
import { createLobbyPoller } from '../src/app/pos/_lobby/logic';
import { PosContext, type PosContextValue } from '../src/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const ctx = (pollSignals: PosContextValue['pollSignals']) => ({ pollSignals }) as unknown as PosContextValue;
const setVisibility = (v: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
const EMPTY_LOBBY = { ok: true as const, lobbyEnabled: true, paused: false, partyMax: 10, entries: [] };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setVisibility('visible');
  mocks.listPhoneRequestsAction.mockResolvedValue({ ok: true, rows: [] });
  mocks.listPhoneServiceAction.mockResolvedValue({ ok: true, rows: [], grillerAmount: null });
  mocks.listLobbyAction.mockResolvedValue(EMPTY_LOBBY);
  mocks.stampLobbySeenAction.mockResolvedValue({ ok: true, stamped: true });
  mocks.listBirthdaysAction.mockResolvedValue({ ok: true, birthdays: [] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('refetch only when the signal changes', () => {
  it('PhoneRequests refetches when the p fingerprint changes and not when it repeats [kills: a screen that ignores the signal, a screen that refetches on every poll]', async () => {
    const render = (p: string) => root.render(h(PosContext.Provider, { value: ctx({ p }) }, h(PhoneRequests, { storeId: 's1', online: true, version: 1 })));
    await act(async () => { render('0:|0:'); await flush(); });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(1);
    await act(async () => { render('0:|0:'); await flush(); });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(1);
    await act(async () => { render('1:2026-12-22 10:00:00+00|0:'); await flush(); });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(2);
  });

  it('BirthdayPrompt refetches when the b fingerprint changes and not when it repeats [kills: a prompt that ignores the signal]', async () => {
    const render = (b: string) => root.render(h(PosContext.Provider, { value: ctx({ b }) }, h(BirthdayPrompt, { storeId: 's1', online: true, reasons: [] })));
    await act(async () => { render('0:0::'); await flush(); });
    const first = mocks.listBirthdaysAction.mock.calls.length;
    expect(first).toBeGreaterThanOrEqual(1);
    await act(async () => { render('0:0::'); await flush(); });
    expect(mocks.listBirthdaysAction).toHaveBeenCalledTimes(first);
    await act(async () => { render('1:0:2026-12-22 10:00:00+00:'); await flush(); });
    expect(mocks.listBirthdaysAction).toHaveBeenCalledTimes(first + 1);
  });

  function LobbyProbe({ signal }: { signal: string | null }) {
    useLobbyPoll({ enabled: true, storeId: 's1', signal });
    return null;
  }

  it('the lobby hook refetches when the l fingerprint changes and not when it repeats [kills: a hook that ignores the signal]', async () => {
    await act(async () => { root.render(h(LobbyProbe, { signal: '11:0:0::' })); await flush(); });
    const first = mocks.listLobbyAction.mock.calls.length;
    expect(first).toBeGreaterThanOrEqual(1);
    await act(async () => { root.render(h(LobbyProbe, { signal: '11:0:0::' })); await flush(); });
    expect(mocks.listLobbyAction).toHaveBeenCalledTimes(first);
    await act(async () => { root.render(h(LobbyProbe, { signal: '11:1:0:2026-12-22 10:00:00+00:' })); await flush(); });
    expect(mocks.listLobbyAction).toHaveBeenCalledTimes(first + 1);
  });
});

describe('a hidden tab keeps diner check-in open', () => {
  it('the poller beat lists when visible and ONLY stamps when hidden [kills: a hidden beat that lists, a hidden beat that does nothing]', async () => {
    const list = vi.fn(async () => EMPTY_LOBBY);
    const stamp = vi.fn(async () => ({ ok: true }));
    const poller = createLobbyPoller({ list, apply: () => undefined, stamp });
    poller.beat(false);
    await flush();
    expect(stamp).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
    poller.beat(true);
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    expect(stamp).toHaveBeenCalledTimes(1);
  });

  it('a failing stamp never throws out of the beat', async () => {
    const poller = createLobbyPoller({ list: async () => EMPTY_LOBBY, apply: () => undefined, stamp: async () => { throw new Error('offline'); } });
    expect(() => poller.beat(false)).not.toThrow();
    await flush();
  });

  function LobbyProbe() {
    useLobbyPoll({ enabled: true, storeId: 's1', signal: '11:0:0::' });
    return null;
  }

  it('the hook: on the 60 s beat a hidden tab stamps once and never lists; a visible one lists [kills: the hidden tab going silent]', async () => {
    vi.useFakeTimers();
    await act(async () => { root.render(h(LobbyProbe)); await flush(); });
    const listed = mocks.listLobbyAction.mock.calls.length;
    setVisibility('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.stampLobbySeenAction).toHaveBeenCalledTimes(1);
    expect(mocks.listLobbyAction).toHaveBeenCalledTimes(listed);
    setVisibility('visible');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.listLobbyAction).toHaveBeenCalledTimes(listed + 1);
    expect(mocks.stampLobbySeenAction).toHaveBeenCalledTimes(1);
  });
});
