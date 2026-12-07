// @vitest-environment happy-dom
/**
 * T-681 S1+S2 - the Server page as v1's Server Station (docs: C:\shareat\681-spec.md). Pure DOM, Server Actions faked.
 *   Table cards: a table nobody counted is a red "Tap to count" card (the cashier's number is never shown); the server types the count on a blank pad, Verify sends it, and a counted table shows Refill / Add-on / Request change.
 *   No kitchen tickets or Served buttons on this page, whatever the person may do. Refill form: package meats, the focused meat's flavour pills at once, "Other refill" tab with - / +.
 *   S1: a meat whose flavours are linked but on sale nowhere says so in words; an ERP warning says the same where the switches are.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreMenuV2 } from '@shareat/domain';
import { id, IT, MENU, minutesAgo, STORE, ticket, VAR } from './helpers/t529-fixtures';

const ACT = vi.hoisted(() => ({ requestRefill: vi.fn(), confirmHeads: vi.fn(), requestChange: vi.fn(), changePackages: vi.fn() }));
vi.mock('../src/app/pos/kitchen/actions', () => ({ serveLineAction: vi.fn(), serveAllAction: vi.fn(), cancelLineAction: vi.fn() }));
vi.mock('../src/app/pos/refills/actions', () => ({ requestRefillAction: (...a: unknown[]) => ACT.requestRefill(...a), confirmHeadsAction: (...a: unknown[]) => ACT.confirmHeads(...a), addAddonsAction: vi.fn(), addonMenuAction: vi.fn(), requestChangeAction: (...a: unknown[]) => ACT.requestChange(...a), changePackagesAction: (...a: unknown[]) => ACT.changePackages(...a) }));

import { Kitchen } from '../src/app/pos/_kitchen/Kitchen';
import { Refills } from '../src/app/pos/_refills/Refills';
import { NO_FLAVOUR_ON_SALE } from '../src/app/pos/_refills/RefillSheet';
import { refillMeats, splitRefills } from '../src/app/pos/_refills/meats';
import { FLAVOURS_OFF_WARNING, flavoursOffEverywhere } from '../src/app/menu/stores/[storeId]/flavour-warning';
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
  host.remove();
});

const T7 = { sessionId: id(7301), standNumber: 7, mode: 'dine_in', packageVariantId: VAR.unli, headsCashier: 4, headsServer: null as number | null };
const T3 = { sessionId: id(7302), standNumber: 3, mode: 'dine_in', packageVariantId: VAR.unli, headsCashier: 2, headsServer: 5 as number | null };
const ctx = (o: Partial<PosContextValue> = {}, menu: unknown = MENU): PosContextValue => ({
  storeId: STORE, paired: false, personId: id(1), offlineActorPersonId: null, online: true, openStands: null, kitchenQueue: [], refillQueue: [], refillTables: [T7, T3],
  held: new Set(['request_pos_refill', 'confirm_pos_heads']), stateVersion: 1, pendingEvents: [], ordersSnapshot: { stands: [], menu }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined, ...o,
});
const show = (value: PosContextValue) => act(async () => root.render(createElement(PosContext.Provider, { value }, createElement(Refills))));
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
const by = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement | null;
const btn = (text: RegExp) => [...host.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
/** Every control that serves a ticket: the word "serve" in its text OR its aria-label (the Kitchen board's button is an icon named "Serve: ..."; "Mark all served" is text). */
const serveControls = () => [...host.querySelectorAll('button')].filter((b) => /serve/i.test(`${b.textContent ?? ''} ${b.getAttribute('aria-label') ?? ''}`));
const key = (d: string) => btn(new RegExp(`^${d}$`))!;

