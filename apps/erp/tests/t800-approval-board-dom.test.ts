// @vitest-environment happy-dom
/**
 * T-800 - the approval box asks for a manager's passcode when the package was served; the kitchen board shows one row for one group's package, serves it in one tap and does not beep when only the guests change.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const preview = vi.fn();
const decide = vi.fn();
vi.mock('@/app/pos/refills/actions', () => ({ previewChangeAction: (i: unknown) => preview(i), decideChangeAction: (i: unknown) => decide(i) }));
const KITCHEN = vi.hoisted(() => ({ serve: vi.fn(), serveAll: vi.fn(), beep: vi.fn() }));
vi.mock('@/app/pos/kitchen/actions', () => ({ serveLineAction: (i: unknown) => KITCHEN.serve(i), serveAllAction: (i: unknown) => KITCHEN.serveAll(i), cancelLineAction: vi.fn(), recentlyServedAction: vi.fn() }));
vi.mock('@/app/pos/_kitchen/new-ticket-sound', async (real) => ({ ...(await real<object>()), createSound: () => ({ ready: () => true, turnOn: async () => true, beep: KITCHEN.beep }) }));

import { ApprovalQueue, type ChangeRequestRow } from '@/app/pos/_orders/ApprovalQueue';
import { buildKitchenCards, rowKeyOf, stationCounts, type KitchenTicket } from '@/app/pos/_kitchen/cards';
import { KitchenBoard } from '@/app/pos/_kitchen/KitchenBoard';
import { Kitchen } from '@/app/pos/_kitchen/Kitchen';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';
import { newTicketLineIds } from '@/app/pos/_kitchen/new-ticket-sound';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  preview.mockReset();
  decide.mockReset();
  for (const f of Object.values(KITCHEN)) f.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === text) as HTMLButtonElement;
const click = async (el: Element) => act(async () => (el as HTMLElement).click());
const pinBox = () => host.querySelector('input[type="password"]') as HTMLInputElement | null;
const type = (value: string) =>
  act(async () => {
    const el = pinBox()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

const ROW: ChangeRequestRow = { id: 'r1', sessionId: 's1', kind: 'heads', requestedHeads: 2, requestedPackageName: null, currentPackageName: null, reasonLabel: 'Guest request', reasonNote: null, requestedByName: 'Sam', standNumber: 5, standName: null, billedHeads: 3 };
const open = async (needsManager: boolean) => {
  preview.mockResolvedValue({ ok: true, blocked: null, notes: [], needsManager });
  await render(createElement(ApprovalQueue, { storeId: 'st', rows: [ROW], online: true }));
  await click(button('Approve'));
};

describe('the approval box', () => {
  it('no field when a manager is not needed, and no passcode is sent', async () => {
    decide.mockResolvedValue({ ok: true, wrote: true });
    await open(false);
    expect(pinBox()).toBeNull();
    await click(button('Yes, approve'));
    expect(decide).toHaveBeenCalledWith({ storeId: 'st', requestId: 'r1', decision: 'approve' });
  });

  it('with needsManager the button waits for the passcode; a refused one keeps the box open, empty, with the sentence', async () => {
    decide.mockResolvedValue({ ok: false, error: 'That PIN cannot approve this.' });
    await open(true);
    expect(pinBox()).not.toBeNull();
    expect(button('Yes, approve').disabled).toBe(true);
    await type('123456');
    expect(button('Yes, approve').disabled).toBe(false);
    await click(button('Yes, approve'));
    expect(decide).toHaveBeenCalledWith({ storeId: 'st', requestId: 'r1', decision: 'approve', pin: '123456' });
    expect(host.textContent).toContain('That PIN cannot approve this.');
    expect(pinBox()!.value).toBe('');
    expect(button('Yes, approve').disabled).toBe(true);
  });

  it('closing the box clears the passcode, by Cancel or by opening another request', async () => {
    await open(true);
    await type('123456');
    await click(button('Cancel'));
    await click(button('Approve'));
    expect(pinBox()!.value).toBe('');

    await render(createElement(ApprovalQueue, { storeId: 'st', rows: [ROW, { ...ROW, id: 'r2', standNumber: 6 }], online: true }));
    await type('123456');
    await click(host.querySelector('[aria-label="Approve, Stand 6"]')!);
    expect(host.querySelector('[data-request="r2"] input[type="password"]')).not.toBeNull();
    expect(pinBox()!.value).toBe('');
  });
});

const T0 = '2026-11-07T09:00:00.000Z';
const T1 = '2026-11-07T09:20:00.000Z';
const ticket = (lineId: string, o: Partial<KitchenTicket> = {}): KitchenTicket => ({ lineId, sessionId: 's1', standNumber: 5, sessionMode: 'dine_in', kind: 'package', name: 'Family Pack (up to 6)', qty: 1, note: null, stationId: 'g', addedAtDevice: T0, ...o });
const GROUP = { guests: 8, groupKey: 's1:v1' };
const BUNDLE = ticket('a', GROUP);
const EXTRA = ticket('b', { ...GROUP, name: 'Family Pack (up to 6) - extra head', qty: 2, addedAtDevice: T1 });
const STATIONS = [{ id: 'g', name: 'Grill', slaMinutes: 10 }];
const NOW = Date.parse(T1) + 60_000;

describe('one row for one package order', () => {
  it('a bundle and its extra heads are one row with the guests, no quantity, the oldest time', () => {
    const [card] = buildKitchenCards([EXTRA, BUNDLE], { stations: STATIONS, nowMs: NOW });
    expect(card!.lines).toEqual([{ lineId: 'a', lineIds: ['a', 'b'], name: 'Family Pack, 8 guests', qty: 1, note: null, tag: null, stationId: 'g', qtyShown: false }]);
    expect(card).toMatchObject({ ageMinutes: 21, late: true });
    expect(stationCounts([EXTRA, BUNDLE], { stations: STATIONS, nowMs: NOW }).get(null)).toEqual({ count: 1, late: 1 });
    expect(buildKitchenCards([ticket('c', { guests: 1, groupKey: 's1:v2', name: 'Unli Grill (extra head)' })], { stations: STATIONS, nowMs: NOW })[0]!.lines[0]!.name).toBe('Unli Grill, 1 guest');
  });

  it('other lines and a package without a group stay as they are', () => {
    const [card] = buildKitchenCards([ticket('t', { sessionMode: 'take_out', qty: 3, name: 'Unli Grill' })], { stations: STATIONS, nowMs: NOW });
    expect(card!.lines[0]).toEqual({ lineId: 't', name: 'Unli Grill', qty: 3, note: null, tag: null, stationId: 'g', qtyShown: true });
  });

  it('a re-made line under the same key is silent; another package beeps', () => {
    const seen = new Set([BUNDLE, EXTRA].map(rowKeyOf));
    expect(newTicketLineIds(seen, [rowKeyOf(ticket('z', { ...GROUP, guests: 4 }))])).toEqual([]);
    expect(newTicketLineIds(seen, [rowKeyOf(ticket('z', { guests: 4, groupKey: 's1:v2' }))])).toEqual(['s1:v2']);
  });

  it('the board draws one Serve for the group and Mark all served names every line', async () => {
    const onServe = vi.fn();
    const onAllOut = vi.fn();
    await render(createElement(KitchenBoard, { cards: buildKitchenCards([BUNDLE, EXTRA], { stations: STATIONS, nowMs: NOW }), canServe: true, onServe, onCancel: vi.fn(), onAllOut }));
    expect(host.querySelectorAll('li')).toHaveLength(1);
    const serve = [...host.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label')?.startsWith('Serve:'));
    expect(serve.map((b) => b.getAttribute('aria-label'))).toEqual(['Serve: Family Pack, 8 guests, stand 5']);
    await click(serve[0]!);
    expect(onServe).toHaveBeenCalledWith('a');
    await click(button('Mark all served'));
    expect(onAllOut).toHaveBeenCalledWith(['a', 'b']);
  });
});

const ctx = (kitchenQueue: KitchenTicket[]): PosContextValue => ({
  storeId: 'st', paired: false, personId: 'p', offlineActorPersonId: null, online: true, openStands: null, kitchenQueue, refillQueue: [], refillTables: [],
  held: new Set(['serve_pos_ticket']), stateVersion: 1, pendingEvents: [], ordersSnapshot: { stands: [], menu: { stations: STATIONS, items: [] } as never }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined,
});
const show = (queue: KitchenTicket[]) => render(createElement(PosContext.Provider, { value: ctx(queue) }, createElement(Kitchen)));
const labelled = (start: string) => [...host.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label')?.startsWith(start));

describe('the Kitchen screen and a package order', () => {
  it('a guest change on a waiting package is silent; a package swap beeps', async () => {
    await show([BUNDLE, EXTRA]);
    await show([ticket('z', { ...GROUP, guests: 4 })]);
    expect(KITCHEN.beep).not.toHaveBeenCalled();
    await show([ticket('y', { guests: 4, groupKey: 's1:v2' })]);
    expect(KITCHEN.beep).toHaveBeenCalledTimes(1);
  });

  it('Serve takes every line of the row off at once, and a refusal brings every line back', async () => {
    let answer!: (r: unknown) => void;
    KITCHEN.serve.mockReturnValue(new Promise((r) => (answer = r)));
    KITCHEN.serveAll.mockResolvedValue({ ok: true, saved: [], alreadyServed: [], failed: [] });
    await show([BUNDLE, EXTRA]);
    await click(labelled('Serve:')[0]!);
    expect(host.querySelectorAll('li[data-line]')).toHaveLength(0);
    await act(async () => answer({ ok: false, error: 'That line was cancelled.' }));
    expect(host.textContent).toContain('That line was cancelled.');
    expect(host.querySelectorAll('li[data-line]')).toHaveLength(1);
    await click(button('Mark all served'));
    expect(KITCHEN.serveAll).toHaveBeenCalledWith({ storeId: 'st', lineIds: ['a', 'b'] });
  });

  it('a package order row has Serve and no Cancel; an item and a refill keep both', async () => {
    await show([BUNDLE, EXTRA, ticket('c', { kind: 'item', name: 'Cola' }), ticket('r', { kind: 'refill', name: 'Pork' })]);
    expect(labelled('Serve:')).toHaveLength(3);
    expect(labelled('Cancel:').map((b) => b.closest('li')!.getAttribute('data-line'))).toEqual(['c', 'r']);
  });
});
