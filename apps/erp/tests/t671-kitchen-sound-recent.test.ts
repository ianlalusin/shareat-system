// @vitest-environment happy-dom
/**
 * T-671 S4 - the Kitchen screen works like v1's: a short beep for a NEW ticket and a Recently served view (last 2 hours) with Recall. Rendered for real in happy-dom with the
 * Server Actions and the browser's AudioContext replaced by fakes. Spec C:\shareat\671-spec.md; Ian, 2 Dec 2026: "copy v1 and improve".
 *   beep      only after the first tap (the browser's autoplay rule), with "Tap to turn on sound" shown until then; never for the first poll, never for a refresh of a ticket
 *             already on the screen (same line id, a part-serve lowering its number), never when a line leaves, never for a line the cook just recalled themselves
 *   view      Recently served lists the rows with table, who and when; Recall sends the line and the row goes; no Recall without serve_pos_ticket or offline; a refusal shows
 *   compact   a Recall tap is 44px (min-h-11), rows are stacked
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { id, MENU, minutesAgo, ST, STORE, ticket } from './helpers/t529-fixtures';

const ACT = vi.hoisted(() => ({ serveLine: vi.fn(), serveAll: vi.fn(), cancelLine: vi.fn(), recently: vi.fn(), recall: vi.fn() }));
vi.mock('../src/app/pos/kitchen/actions', () => ({
  serveLineAction: (...a: unknown[]) => ACT.serveLine(...a),
  serveAllAction: (...a: unknown[]) => ACT.serveAll(...a),
  cancelLineAction: (...a: unknown[]) => ACT.cancelLine(...a),
  recentlyServedAction: (...a: unknown[]) => ACT.recently(...a),
  recallLineAction: (...a: unknown[]) => ACT.recall(...a),
}));

import { Kitchen } from '../src/app/pos/_kitchen/Kitchen';
import { newTicketLineIds } from '../src/app/pos/_kitchen/new-ticket-sound';
import { PosContext, type PosContextValue } from '../src/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A fake AudioContext that behaves like a browser's: suspended until the page has been tapped, then running. Counts the notes started. */
const AUDIO = { made: 0, beeps: 0, tapped: false };
class FakeAudio {
  currentTime = 0;
  destination = {};
  private running = false;
  constructor() {
    AUDIO.made += 1;
    this.running = AUDIO.tapped;
  }
  get state() {
    return this.running ? 'running' : 'suspended';
  }
  resume = async () => void (this.running = AUDIO.tapped);
  createGain = () => ({ gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: () => undefined });
  createOscillator = () => ({ type: '', frequency: { setValueAtTime: () => undefined }, connect: () => undefined, start: () => void (AUDIO.beeps += 1), stop: () => undefined });
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  for (const f of Object.values(ACT)) f.mockReset();
  AUDIO.made = 0;
  AUDIO.beeps = 0;
  AUDIO.tapped = false;
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudio;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

const ctx = (o: Partial<PosContextValue>): PosContextValue => ({
  storeId: STORE, paired: false, personId: id(1), offlineActorPersonId: null, online: true, openStands: null, kitchenQueue: [], refillQueue: [], refillTables: [],
  held: new Set<string>(), stateVersion: 1, pendingEvents: [], ordersSnapshot: { stands: [], menu: { stations: [], items: [] } as never }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined, ...o,
});
const show = (value: PosContextValue) => act(async () => root.render(createElement(PosContext.Provider, { value }, createElement(Kitchen))));
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const tap = () =>
  act(async () => {
    AUDIO.tapped = true; // a real tap activates the page for the browser, then the page's own handler runs
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
const button = (label: RegExp) => [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const hint = () => button(/Tap to turn on sound/);

const A = id(8001);
const PORK = ticket({ sessionId: A, standNumber: 7, name: 'Pork belly', qty: 3, addedAtDevice: minutesAgo(9) });
const COLA = ticket({ sessionId: A, standNumber: 7, name: 'Cola', qty: 1, addedAtDevice: minutesAgo(8) });
const RICE = ticket({ sessionId: id(8002), standNumber: 3, name: 'Rice', qty: 1, addedAtDevice: minutesAgo(1) });
const held = new Set(['serve_pos_ticket']);

describe('newTicketLineIds (pure)', () => {
  it('the first poll (nothing seen yet) is never new; a seen line is not new; a quiet (own recall) line is not new; a fresh line is', () => {
    expect(newTicketLineIds(null, ['a', 'b'])).toEqual([]);
    expect(newTicketLineIds(new Set(['a']), ['a', 'b'])).toEqual(['b']);
    expect(newTicketLineIds(new Set(['a']), ['a', 'b', 'c'], new Set(['c']))).toEqual(['b']);
    expect(newTicketLineIds(new Set(['a']), ['a'])).toEqual([]);
  });
});

describe('the new-ticket beep', () => {
  it('shows "Tap to turn on sound" until the first tap; a tap turns sound on and the hint goes', async () => {
    await show(ctx({ kitchenQueue: [PORK], held }));
    expect(hint()).toBeDefined();
    expect(AUDIO.beeps, 'nothing plays before a tap').toBe(0);
    await tap();
    await flush();
    expect(hint()).toBeUndefined();
    expect(AUDIO.made).toBeGreaterThanOrEqual(1);
  });

  it('the hint itself is a button that turns sound on, and is 44px high', async () => {
    await show(ctx({ kitchenQueue: [PORK], held }));
    expect(hint()!.className).toContain('min-h-11');
    AUDIO.tapped = true;
    await click(hint()!);
    await flush();
    expect(hint()).toBeUndefined();
  });

  it('before the first tap a new ticket makes no sound (the browser would refuse it)', async () => {
    await show(ctx({ kitchenQueue: [PORK], held }));
    await show(ctx({ kitchenQueue: [PORK, COLA], held }));
    expect(AUDIO.beeps).toBe(0);
  });

  it('after the tap: the first poll is silent, a refresh of a ticket already shown is silent, a NEW ticket beeps once, a ticket leaving is silent', async () => {
    await show(ctx({ kitchenQueue: [PORK], held }));
    await tap();
    await flush();
    await show(ctx({ kitchenQueue: [PORK], held, stateVersion: 2 }));
    expect(AUDIO.beeps, 'first poll after opening: silent').toBe(0);
    await show(ctx({ kitchenQueue: [{ ...PORK, qty: 2 }], held, stateVersion: 3 }));
    expect(AUDIO.beeps, 'a part-serve refresh of the same line: silent').toBe(0);
    await show(ctx({ kitchenQueue: [{ ...PORK, qty: 2 }, COLA], held, stateVersion: 4 }));
    expect(AUDIO.beeps, 'a new line: one beep').toBe(1);
    await show(ctx({ kitchenQueue: [{ ...PORK, qty: 2 }, COLA], held, stateVersion: 5 }));
    expect(AUDIO.beeps, 'the same poll again: still one').toBe(1);
    await show(ctx({ kitchenQueue: [COLA], held, stateVersion: 6 }));
    expect(AUDIO.beeps, 'a line leaving: silent').toBe(1);
  });

  it('two new tickets in one poll are one beep, not two', async () => {
    await show(ctx({ kitchenQueue: [PORK], held }));
    await tap();
    await flush();
    await show(ctx({ kitchenQueue: [PORK], held, stateVersion: 2 }));
    await show(ctx({ kitchenQueue: [PORK, COLA, RICE], held, stateVersion: 3 }));
    expect(AUDIO.beeps).toBe(1);
  });

  it('a line the cook just recalled does not beep when it comes back on the board', async () => {
    ACT.recently.mockResolvedValue({ ok: true, tickets: [{ lineId: COLA.lineId, sessionId: A, standNumber: 7, sessionMode: 'dine_in', kind: 'item', name: 'Cola', qty: 1, servedAtDevice: new Date().toISOString(), servedBy: 'Kit Kitchen' }] });
    ACT.recall.mockResolvedValue({ ok: true, wrote: true });
    await show(ctx({ kitchenQueue: [PORK], held }));
    await tap();
    await flush();
    await show(ctx({ kitchenQueue: [PORK], held, stateVersion: 2 }));
    await click(button(/Recently served/)!);
    await flush();
    await click(host.querySelector('button[aria-label^="Recall:"]')!);
    await flush();
    await click(button(/Back to the board/)!);
    await show(ctx({ kitchenQueue: [PORK, COLA], held, stateVersion: 3 }));
    expect(AUDIO.beeps).toBe(0);
  });
});

describe('audit fixes: the station chip, cancelled lines, keyboard unlock', () => {
  const GRILL1 = ticket({ sessionId: A, standNumber: 7, name: 'Pork belly', stationId: ST.grill, addedAtDevice: minutesAgo(9) });
  const DRINK1 = ticket({ sessionId: A, standNumber: 7, name: 'Cola', stationId: ST.drinks, addedAtDevice: minutesAgo(8) });
  const GRILL2 = ticket({ sessionId: id(8003), standNumber: 4, name: 'Chicken', stationId: ST.grill, addedAtDevice: minutesAgo(1) });
  const DRINK2 = ticket({ sessionId: id(8003), standNumber: 4, name: 'Iced tea', stationId: ST.drinks, addedAtDevice: minutesAgo(1) });
  const withMenu = (o: Partial<PosContextValue>) => ctx({ held, ordersSnapshot: { stands: [], menu: MENU as never }, ...o });
  const chip = (label: string) => [...host.querySelectorAll('[aria-label="Station"] button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;

  it('the beep is for the SELECTED station only: a new drinks ticket is silent on Grill, a new grill ticket beeps, switching chips never beeps for what was already on the board', async () => {
    await show(withMenu({ kitchenQueue: [GRILL1, DRINK1] }));
    await tap();
    await flush();
    await click(chip('Grill'));
    await show(withMenu({ kitchenQueue: [GRILL1, DRINK1], stateVersion: 2 }));
    await show(withMenu({ kitchenQueue: [GRILL1, DRINK1, DRINK2], stateVersion: 3 }));
    expect(AUDIO.beeps, 'a drinks ticket while Grill is selected: silent').toBe(0);
    await show(withMenu({ kitchenQueue: [GRILL1, DRINK1, DRINK2, GRILL2], stateVersion: 4 }));
    expect(AUDIO.beeps, 'a grill ticket: one beep').toBe(1);
    await click(chip('Drinks'));
    await show(withMenu({ kitchenQueue: [GRILL1, DRINK1, DRINK2, GRILL2], stateVersion: 5 }));
    expect(AUDIO.beeps, 'switching to Drinks does not beep for the drinks tickets already seen').toBe(1);
  });

  it('a key press unlocks the sound just like a tap', async () => {
    await show(ctx({ kitchenQueue: [PORK], held }));
    expect(hint()).toBeDefined();
    await act(async () => {
      AUDIO.tapped = true;
      document.dispatchEvent(new Event('keydown', { bubbles: true }));
    });
    await flush();
    expect(hint()).toBeUndefined();
  });

  const row = (lineId: string, o: Record<string, unknown>) => ({ lineId, sessionId: A, standNumber: 7, sessionMode: 'dine_in', stationId: ST.grill, status: 'served', kind: 'item', name: 'Pork belly', qty: 1, servedAtDevice: new Date().toISOString(), servedBy: 'Kit Kitchen', ...o });

  it('Recently served follows the selected station chip and labels cancelled lines (no Recall on them)', async () => {
    const G = row(id(9101), { name: 'Pork belly' });
    const D = row(id(9102), { name: 'Cola', stationId: ST.drinks });
    const DX = row(id(9103), { name: 'Iced tea', stationId: ST.drinks, status: 'cancelled' });
    ACT.recently.mockResolvedValue({ ok: true, tickets: [G, D, DX] });
    await show(withMenu({ kitchenQueue: [GRILL1] }));
    await click(chip('Drinks'));
    await click(button(/Recently served/)!);
    await flush();
    const shown = [...host.querySelectorAll('[aria-label="Recently served"] li')].map((li) => li.getAttribute('data-line'));
    expect(shown).toEqual([D.lineId, DX.lineId]);
    const cancelled = host.querySelector(`[data-line="${DX.lineId}"]`)!;
    expect(cancelled.textContent).toContain('cancelled');
    expect(cancelled.textContent).toContain('Cancelled');
    expect(cancelled.querySelector('button')).toBeNull();
    expect(host.querySelector(`[data-line="${D.lineId}"] button`)).not.toBeNull();
    await click(button(/Back to the board/)!);
    await click(chip('All'));
    await click(button(/Recently served/)!);
    await flush();
    expect(host.querySelectorAll('[aria-label="Recently served"] li')).toHaveLength(3);
  });
});

describe('Recently served', () => {
  const SERVED = { lineId: id(9001), sessionId: A, standNumber: 7, sessionMode: 'dine_in', kind: 'item', name: 'Pork belly', qty: 2, servedAtDevice: new Date(Date.now() - 20 * 60_000).toISOString(), servedBy: 'Kit Kitchen' };
  const SERVED2 = { ...SERVED, lineId: id(9002), standNumber: null, sessionMode: 'take_out', name: 'Cola', qty: 1 };
  const open = async (o: Partial<PosContextValue> = {}) => {
    await show(ctx({ kitchenQueue: [PORK], held, ...o }));
    await click(button(/Recently served/)!);
    await flush();
  };

  it('opens a stacked list: what, which table, who served it and when; the board is replaced; Back returns to it', async () => {
    ACT.recently.mockResolvedValue({ ok: true, tickets: [SERVED, SERVED2] });
    await open();
    expect(ACT.recently).toHaveBeenCalledWith({ storeId: STORE });
    const rows = [...host.querySelectorAll('[aria-label="Recently served"] li')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('2 × Pork belly');
    expect(rows[0]!.textContent).toContain('Stand 7');
    expect(rows[0]!.textContent).toContain('by Kit Kitchen');
    expect(rows[1]!.textContent).toContain('Take-out');
    expect(host.querySelector('[data-session]'), 'the board is not drawn while the list is open').toBeNull();
    await click(button(/Back to the board/)!);
    expect(host.querySelector('[data-session]')).not.toBeNull();
  });

  it('Recall sends the line, and the row goes; a 44px tap', async () => {
    ACT.recently.mockResolvedValue({ ok: true, tickets: [SERVED, SERVED2] });
    ACT.recall.mockResolvedValue({ ok: true, wrote: true });
    await open();
    const btn = host.querySelector(`[data-line="${SERVED.lineId}"] button`) as HTMLButtonElement;
    expect(btn.className).toContain('min-h-11');
    await click(btn);
    await flush();
    expect(ACT.recall).toHaveBeenCalledWith({ storeId: STORE, lineId: SERVED.lineId });
    expect(host.querySelector(`[data-line="${SERVED.lineId}"]`)).toBeNull();
    expect(host.querySelector(`[data-line="${SERVED2.lineId}"]`)).not.toBeNull();
  });

  it('a refused recall keeps the row and shows the domain sentence', async () => {
    ACT.recently.mockResolvedValue({ ok: true, tickets: [SERVED] });
    ACT.recall.mockResolvedValue({ ok: false, error: 'That was served more than 2 hours ago and cannot be recalled.' });
    await open();
    await click(host.querySelector(`[data-line="${SERVED.lineId}"] button`)!);
    await flush();
    expect(host.textContent).toContain('That was served more than 2 hours ago and cannot be recalled.');
    expect(host.querySelector(`[data-line="${SERVED.lineId}"]`)).not.toBeNull();
  });

  it('without serve_pos_ticket, or offline, the rows show and there is NO Recall button', async () => {
    ACT.recently.mockResolvedValue({ ok: true, tickets: [SERVED] });
    await open({ held: new Set() });
    expect(host.querySelector(`[data-line="${SERVED.lineId}"]`)).not.toBeNull();
    expect(host.querySelector('button[aria-label^="Recall:"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await open({ online: false });
    expect(host.querySelector('button[aria-label^="Recall:"]')).toBeNull();
  });

  it('an empty list says so in one line', async () => {
    ACT.recently.mockResolvedValue({ ok: true, tickets: [] });
    await open();
    expect(host.textContent).toContain('Nothing was served or cancelled in the last 2 hours.');
  });
});