describe('the table cards (v1 steps 1-3)', () => {
  it('an uncounted table is a red "Tap to count" card; a counted one shows its pax and Refill / Add-on / Request change; no cashier number anywhere', async () => {
    await show(ctx());
    const red = by('Stand 7, tap to count guests')!;
    expect(red.textContent).toContain('Tap to count');
    expect(red.className).toContain('border-danger');
    expect(host.textContent).not.toMatch(/\b4 pax\b/); // the cashier counted 4: never shown
    const card = host.querySelector(`[data-table="${T3.sessionId}"]`)!;
    expect(card.textContent).toContain('5 pax');
    for (const b of ['Refill', 'Add-on', 'Request change']) expect(card.textContent).toContain(b);
    expect(by('Refill, Stand 7')).toBeNull(); // no refill before the count
  });

  it('cards are listed by table number', async () => {
    await show(ctx({ refillTables: [{ ...T3, sessionId: id(7310), standNumber: 12 }, T3, { ...T3, sessionId: id(7311), standNumber: 5 }] }));
    const order = [...host.querySelectorAll('[data-table]')].map((el) => (el.textContent ?? '').match(/Stand (\d+)/)?.[1]);
    expect(order).toEqual(['3', '5', '12']);
  });

  it('count entry: a blank pad, Verify stays off until a count is typed, then sends the typed number', async () => {
    ACT.confirmHeads.mockResolvedValue({ ok: true, wrote: true });
    await show(ctx());
    await click(by('Stand 7, tap to count guests'));
    expect(host.textContent).toContain('How many guests at Stand 7?');
    expect(host.textContent).toContain('Do not rely on the cashier');
    const shown = host.querySelector('output')!;
    expect(shown.textContent).toBe('Count'); // blank
    expect(btn(/^Verify$/)!.disabled).toBe(true);
    await click(key('6'));
    await click(key('0')); // 60
    await click(key('⌫'));
    expect(shown.textContent).toBe('6');
    await click(btn(/^Verify$/)!);
    await flush();
    expect(ACT.confirmHeads).toHaveBeenCalledWith({ storeId: STORE, sessionId: T7.sessionId, headsServer: 6 });
  });

  it("a refusal on a locked count is shown as the domain's sentence and the pad stays open", async () => {
    ACT.confirmHeads.mockResolvedValue({ ok: false, error: 'This table has already been counted. Ask the cashier to change it.' });
    await show(ctx());
    await click(by('Stand 7, tap to count guests'));
    await click(key('5'));
    await click(btn(/^Verify$/)!);
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Ask the cashier to change it');
  });

  it('Request change opens the v1 dialog (Guest Count / Package tabs, five reasons) and changes nothing until it is sent', async () => {
    await show(ctx());
    await click(by('Request change, Stand 3'));
    expect(host.textContent).toContain('Request Change for Stand 3');
    expect(host.textContent).not.toContain('coming soon');
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['Guest Count', 'Package']);
    expect([...host.querySelectorAll('[role="radiogroup"] [role="radio"]')].map((r) => r.textContent)).toEqual(['Guest Request', 'Guest Left', 'Additional Guest Arrived', 'Item Unavailable', 'Other']);
    expect(ACT.confirmHeads).not.toHaveBeenCalled();
    expect(ACT.requestChange).not.toHaveBeenCalled();
  });

  it('no kitchen tickets, no queue and no Served button, even with tickets waiting and serve_pos_ticket held', async () => {
    const tickets = [ticket({ sessionId: T3.sessionId, standNumber: 3, name: 'Pork belly', qty: 1, addedAtDevice: minutesAgo(3) })];
    await show(ctx({ refillQueue: tickets, kitchenQueue: tickets, held: new Set(['request_pos_refill', 'confirm_pos_heads', 'serve_pos_ticket', 'record_sale']) }));
    expect(serveControls()).toHaveLength(0);
    expect(host.textContent).not.toContain('No refills waiting');
    expect(host.textContent).not.toMatch(/ ago/);
    expect(host.querySelector('[data-line]')).toBeNull();
  });

  it('the serve-control detector is live: the SAME tickets and rights on the Kitchen board DO show serve buttons [kills: a detector that can never fail]', async () => {
    const tickets = [ticket({ sessionId: T3.sessionId, standNumber: 3, name: 'Pork belly', qty: 1, addedAtDevice: minutesAgo(3) })];
    const value = ctx({ refillQueue: tickets, kitchenQueue: tickets, held: new Set(['serve_pos_ticket', 'request_pos_refill']) });
    await act(async () => root.render(createElement(PosContext.Provider, { value }, createElement(Kitchen))));
    expect(serveControls().length).toBeGreaterThan(0);
    await show(value);
    expect(serveControls()).toHaveLength(0); // and the Server page, same context, has none
  });

  it('a paired tablet online CAN count (v1: any signed-in device that may count) [kills: tablet card stays disabled]', async () => {
    ACT.confirmHeads.mockResolvedValue({ ok: true, wrote: true });
    await show(ctx({ paired: true }));
    expect(by('Stand 7, tap to count guests')!.disabled).toBe(false);
    await click(by('Stand 7, tap to count guests'));
    await click(key('5'));
    await click(btn(/^Verify$/)!);
    await flush();
    expect(ACT.confirmHeads).toHaveBeenCalledWith({ storeId: STORE, sessionId: T7.sessionId, headsServer: 5 });
  });

  it('a person who may NOT count (no confirm_pos_heads) cannot, on a phone or a tablet; the card never says "on a phone" [kills: capability ignored / old phone sentence]', async () => {
    for (const paired of [false, true]) {
      await show(ctx({ paired, held: new Set(['request_pos_refill']) }));
      expect(by('Stand 7, tap to count guests')!.disabled).toBe(true);
      expect(host.textContent).not.toMatch(/on a phone/i);
    }
  });

  it('v1 card facts: the red card shows the package name and "Waiting Nm"; the open card shows package and how long [kills: card without package / without elapsed time]', async () => {
    const opened = new Date(Date.now() - 125_000).toISOString();
    await show(ctx({ refillTables: [{ ...T7, packageName: 'Unli Pork', openedAt: opened }, { ...T3, packageName: 'Unli Pork', openedAt: new Date(Date.now() - 3_900_000).toISOString() }] }));
    const red = by('Stand 7, tap to count guests')!.textContent ?? '';
    expect(red).toContain('Unli Pork');
    expect(red).toMatch(/Waiting 2m/);
    expect(host.querySelector('[data-table="' + T3.sessionId + '"]')!.textContent).toMatch(/Unli Pork · 1h 05m/);
  });
});

