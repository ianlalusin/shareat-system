// @vitest-environment happy-dom
/**
 * T-668 S2 - the Kitchen tab with ✓ Serve / ✗ Cancel on every line, rendered for real in happy-dom with the Server Actions replaced by fakes.
 * Ian, 30 Nov 2026: "when item is more than 1 serve button will call a qty modal"; "when a card has 2 pork belly and 1 is served the card will update to 1 pork belly";
 * "retain mark as served but make it mark all served"; "no need for progressbar like v1"; kitchen cancel "reason required".
 *   ✓ with one left serves at once; with more it opens the quantity dialog (default all, stepper held between 1 and what is left, quick 1 / All (n))
 *   a part-serve lowers the number on the card; a refusal puts it back; ✗ asks for a reason (and the manager PIN only when the store asks for it)
 *   pure: clampServeQty, applyPartlyServed
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { id, MENU, minutesAgo, STORE, ticket } from './helpers/t529-fixtures';

const ACT = vi.hoisted(() => ({ serveLine: vi.fn(), serveAll: vi.fn(), cancelLine: vi.fn() }));
vi.mock('../src/app/pos/kitchen/actions', () => ({
  serveLineAction: (...a: unknown[]) => ACT.serveLine(...a),
  serveAllAction: (...a: unknown[]) => ACT.serveAll(...a),
  cancelLineAction: (...a: unknown[]) => ACT.cancelLine(...a),
}));

import { Kitchen } from '../src/app/pos/_kitchen/Kitchen';
import { applyPartlyServed, clampServeQty } from '../src/app/pos/_kitchen/cards';
import { PosContext, type PosContextValue } from '../src/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  for (const f of Object.values(ACT)) f.mockReset();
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
  held: new Set<string>(), stateVersion: 1, pendingEvents: [], ordersSnapshot: { stands: [], menu: MENU, reasons: [{ id: 'r1', kind: 'kitchen_cancel', label: 'Out of stock' }, { id: 'r2', kind: 'kitchen_cancel', label: 'Customer request' }, { id: 'r3', kind: 'kitchen_cancel', label: 'Wrong order' }] }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined, ...o,
});
const show = (value: PosContextValue) => act(async () => root.render(createElement(PosContext.Provider, { value }, createElement(Kitchen))));
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const type = (el: Element, value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const li = (lineId: string) => host.querySelector(`[data-line="${lineId}"]`);
const lineBtn = (lineId: string, kind: 'Serve' | 'Cancel') => li(lineId)?.querySelector(`button[aria-label^="${kind}:"]`) as HTMLButtonElement;
/** Dialogs render in a portal: look in the whole document. */
const dialog = () => document.querySelector('dialog') as HTMLElement | null;
const dBtn = (label: RegExp) => [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => label.test(b.textContent ?? '')) as HTMLButtonElement;
const shown = () => (dialog()?.querySelector('output')?.textContent ?? '').trim();
const qtyOn = (lineId: string) => li(lineId)?.querySelector('span')?.textContent?.trim();

const A = id(8001);
const PORK = ticket({ sessionId: A, standNumber: 7, name: 'Pork belly', qty: 3, addedAtDevice: minutesAgo(9) });
const COLA = ticket({ sessionId: A, standNumber: 7, name: 'Cola', qty: 1, addedAtDevice: minutesAgo(8) });
const kitchen = () => ctx({ kitchenQueue: [PORK, COLA], held: new Set(['serve_pos_ticket']) });

