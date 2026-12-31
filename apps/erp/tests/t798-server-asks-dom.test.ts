// @vitest-environment happy-dom
/**
 * T-798 - the open table's panel has no guest buttons and no package Cancel; every table picker (Orders, Lobby, Reservations) offers only free tables.
 */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDS, MENU, SNAPSHOT, id, PERSON } from './helpers/t527-menu';

vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/pos', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock('@/app/pos/lobby/actions', () => ({ callEntryAction: vi.fn(), parkWalkInAction: vi.fn(), removeEntryAction: vi.fn(), seatLobbyEntryAction: vi.fn(), setLobbyPausedAction: vi.fn() }));
vi.mock('@/app/pos/_lobby/ClaimsStrip', () => ({ ClaimsStrip: () => null }));
vi.mock('@/app/pos/_shell/RemoteApproval', () => ({ RemoteApprovalField: () => null, useRemoteApproval: () => ({ reset: () => undefined, ask: async () => undefined, state: 'idle' }) }));

import { OrderDialog } from '@/app/pos/_orders/OrderDialogs';
import { Orders } from '@/app/pos/_orders/Orders';
import { OrdersView } from '@/app/pos/_orders/OrdersView';
import { projectOrders, type Tile } from '@/app/pos/_orders/project';
import { Lobby } from '@/app/pos/_lobby/Lobby';
import { Reservations } from '@/app/pos/_reservations/Reservations';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = id(600);
const T = '2026-11-07T09:00:00.000Z';
const open = (sessionId: string, standId: string, standNumber: number, o: { mode?: string; heads?: number } = {}) => ({ sessionId, standId, standNumber, mode: o.mode ?? 'dine_in', headsCashier: o.heads ?? 2, headsServer: null, openedAtDevice: T });
const SEATED = open(A, IDS.stand5, 5);
const ALL = [SEATED, open(id(601), IDS.stand4, 4), open(id(602), IDS.stand7, 7)];
const line = (n: number, kind: string, name: string) => ({ id: id(n), kind, name, qty: 2, unitPrice: '100.00', kitchenStatus: 'queued', servedQty: 0, bundleHeads: null, addedAtDevice: T, discounts: [] });
const PKG = line(700, 'package', 'Unli Grill');
const EXTRA = line(701, 'package', 'Unli Grill (extra head)');
const DISH = line(702, 'item', 'Pork belly');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = () => undefined;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const click = async (el: Element | undefined | null) => {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === text);
const labels = () => [...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? (b.textContent ?? '').trim());