// ---- flavours -------------------------------------------------------------------------------------------------------
const BULGOGI = id(8201), GARLIC = id(8202);
const delta = (orderable: boolean) => (orderable ? ({ orderable: true, priceDelta: '0.00' } as const) : ({ orderable: false, notOffered: 'no_offer' } as const));
const group = (onSale: boolean) => [{ id: id(8210), name: 'Flavours', selectionMode: 'single' as const, minSelections: 1, maxSelections: 1, values: [
  { id: BULGOGI, name: 'Bulgogi', sortOrder: 1, channels: { store: delta(onSale), online: delta(false) } },
  { id: GARLIC, name: 'Garlic', sortOrder: 2, channels: { store: delta(onSale), online: delta(false) } },
] }];
/** Pork belly refill carries the two flavours; with `onSale: false` the projection kept the group but no value on the store channel (no store offer row). */
const menuWith = (onSale: boolean): StoreMenuV2 => ({ ...MENU, items: MENU.items.map((i) => (i.id === IT.rePork ? { ...i, variants: i.variants.map((v) => ({ ...v, optionGroups: group(onSale) })) } : i)) });
const openRefill = async (menu: StoreMenuV2) => {
  await show(ctx({}, menu));
  await click(by('Refill, Stand 3'));
};
const meatBtn = (name: string) => [...host.querySelectorAll('ul[aria-label^="Meats for"] li > button')].find((b) => (b.textContent ?? '').startsWith(name)) as HTMLButtonElement;