describe('✓ Serve', () => {
  it('a line with ONE left is served at once: no dialog, no quantity sent, the line leaves the card', async () => {
    ACT.serveLine.mockResolvedValue({ ok: true, wrote: true });
    await show(kitchen());
    await click(lineBtn(COLA.lineId, 'Serve'));
    expect(dialog()).toBeNull();
    expect(ACT.serveLine).toHaveBeenCalledWith({ storeId: STORE, lineId: COLA.lineId });
    expect(li(COLA.lineId)).toBeNull();
  });

  it('a line with MORE than one left opens the quantity dialog first (nothing is sent yet); the default is all that is left', async () => {
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Serve'));
    expect(dialog()).not.toBeNull();
    expect(shown()).toBe('3');
    expect(ACT.serveLine).not.toHaveBeenCalled();
  });

  it('the stepper is held between 1 and what is left; the quick buttons set 1 and All (n)', async () => {
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Serve'));
    const more = dBtn(/^\+$/), less = dBtn(/^−$/);
    expect(more.disabled).toBe(true); // already at 3 of 3
    await click(more);
    expect(shown()).toBe('3');
    await click(less);
    await click(less);
    expect(shown()).toBe('1');
    expect(less.disabled).toBe(true);
    await click(less);
    expect(shown()).toBe('1'); // never 0
    await click(dBtn(/^All \(3\)$/));
    expect(shown()).toBe('3');
    await click(dBtn(/^1$/));
    expect(shown()).toBe('1');
  });

  it('serving 1 of 3 sends qty 1, and the card now says 2 Pork belly (the line stays)', async () => {
    ACT.serveLine.mockResolvedValue({ ok: true, wrote: true });
    await show(kitchen());
    expect(qtyOn(PORK.lineId)).toBe('3');
    await click(lineBtn(PORK.lineId, 'Serve'));
    await click(dBtn(/^1$/));
    await click(dBtn(/^Serve$/));
    expect(dialog()).toBeNull();
    expect(ACT.serveLine).toHaveBeenCalledWith({ storeId: STORE, lineId: PORK.lineId, qty: 1 });
    expect(qtyOn(PORK.lineId)).toBe('2');
    expect(li(PORK.lineId)?.textContent).toContain('Pork belly');
  });

  it('serving all (the default) sends no qty and the line leaves the card', async () => {
    ACT.serveLine.mockResolvedValue({ ok: true, wrote: true });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Serve'));
    await click(dBtn(/^Serve$/));
    expect(ACT.serveLine).toHaveBeenCalledWith({ storeId: STORE, lineId: PORK.lineId });
    expect(li(PORK.lineId)).toBeNull();
  });

  it('a refusal of a part-serve puts the number back and says why', async () => {
    ACT.serveLine.mockResolvedValue({ ok: false, error: 'Only 1 Pork belly is left to serve.' });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Serve'));
    await click(dBtn(/^1$/));
    await click(dBtn(/^Serve$/));
    await flush();
    expect(qtyOn(PORK.lineId)).toBe('3');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Only 1 Pork belly is left to serve.');
  });

  it('when the next poll catches up (the server now says 2 left) the card shows 2, not 1', async () => {
    ACT.serveLine.mockResolvedValue({ ok: true, wrote: true });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Serve'));
    await click(dBtn(/^1$/));
    await click(dBtn(/^Serve$/));
    await show(ctx({ kitchenQueue: [{ ...PORK, qty: 2 }, COLA], held: new Set(['serve_pos_ticket']) }));
    expect(qtyOn(PORK.lineId)).toBe('2');
  });
});