describe('the open table panel', () => {
  const panel = (o: { mode?: string; lines?: unknown[] } = {}) => {
    const stand = open(A, IDS.stand5, 5, { mode: o.mode });
    const view = projectOrders({ openStands: [stand], sessions: { [A]: { session: { id: A, mode: stand.mode, standId: IDS.stand5, status: 'open', headsCashier: 2, headsServer: null }, lines: (o.lines ?? [PKG, EXTRA, DISH]) as never } } }, [], SNAPSHOT);
    const noop = () => undefined;
    return createElement(OrdersView, { readOnly: false, tiles: view.tiles, sessions: view.sessions, selectedSessionId: A, nowMs: Date.parse(T), onSeat: noop, onTakeOut: noop, onSelect: noop, onAddItems: noop, onCancelLine: noop, onPay: noop, voidTable: { onVoid: noop, blockedNote: null } });
  };
  const HELP = 'To change guests or the package, a server taps Request change on the Server tab. You approve it here.';

  it('shows the guests as text with no minus, plus or correction button, and the help circle says who changes them', async () => {
    await render(panel());
    const aside = host.querySelector('aside')!;
    expect(aside.textContent).toContain('2 heads');
    expect(labels().join('|')).not.toMatch(/Fewer|More heads|guest count/);
    expect(aside.querySelector('[role="tooltip"]')?.textContent).toBe(HELP);
  });

  it('a package line and its extra heads have no Cancel; an a la carte line keeps it', async () => {
    await render(panel());
    expect(labels().filter((l) => l.startsWith('Cancel'))).toEqual(['Cancel Pork belly']);
  });

  it('no help circle without a package, or on take-out', async () => {
    await render(panel({ lines: [DISH] }));
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    await render(panel({ mode: 'take_out', lines: [DISH] }));
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('with only the package unserved, Void table is on and Pay waits', async () => {
    await render(panel({ lines: [PKG] }));
    expect(button('Void table')!.disabled).toBe(false);
    expect(button('Pay')!.disabled).toBe(true);
    expect(host.textContent).toContain('1 order is not served yet: Unli Grill. Serve it first.');
  });

  it('with an unserved dish as well, both wait', async () => {
    await render(panel({ lines: [PKG, DISH] }));
    expect(button('Void table')!.disabled).toBe(true);
    expect(button('Pay')!.disabled).toBe(true);
  });
});

const tiles = (stands: ReturnType<typeof open>[]): Tile[] => projectOrders({ openStands: stands, sessions: {} }, [], SNAPSHOT).tiles;
const offered = (scope: ParentNode = host) => [...scope.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim()).filter((t) => ['4', '5', '7', 'Table 4', 'Table 5', 'Table 7'].includes(t)).map((t) => t.replace('Table ', ''));

describe('the seat window', () => {
  const dialog = (o: { stands?: ReturnType<typeof open>[]; openTables?: 'read' | 'waiting' | 'offline'; onSend?: () => Promise<string | null>; picked?: boolean }) =>
    createElement(OrderDialog, { mode: { kind: 'seat' }, menu: MENU, stands: SNAPSHOT.stands, tiles: tiles(o.stands ?? []), onClose: () => undefined, onSend: o.onSend ?? (async () => null), openTables: o.openTables ?? 'read', ...(o.picked ? { prefill: { title: 'Seat a party', heads: 2, byHand: [], cart: [{ itemId: IDS.pork, variantId: IDS.porkV, qty: 1 }] } } : {}) });
  const table = (n: number) => host.querySelector<HTMLButtonElement>(`button[aria-label="Table ${n}"]`);

  it('leaves the taken tables out', async () => {
    await render(dialog({ stands: [SEATED] }));
    expect(offered()).toEqual(['4', '7']);
  });

  it('says so when every table is taken', async () => {
    await render(dialog({ stands: ALL }));
    expect(offered()).toEqual([]);
    expect(host.textContent).toContain('All tables are taken.');
  });

  it('waits for the open tables: none are offered', async () => {
    await render(dialog({ openTables: 'waiting' }));
    expect(offered()).toEqual([]);
    expect(host.textContent).toContain('Waiting for the open tables…');
    expect(host.textContent).not.toContain('All tables are taken.');
  });

  it('offline: offers what this tablet knows is free, and says to check', async () => {
    await render(dialog({ stands: [SEATED], openTables: 'offline' }));
    expect(offered()).toEqual(['4', '7']);
    expect(host.textContent).toContain('Offline: check the table is free.');
  });

  it('a chosen table taken meanwhile is dropped with words, and the picked items stay', async () => {
    await render(dialog({ picked: true }));
    await click(table(5));
    const summary = () => host.querySelector('aside[aria-label="New order summary"]')!.textContent ?? '';
    expect(summary()).toContain('Pork belly');
    await render(dialog({ picked: true, stands: [SEATED] }));
    expect(host.textContent).toContain('Table 5 was just taken. Pick another.');
    expect(summary()).toContain('Pork belly');
    expect(host.querySelector('button[aria-pressed="true"][aria-label^="Table"]')).toBeNull();
    await click(table(4));
    expect(host.textContent).not.toContain('was just taken');
  });

  it('the cashier\'s own Send never reads as somebody else taking the table, though its tile arrives while sending', async () => {
    let finish!: (v: string | null) => void;
    const onSend = () => new Promise<string | null>((r) => (finish = r));
    await render(dialog({ onSend }));
    await click(table(5));
    await click(button('Start order · send to kitchen'));
    await render(dialog({ onSend, stands: [SEATED] }));
    expect(host.textContent).not.toContain('was just taken');
    expect(table(5), 'the chosen table stays put while sending').toBeTruthy();
    await act(async () => finish(null));
    expect(host.textContent).not.toContain('was just taken');
  });
});

const ctx = (o: { openStands?: unknown[] | null; online?: boolean; pendingEvents?: unknown[] } = {}): PosContextValue =>
  ({
    storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: null, online: o.online ?? true, openStands: o.openStands === undefined ? [SEATED] : o.openStands, stateVersion: 1, pendingEvents: o.pendingEvents ?? [],
    held: new Set(['record_sale']), bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined,
    ordersSnapshot: { stands: SNAPSHOT.stands, menu: MENU, reservations: [{ id: id(900), customerName: 'Party A', partySize: 2, reservedFor: '2026-11-07T11:00:00.000Z', status: 'booked', standId: IDS.stand5, held: '0.00', phone: null, note: null }] },
    lobby: { loaded: true, error: null, refresh: async () => undefined, list: { lobbyEnabled: true, paused: false, partyMax: 20, entries: [{ entryId: id(910), code: '1234', displayName: 'Party B', partySize: 2, phone: null, note: null, status: 'waiting', lines: [], joinedAt: T, createdAt: T }] } },
  }) as unknown as PosContextValue;
const within = (el: ReturnType<typeof createElement>, c: PosContextValue) => render(createElement(PosContext.Provider, { value: c }, el));
const queuedSeat = { seq: 1, kind: 'stand.opened', personId: PERSON, occurredAtDevice: T, payload: { sessionId: id(620), mode: 'dine_in', standId: IDS.stand4, headsCashier: 2, openedAtDevice: T } };

describe('Orders, Lobby and Reservations offer only free tables', () => {
  it('Orders: the seat window leaves the taken table out', async () => {
    await within(createElement(Orders), ctx());
    await click(button('Seat a party'));
    expect(offered(host.querySelector('section[aria-label="Table"]')!)).toEqual(['4', '7']);
  });

  it('Orders: online and not yet read, it waits', async () => {
    await within(createElement(Orders), ctx({ openStands: null }));
    await click(button('Seat a party'));
    expect(host.querySelector('section[aria-label="Table"]')!.textContent).toContain('Waiting for the open tables…');
  });

  it('Lobby: the seat window leaves taken tables out, this tablet\'s unsent ones too', async () => {
    await within(createElement(Lobby), ctx({ pendingEvents: [queuedSeat] }));
    await click(host.querySelector('button[aria-label="Seat Party B"]'));
    expect(offered(host.querySelector('section[aria-label="Table"]')!)).toEqual(['7']);
  });

  const seatReservation = async (c: PosContextValue) => {
    await within(createElement(Reservations), c);
    await click(button('Seat'));
    return document.querySelector('dialog[open]') as HTMLElement;
  };

  it('Reservations: a booked table that is taken is not offered, nor one this tablet is still sending', async () => {
    const d = await seatReservation(ctx({ pendingEvents: [queuedSeat] }));
    expect(offered(d)).toEqual(['7']);
  });

  it('Reservations: all taken', async () => {
    const d = await seatReservation(ctx({ openStands: ALL }));
    expect(offered(d)).toEqual([]);
    expect(d.textContent).toContain('All tables are taken.');
  });

  it('Reservations: waiting, then offline with no list after a restart', async () => {
    const c = ctx({ openStands: null });
    const d = await seatReservation(c);
    expect(offered(d)).toEqual([]);
    expect(d.textContent).toContain('Waiting for the open tables…');
    await within(createElement(Reservations), ctx({ openStands: null, online: false }));
    expect(offered(d)).toEqual(['4', '5', '7']);
    expect(d.textContent).toContain('Offline: check the table is free.');
  });
});
