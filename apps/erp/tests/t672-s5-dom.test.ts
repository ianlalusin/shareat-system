// @vitest-environment happy-dom
/**
 * T-672 S5 - the Hours and Kitchen stations tabs in a real DOM. Server actions are stubbed: what is under test is what the person sees and what is sent.
 * Each case says [kills: ...] the mutant it goes red on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const { calls, state, make } = vi.hoisted(() => {
  const calls: { name: string; fd: FormData }[] = [];
  const state: { answer: { ok: true; message: string; note?: string } | { ok: false; error: string } } = { answer: { ok: true, message: 'ok' } };
  const make = (name: string) => async (fd: FormData) => {
    calls.push({ name, fd });
    return state.answer;
  };
  return { calls, state, make };
});
vi.mock('../src/app/menu/package-actions', () => ({
  quickPriceAction: make('price'),
  quickSwitchAction: make('switch'),
  quickKitchenAction: make('kitchen'),
  bulkKitchenAction: make('bulk'),
}));
vi.mock('../src/app/admin/stores/actions', () => ({ createDaypartAction: () => {}, updateDaypartAction: () => {}, retireDaypartAction: () => {} }));
vi.mock('../src/app/admin/stores/kitchen-actions', () => ({ createKitchenStationAction: () => {}, updateKitchenStationAction: () => {}, retireKitchenStationAction: () => {} }));
vi.mock('../src/app/copy-from-store/actions', () => ({ copyFromStoreAction: () => {}, previewCopyAction: async () => [] }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => {}, replace: () => {} }) }));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, 'aria-label': p['aria-label'], className: p.className }, p.children as never) }));

import { HoursTab } from '../src/app/menu/HoursTab';
import { KitchenTab } from '../src/app/menu/KitchenTab';
import { routingOrder } from '../src/app/menu/hours-kitchen-helpers';
import type { HourRow, OnePageData, RoutingRow, StationRow } from '../src/app/menu/one-page-data';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  calls.length = 0;
  state.answer = { ok: true, message: 'ok' };
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
  };
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return host;
}

const STORE = '11111111-1111-4111-8111-111111111111';
const GRILL = '22222222-2222-4222-8222-222222222221';
const BAR = '22222222-2222-4222-8222-222222222222';
const I1 = '33333333-3333-4333-8333-333333333331';
const I2 = '33333333-3333-4333-8333-333333333332';
const I3 = '33333333-3333-4333-8333-333333333333';

const lunch: HourRow = { id: 'dp1', name: 'Lunch', start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5], pricedItems: 3 };
const idle: HourRow = { id: 'dp2', name: 'Late', start: '22:00', end: '02:00', days: [5, 6], pricedItems: 0 };
const stations: StationRow[] = [
  { id: GRILL, name: 'Grill', slaMinutes: 10, printOnOutage: true, sortOrder: 0, itemCount: 1 },
  { id: BAR, name: 'Bar', slaMinutes: 5, printOnOutage: false, sortOrder: 0, itemCount: 0 },
];
const routing: RoutingRow[] = routingOrder([
  { itemId: I1, name: 'Pork Belly', categoryId: 'c1', categoryName: 'Meats', stationId: GRILL },
  { itemId: I2, name: 'Beer', categoryId: 'c2', categoryName: 'Drinks', stationId: null },
  { itemId: I3, name: 'Cola', categoryId: 'c2', categoryName: 'Drinks', stationId: null },
]);
const data = (over: Partial<OnePageData> = {}): OnePageData =>
  ({
    storeId: STORE,
    storeName: 'Lipa',
    canKitchen: true,
    hourRows: [lunch, idle],
    retiredHours: [{ id: 'dp0', name: 'Old', start: '06:00', end: '07:00', days: [0] }],
    stationRows: stations,
    stations: stations.map((s) => ({ id: s.id, name: s.name })),
    routing,
    ...over,
  }) as unknown as OnePageData;

describe('HoursTab', () => {
  it('draws one row per menu hour with from-to, days and how many items are priced in it [kills: rows dropped / priced count missing]', async () => {
    const host = await mount(h(HoursTab, { data: data(), copyStores: null }));
    const text = host.textContent ?? '';
    expect(text).toContain('Lunch');
    expect(text).toContain('Late');
    expect(text).toContain('3 items priced');
    expect(text).toContain('No item priced in it');
    expect(host.querySelectorAll('li[id^="row-"]').length).toBe(2);
  });
  it('says "No hours yet" when the store has none [kills: empty list draws nothing]', async () => {
    const host = await mount(h(HoursTab, { data: data({ hourRows: [] }), copyStores: null }));
    expect(host.textContent).toContain('No hours yet. Every price here applies all day.');
  });
  it('lists retired hours apart, never as rows [kills: retired hours shown as live rows]', async () => {
    const host = await mount(h(HoursTab, { data: data(), copyStores: null }));
    expect(host.textContent).toContain('Retired hours (1)');
    expect(host.querySelectorAll('li[id^="row-"]').length).toBe(2);
  });
  it('shows Add and Edit only to someone who may manage the store, and says why otherwise [kills: controls drawn for a viewer]', async () => {
    const mine = await mount(h(HoursTab, { data: data(), copyStores: null }));
    expect(mine.querySelector('button[aria-label="Edit Lunch hours"]')).not.toBeNull();
    expect([...mine.querySelectorAll('button')].some((b) => b.textContent === 'Add hours')).toBe(true);
    const viewer = await mount(h(HoursTab, { data: data({ canKitchen: false }), copyStores: null }));
    expect(viewer.querySelector('button[aria-label="Edit Lunch hours"]')).toBeNull();
    expect([...viewer.querySelectorAll('button')].some((b) => b.textContent === 'Add hours')).toBe(false);
    expect(viewer.textContent).toContain('Only an admin or this store');
  });
  it('keeps Edit as the one control and puts Retire inside the Edit modal (not under the three dots) [kills: max ignored / Retire loose in the row]', async () => {
    const host = await mount(h(HoursTab, { data: data(), copyStores: null }));
    const row = host.querySelector('li#row-dp1')!;
    const shown = [...row.querySelectorAll('[data-row-control]')].map((c) => c.getAttribute('data-row-control'));
    expect(shown).toEqual(['edit']);
    const more = row.querySelector('[data-row-more]') as HTMLButtonElement;
    expect(more).not.toBeNull();
    await act(async () => more.click());
    expect(document.querySelector('[data-row-sheet]')?.textContent).not.toContain('Retire hours');
    const edit = row.querySelector('button[aria-label="Edit Lunch hours"]') as HTMLButtonElement;
    await act(async () => edit.click());
    expect(row.querySelector('dialog[open]')?.textContent).toContain('Retire hours');
  });
});

describe('KitchenTab', () => {
  it('lists the items with NO station first, as "Needs a station" [kills: unrouted items not first / group missing]', async () => {
    const host = await mount(h(KitchenTab, { data: data(), rows: routing, copyStores: null, typedStations: {} }));
    const ids = [...host.querySelectorAll('li[id^="route-"]')].map((li) => li.id);
    expect(ids).toEqual([`route-${I2}`, `route-${I3}`, `route-${I1}`]);
    expect(host.textContent).toContain('Needs a station · 2');
    expect(host.querySelector(`li#route-${I2}`)!.textContent).toContain('No station');
    expect(host.querySelector(`li#route-${I1}`)!.textContent).toContain('Ready');
  });
  it('draws a row per station with its minutes and item count [kills: stations dropped / count wrong]', async () => {
    const host = await mount(h(KitchenTab, { data: data(), rows: routing, copyStores: null, typedStations: {} }));
    const grill = host.querySelector(`li#station-${GRILL}`)!.textContent ?? '';
    expect(grill).toContain('Grill');
    expect(grill).toContain('10 min');
    expect(grill).toContain('1 item');
    expect(host.querySelector(`li#station-${BAR}`)!.textContent).toContain('no items');
  });
  it('a row select moves one item at once through the row action [kills: select writes nothing]', async () => {
    const host = await mount(h(KitchenTab, { data: data(), rows: routing, copyStores: null, typedStations: {} }));
    const select = host.querySelector(`li#route-${I2} select[aria-label="Kitchen station"]`) as HTMLSelectElement;
    await act(async () => {
      select.value = BAR;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(calls.map((c) => c.name)).toEqual(['kitchen']);
    expect(calls[0]!.fd.get('itemId')).toBe(I2);
    expect(calls[0]!.fd.get('stationId')).toBe(BAR);
  });
  it('ticking items shows the bar; Move sends the ticked ids and the station in one call [kills: unticked ids sent / station not sent]', async () => {
    const host = await mount(h(KitchenTab, { data: data(), rows: routing, copyStores: null, typedStations: {} }));
    expect(host.querySelector('section[aria-label="Move the ticked items to a station"]')).toBeNull();
    for (const id of [I2, I3]) {
      const box = host.querySelector(`li#route-${id} input[type="checkbox"]`) as HTMLInputElement;
      await act(async () => box.click());
    }
    const bar = host.querySelector('section[aria-label="Move the ticked items to a station"]')!;
    expect(bar.textContent).toContain('Move 2 items to:');
    const move = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Move') as HTMLButtonElement;
    // WO-34: switched off with a reason, it stays focusable so the reason can show; a press must still do nothing.
    expect(move.getAttribute('aria-disabled')).toBe('true');
    await act(async () => move.click());
    expect(calls).toEqual([]);
    const pick = bar.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      pick.value = BAR;
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(move.disabled).toBe(false);
    expect(move.getAttribute('aria-disabled')).toBeNull();
    await act(async () => move.click());
    expect(calls.map((c) => c.name)).toEqual(['bulk']);
    expect(calls[0]!.fd.getAll('itemId').sort()).toEqual([I2, I3].sort());
    expect(calls[0]!.fd.get('stationId')).toBe(BAR);
    expect(host.textContent).toContain('ok');
  });
  it('a refused move is said in words and keeps the ticks [kills: error swallowed / ticks cleared on failure]', async () => {
    state.answer = { ok: false, error: 'You cannot move items at Lipa.' };
    const host = await mount(h(KitchenTab, { data: data(), rows: routing, copyStores: null, typedStations: {} }));
    await act(async () => (host.querySelector(`li#route-${I2} input[type="checkbox"]`) as HTMLInputElement).click());
    const bar = host.querySelector('section[aria-label="Move the ticked items to a station"]')!;
    const pick = bar.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      pick.value = GRILL;
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => ([...bar.querySelectorAll('button')].find((b) => b.textContent === 'Move') as HTMLButtonElement).click());
    expect(bar.querySelector('[role="alert"]')?.textContent).toBe('You cannot move items at Lipa.');
    expect(bar.textContent).toContain('Move 1 item to:');
  });
  it('a viewer sees the routing but cannot tick, add, edit or move [kills: controls drawn for a viewer]', async () => {
    const host = await mount(h(KitchenTab, { data: data({ canKitchen: false }), rows: routing, copyStores: null, typedStations: {} }));
    expect((host.querySelector(`li#route-${I2} input[type="checkbox"]`) as HTMLInputElement).disabled).toBe(true);
    expect((host.querySelector(`li#route-${I2} select[aria-label="Kitchen station"]`) as HTMLSelectElement).disabled).toBe(true);
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Add station')).toBe(false);
    expect(host.querySelector(`li#station-${GRILL} button[aria-label^="Edit"]`)).toBeNull();
  });
  it('with no station yet it says to add one first [kills: routing drawn with nothing to pick]', async () => {
    const host = await mount(h(KitchenTab, { data: data({ stationRows: [], stations: [] }), rows: routing, copyStores: null, typedStations: {} }));
    expect(host.textContent).toContain('Add a kitchen station first.');
    expect(host.querySelectorAll('li[id^="route-"]').length).toBe(0);
  });
});