describe('✗ Cancel', () => {
  it('asks for a reason first: the confirm stays off until one is chosen; "Other" needs words; nothing is sent until confirmed', async () => {
    ACT.cancelLine.mockResolvedValue({ ok: true, wrote: true });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Cancel'));
    expect(dialog()?.textContent).toContain('This takes it off the bill');
    expect(dBtn(/Cancel it/).disabled).toBe(true);
    await click(dBtn(/Other/));
    expect(dBtn(/Cancel it/).disabled).toBe(true);
    await type(dialog()!.querySelector('input[type="text"]')!, 'Dropped on the floor');
    expect(dBtn(/Cancel it/).disabled).toBe(false);
    expect(ACT.cancelLine).not.toHaveBeenCalled();
  });

  it('a chosen reason cancels the line: the action gets the reason, no PIN, and the line leaves the card', async () => {
    ACT.cancelLine.mockResolvedValue({ ok: true, wrote: true });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Cancel'));
    for (const r of [/Out of stock/, /Customer request/, /Wrong order/]) expect(dBtn(r)).toBeTruthy();
    expect(dBtn(/Duplicate/)).toBeUndefined();
    await click(dBtn(/Wrong order/));
    await click(dBtn(/Cancel it/));
    await flush();
    expect(ACT.cancelLine).toHaveBeenCalledWith({ storeId: STORE, lineId: PORK.lineId, reason: 'Wrong order' });
    expect(li(PORK.lineId)).toBeNull();
    expect(dialog()).toBeNull();
  });

  it('a refusal stays in the dialog with the sentence and the line stays', async () => {
    ACT.cancelLine.mockResolvedValue({ ok: false, error: 'That line was already served and cannot be cancelled.' });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Cancel'));
    await click(dBtn(/Out of stock/));
    await click(dBtn(/Cancel it/));
    await flush();
    expect(dialog()?.textContent).toContain('already served');
    expect(li(PORK.lineId)).not.toBeNull();
  });

  it('when the store asks a manager PIN the dialog shows the PIN box, asks again WITH the PIN, and then the line goes', async () => {
    ACT.cancelLine
      .mockResolvedValueOnce({ ok: false, error: 'A manager PIN is needed for this. Ask a manager.', needsPin: true })
      .mockResolvedValueOnce({ ok: true, wrote: true });
    await show(kitchen());
    await click(lineBtn(PORK.lineId, 'Cancel'));
    expect(dialog()?.querySelector('input[type="password"]')).toBeNull();
    await click(dBtn(/Wrong order/));
    await click(dBtn(/Cancel it/));
    await flush();
    expect(dialog()?.textContent).toContain('A manager PIN is needed');
    const pin = dialog()!.querySelector('input[type="password"]')!;
    expect(pin).not.toBeNull();
    expect(dBtn(/Cancel it/).disabled).toBe(true);
    await type(pin, '1234');
    await click(dBtn(/Cancel it/));
    await flush();
    expect(ACT.cancelLine).toHaveBeenLastCalledWith({ storeId: STORE, lineId: PORK.lineId, reason: 'Wrong order', pin: '1234' });
    expect(li(PORK.lineId)).toBeNull();
  });
});

describe('Mark all served', () => {
  it('sends every line id of the card (the server serves only what is left on each); the card goes', async () => {
    ACT.serveAll.mockResolvedValue({ ok: true, saved: [PORK.lineId, COLA.lineId], alreadyServed: [], failed: [] });
    await show(kitchen());
    await click([...host.querySelectorAll('button')].find((b) => /Mark all served/.test(b.textContent ?? ''))!);
    await flush();
    expect(ACT.serveAll).toHaveBeenCalledWith({ storeId: STORE, lineIds: [PORK.lineId, COLA.lineId] });
    expect(host.querySelectorAll('[data-session]')).toHaveLength(0);
  });

  it('no old "All out" or "Served" wording is left on the card, and there is no progress bar', async () => {
    await show(kitchen());
    expect(host.textContent).not.toMatch(/All out|Served\b/);
    expect(host.querySelector('[role="progressbar"], progress')).toBeNull();
  });
});

describe('pure helpers', () => {
  it('clampServeQty keeps a whole number between 1 and what is left', () => {
    expect(clampServeQty(0, 3)).toBe(1);
    expect(clampServeQty(-4, 3)).toBe(1);
    expect(clampServeQty(2, 3)).toBe(2);
    expect(clampServeQty(9, 3)).toBe(3);
    expect(clampServeQty(2.9, 3)).toBe(2);
    expect(clampServeQty(Number.NaN, 3)).toBe(1);
    expect(clampServeQty(5, 0)).toBe(1);
  });
  it('applyPartlyServed lowers a line only while the server still says what it said, and drops a line with none left', () => {
    const t = [{ ...PORK, qty: 3 }, { ...COLA, qty: 1 }];
    expect(applyPartlyServed(t, { [PORK.lineId]: { from: 3, by: 1 } }).map((x) => x.qty)).toEqual([2, 1]);
    expect(applyPartlyServed(t, { [PORK.lineId]: { from: 4, by: 1 } }).map((x) => x.qty)).toEqual([3, 1]); // the poll moved on
    expect(applyPartlyServed(t, { [PORK.lineId]: { from: 3, by: 3 } }).map((x) => x.lineId)).toEqual([COLA.lineId]);
  });
});
