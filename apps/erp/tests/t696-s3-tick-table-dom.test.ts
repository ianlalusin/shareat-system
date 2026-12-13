// @vitest-environment happy-dom
/**
 * T-696 S3 - the tick table of "Items at this store", rendered for real in happy-dom: an optimistic tick that posts the right store and item,
 * a refused tick that flips back and says why in the row, the offline sentence only when the browser is really offline, the switched-off note,
 * and a service whose ticks are disabled. Every test names the mutant it kills (C:/shareat/t696-mut3.mjs).
 */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ calls: [] as unknown[], resolve: null as null | ((r: unknown) => void), next: null as null | (() => Promise<unknown>) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('@/app/items/at-store/actions', () => ({
  setItemTickAction: vi.fn((input: unknown) => {
    h.calls.push(input);
    return h.next ? h.next() : Promise.resolve({ ok: true, changed: true, message: null, switchedOff: 0 });
  }),
}));

import { TickTable, type TickTableRow } from '@/app/items/at-store/TickTable';
import type { TickItem } from '@/app/items/at-store/rows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORE = '00000000-0000-4000-8000-0000000000aa';
const item = (over: Partial<TickItem> & { id: string; name: string }): TickItem => ({
  code: 'PORK-001', kind: 'raw_material', status: 'active', variantOfItemId: null, categoryLabel: null, isService: false,
  orgDefault: { purchasable: true, retail: false, wholesale: false },
  ticks: { purchasable: true, retail: false, wholesale: false },
  differs: { purchasable: false, retail: false, wholesale: false },
  ...over,
});
const PORK = item({ id: 'item-pork', name: 'Pork belly' });
const RENT = item({ id: 'item-rent', name: 'Shop rent', kind: 'service', isService: true, ticks: { purchasable: true, retail: false, wholesale: false } });
const ROWS: TickTableRow[] = [{ item: PORK, indented: false }, { item: RENT, indented: false }];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  h.calls = [];
  h.next = null;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const render = (rows: TickTableRow[] = ROWS) => act(() => root.render(createElement(TickTable, { storeId: STORE, rows })));
const box = (flag: string, name: string) => host.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${flag}: ${name}"]`)!;
// T-709: the ticks are switches now (red on, gray off): "ticked" is aria-checked.
const on = (b: HTMLButtonElement) => b.getAttribute('aria-checked') === 'true';
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};

describe('T-696 S3 TickTable', () => {
  it('a tick flips at once and posts the store, the item, the flag and the new value [kills: tick posts without the store]', async () => {
    render();
    let release: (v: unknown) => void = () => undefined;
    h.next = () => new Promise((r) => { release = r; });
    expect(on(box('Sold à la carte', 'Pork belly'))).toBe(false);
    await click(box('Sold à la carte', 'Pork belly'));
    expect(on(box('Sold à la carte', 'Pork belly'))).toBe(true); // optimistic: the server has not answered yet
    expect(h.calls).toEqual([{ storeId: STORE, itemId: 'item-pork', flag: 'retail', on: true }]);
    await act(async () => release({ ok: true, changed: true, message: null, switchedOff: 0 }));
    expect(on(box('Sold à la carte', 'Pork belly'))).toBe(true);
  });

  it('a refused tick flips back and the sentence is in the row [kills: optimistic tick not reverted on failure]', async () => {
    render();
    h.next = () => Promise.resolve({ ok: false, sentence: "You don't work at this store." });
    await click(box('Bought from supplier', 'Pork belly')); // currently ticked: this unticks it
    expect(on(box('Bought from supplier', 'Pork belly'))).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("You don't work at this store.");
    expect(host.textContent).not.toMatch(/internet/i);
  });

  it('"check the internet" is said only when the browser is actually offline', async () => {
    render();
    h.next = () => Promise.reject(new Error('Failed to fetch'));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await click(box('Sold à la carte', 'Pork belly'));
    expect(host.querySelector('[role="alert"]')?.textContent).not.toMatch(/internet/i);
    expect(on(box('Sold à la carte', 'Pork belly'))).toBe(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await click(box('Sold à la carte', 'Pork belly'));
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/Check the internet/);
  });

  it('after an a la carte untick the row says how many menu items were switched off and what is left [kills: switched-off count / note not shown]', async () => {
    const sold = item({ id: 'item-sold', name: 'Chicken', ticks: { purchasable: true, retail: true, wholesale: false }, orgDefault: { purchasable: true, retail: true, wholesale: false } });
    render([{ item: sold, indented: false }]);
    h.next = () => Promise.resolve({ ok: true, changed: true, message: 'Still used in 1 recipe on the menu: Sisig', switchedOff: 2 });
    await click(box('Sold à la carte', 'Chicken'));
    const note = host.querySelector('[role="status"]')?.textContent;
    expect(note).toContain('Switched off 2 menu items at this store.');
    expect(note).toContain('Still used in 1 recipe on the menu: Sisig');
  });

  it('a service: the sell ticks are disabled and unticked, the buy tick is disabled and ticked, with the words [kills: service ticks enabled]', () => {
    render();
    for (const f of ['Sold à la carte', 'Sold to other stores']) {
      const b = box(f, 'Shop rent');
      expect(b.disabled).toBe(true);
      expect(on(b)).toBe(false);
      expect(host.textContent).toContain('Services are never sold');
    }
    const buy = box('Bought from supplier', 'Shop rent');
    expect(buy.disabled).toBe(true);
    expect(on(buy)).toBe(true);
    expect(host.textContent).toContain('Services are always bought');
    expect(box('Sold à la carte', 'Pork belly').disabled).toBe(false);
  });

  it('the "store" marker appears only where this store differs from the company default, with the default in its title', async () => {
    const own = item({ id: 'item-own', name: 'Beef', ticks: { purchasable: true, retail: true, wholesale: false }, differs: { purchasable: false, retail: true, wholesale: false } });
    render([{ item: own, indented: false }]);
    const markers = [...host.querySelectorAll<HTMLElement>('[title^="Set for this store"]')];
    expect(markers).toHaveLength(1);
    expect(markers[0]!.title).toBe('Set for this store; the company default is Off');
    // ticking it back to the default removes the marker at once
    await click(box('Sold à la carte', 'Beef'));
    expect(host.querySelectorAll('[title^="Set for this store"]')).toHaveLength(0);
  });
});