describe('the refill form (v1 step 4) and the flavours (S1)', () => {
  it('the first tap on a meat puts ITS flavour pills on screen at once, with a note box [mutant: pills only after a second step]', async () => {
    await openRefill(menuWith(true));
    expect(by('Flavour Bulgogi, Pork belly')).toBeNull(); // nothing picked yet
    await click(meatBtn('Pork belly'));
    expect(by('Flavour Bulgogi, Pork belly')).not.toBeNull();
    expect(by('Flavour Garlic, Pork belly')).not.toBeNull();
    expect(by('Note for Pork belly')).not.toBeNull();
    expect(btn(/^Send refill/)!.disabled).toBe(true); // a flavour is required
    await click(by('Flavour Garlic, Pork belly'));
    expect(btn(/^Send refill/)!.disabled).toBe(false);
  });

  it('a meat whose flavours are linked but on sale at no store says so, and still sends plain [mutant: silence]', async () => {
    ACT.requestRefill.mockResolvedValue({ ok: true, wrote: true });
    await openRefill(menuWith(false));
    await click(meatBtn('Pork belly'));
    expect(host.textContent).toContain(NO_FLAVOUR_ON_SALE);
    expect(host.querySelector('[aria-label^="Flavour "]')).toBeNull();
    expect(btn(/^Send refill/)!.disabled).toBe(false);
    await click(btn(/^Send refill/)!);
    await flush();
    expect(ACT.requestRefill).toHaveBeenCalledTimes(1);
  });

  it('a meat with flavours on sale never shows that message', async () => {
    await openRefill(menuWith(true));
    await click(meatBtn('Pork belly'));
    expect(host.textContent).not.toContain(NO_FLAVOUR_ON_SALE);
  });

  it('the meat model flags "linked but on sale nowhere" and nothing else', () => {
    const off = refillMeats(menuWith(false), VAR.unli).find((m) => m.itemId === IT.rePork)!;
    expect(off).toMatchObject({ flavours: [], flavoursNotOnSale: true, flavourRequired: false });
    const on = refillMeats(menuWith(true), VAR.unli).find((m) => m.itemId === IT.rePork)!;
    expect(on.flavoursNotOnSale).toBe(false);
    expect(on.flavours.map((f) => f.name)).toEqual(['Bulgogi', 'Garlic']);
    const none = refillMeats(menuWith(true), VAR.unli).find((m) => m.itemId === IT.reBrisket)!; // no links at all: silent
    expect(none.flavoursNotOnSale).toBe(false);
  });

  it('"Other refill" tab: rice-like refills with - / +, sent apart from the meats; the screen never says "Side"', async () => {
    ACT.requestRefill.mockResolvedValue({ ok: true, wrote: true });
    const menu: StoreMenuV2 = { ...MENU, items: MENU.items.map((i) => (i.id === IT.reBulgogi ? { ...i, refillIsSide: true } : i)) };
    await show(ctx({ ordersSnapshot: { stands: [], menu, refillSideMax: 5 } as never }, menu));
    await click(by('Refill, Stand 3'));
    expect(btn(/^Other refill$/)).toBeDefined();
    expect(host.textContent).not.toMatch(/\bSides?\b/);
    await click(btn(/^Other refill$/)!);
    await click(by('More Chicken bulgogi'));
    await click(by('More Chicken bulgogi'));
    expect(host.querySelector('[role="group"][aria-label="Chicken bulgogi"]')!.textContent).toContain('2');
    await click(btn(/^Send refill/)!);
    await flush();
    const lines = (ACT.requestRefill.mock.calls[0]![0] as { lines: { menuItemId: string; qty: number }[] }).lines;
    expect(lines.map((l) => [l.menuItemId, l.qty])).toEqual([[IT.reBulgogi, 2]]);
  });
});

describe('Meats and Other refill never mix (Ian, 5 Dec: an Other refill item is listed ONLY under its own tab)', () => {
  const menu: StoreMenuV2 = { ...MENU, items: MENU.items.map((i) => (i.id === IT.reBulgogi ? { ...i, refillIsSide: true } : i)) };
  it('splitRefills keeps a side out of the meats and every meat out of Other [kills: side listed under Meats]', () => {
    const all = refillMeats(menu, VAR.unli);
    const { meats, other } = splitRefills(all);
    expect(other.map((m) => m.itemId)).toEqual([IT.reBulgogi]);
    expect(meats.map((m) => m.itemId)).not.toContain(IT.reBulgogi);
    expect(meats.length + other.length).toBe(all.length);
  });
  it('on screen: the side is not among the Meats list and is on the Other refill tab', async () => {
    await show(ctx({}, menu));
    await click(by('Refill, Stand 3'));
    expect(meatBtn('Chicken bulgogi')).toBeUndefined();
    await click(btn(/^Other refill$/)!);
    expect(host.querySelector('ul[aria-label^="Other refills"]')!.textContent).toContain('Chicken bulgogi');
  });
});

describe('the ERP warning where the flavour switches are (S1)', () => {
  it('says so only when EVERY flavour of the item is off here', () => {
    expect(flavoursOffEverywhere([{ on: false }, { on: false }])).toBe(true);
    expect(flavoursOffEverywhere([{ on: false }, { on: true }])).toBe(false);
    expect(flavoursOffEverywhere([])).toBe(false);
    expect(FLAVOURS_OFF_WARNING).toMatch(/Switch one on/);
  });
});
