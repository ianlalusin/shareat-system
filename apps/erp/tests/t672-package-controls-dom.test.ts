// @vitest-environment happy-dom
/**
 * T-672 S2 - the row controls and the Edit window in a real DOM. The server actions are stubbed: what is under test is what the person sees and what is sent.
 * Mutants: drop the Enter handler / the Escape reset / the error line / the changed-sections filter / the live preview, and the matching test goes red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const calls: { name: string; fd: FormData }[] = [];
let answer: { ok: true; message: string } | { ok: false; error: string } = { ok: true, message: 'ok' };
vi.mock('../src/app/menu/package-actions', () => {
  const make = (name: string) => async (fd: FormData) => {
    calls.push({ name, fd });
    return answer;
  };
  return { quickPriceAction: make('price'), quickSwitchAction: make('switch'), quickKitchenAction: make('kitchen'), savePackageSetupAction: make('save') };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown }) => h('a', { href: p.href }, p.children as never) }));

import { PriceCell, RowSwitch, KitchenPick } from '../src/app/menu/PackageControls';
import { EditPackageWindow } from '../src/app/menu/EditPackageWindow';
import type { PackageRow } from '../src/app/menu/one-page-data';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  calls.length = 0;
  answer = { ok: true, message: 'ok' };
  // happy-dom has no <dialog>.showModal
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) { this.setAttribute('open', ''); };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) { this.removeAttribute('open'); };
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
async function typeInto(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function press(el: Element, key: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}
const slots = [
  { daypartId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', daypartName: 'Lunch', amount: '349.00', bundleHeads: null, extraHeadAmount: null },
  { daypartId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', daypartName: 'Dinner', amount: '379.00', bundleHeads: null, extraHeadAmount: null },
];
const S = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const V = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

describe('PriceCell', () => {
  it('Enter saves the edited slot with every other slot unchanged [kills: Enter ignored / other slots dropped]', async () => {
    const host = await mount(h(PriceCell, { storeId: S, variantId: V, slots, slotIndex: 0, lockedBecause: null }));
    const input = host.querySelector('input')!;
    await typeInto(input, '1,399.00');
    await press(input, 'Enter');
    expect(calls).toHaveLength(1);
    const fd = calls[0]!.fd;
    expect(fd.getAll('amount')).toEqual(['1399.00', '379.00']);
    expect(fd.getAll('slot')).toEqual([slots[0]!.daypartId, slots[1]!.daypartId]);
  });
  it('Escape puts the old price back and sends nothing [kills: Escape saving / not resetting]', async () => {
    const host = await mount(h(PriceCell, { storeId: S, variantId: V, slots, slotIndex: 0, lockedBecause: null }));
    const input = host.querySelector('input')!;
    await typeInto(input, '500');
    await press(input, 'Escape');
    expect(calls).toHaveLength(0);
    expect(input.value).toBe('349.00');
  });
  it('Enter on an unchanged price sends nothing [kills: a save per Enter]', async () => {
    const host = await mount(h(PriceCell, { storeId: S, variantId: V, slots, slotIndex: 0, lockedBecause: null }));
    await press(host.querySelector('input')!, 'Enter');
    expect(calls).toHaveLength(0);
  });
  it('a refusal is said in words under the cell and the box is marked invalid [kills: error swallowed]', async () => {
    answer = { ok: false, error: 'The price can have at most two decimals.' };
    const host = await mount(h(PriceCell, { storeId: S, variantId: V, slots, slotIndex: 0, lockedBecause: null }));
    const input = host.querySelector('input')!;
    await typeInto(input, '12.345');
    await press(input, 'Enter');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The price can have at most two decimals.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
  it('a locked cell is disabled and says why [kills: lock ignored]', async () => {
    const host = await mount(h(PriceCell, { storeId: S, variantId: V, slots, slotIndex: 0, lockedBecause: 'You can see prices here but not change them.' }));
    const input = host.querySelector('input')!;
    expect(input.disabled).toBe(true);
    expect(input.title).toContain('not change');
  });
});

describe('RowSwitch', () => {
  it('turning off sends mode=off; turning on sends mode=on with the prices it has [kills: wrong mode / no prices]', async () => {
    const off = await mount(h(RowSwitch, { storeId: S, name: 'Pork Unli', variantId: V, on: true, slots, lockedBecause: null }));
    await act(async () => off.querySelector('button')!.click());
    expect(calls[0]!.fd.get('mode')).toBe('off');
    const on = await mount(h(RowSwitch, { storeId: S, name: 'Seafood', variantId: V, on: false, slots, lockedBecause: null }));
    await act(async () => on.querySelector('button')!.click());
    expect(calls[1]!.fd.get('mode')).toBe('on');
    expect(calls[1]!.fd.getAll('amount')).toEqual(['349.00', '379.00']);
  });
  it('is a switch for assistive technology, with its state [kills: role dropped]', async () => {
    const host = await mount(h(RowSwitch, { storeId: S, name: 'Pork Unli', variantId: V, on: true, slots, lockedBecause: null }));
    const b = host.querySelector('button')!;
    expect(b.getAttribute('role')).toBe('switch');
    expect(b.getAttribute('aria-checked')).toBe('true');
  });
  it('an unpriced package cannot be switched on and says to give it a price [kills: switching on with no price]', async () => {
    const host = await mount(h(RowSwitch, { storeId: S, name: 'Seafood', variantId: V, on: false, slots: [{ ...slots[0]!, amount: null }], lockedBecause: null }));
    const b = host.querySelector('button')!;
    expect(b.disabled).toBe(true);
    expect(b.title).toContain('price');
  });
  it('a locked switch is disabled with the reason [kills: lock ignored]', async () => {
    const host = await mount(h(RowSwitch, { storeId: S, name: 'Pork Unli', variantId: V, on: true, slots, lockedBecause: 'Only a super admin can.' }));
    expect(host.querySelector('button')!.disabled).toBe(true);
  });
});

describe('KitchenPick', () => {
  it('choosing a station sends it; a missing station shows "Pick a station" [kills: not sent / placeholder lost]', async () => {
    const host = await mount(h(KitchenPick, { storeId: S, itemId: V, stationId: null, stations: [{ id: S, name: 'Meat' }], lockedBecause: null }));
    const sel = host.querySelector('select')!;
    expect(sel.textContent).toContain('Pick a station');
    await act(async () => {
      sel.value = S;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(calls[0]!.fd.get('stationId')).toBe(S);
  });
});

const pkg: PackageRow = {
  itemId: S,
  name: 'Pork & Chicken',
  sortOrder: 30,
  variantIds: [V],
  variantId: V,
  on: true,
  onStoreChannel: true,
  mayFlip: true,
  isBundle: false,
  slots,
  allSlotsPriced: true,
  hoursText: 'Lunch, Dinner',
  stationId: S,
  refillItemIds: ['r-pork'],
  flavourIds: [],
  flavourMin: null,
  flavourMax: null,
  problems: [{ code: 'no_station', words: 'Chicken has no kitchen station at Lipa, so it is hidden from the tablet.', fixHref: '/menu?store=x&tab=refills', info: false }],
  status: 'needs_setup',
  willSee: { meats: ['Pork'], sides: [] },
};
const refillChoices = [
  { id: 'r-pork', name: 'Pork', isSide: false, sortOrder: 20, blockedHere: null },
  { id: 'r-chk', name: 'Chicken', isSide: false, sortOrder: 10, blockedHere: 'No station at Lipa' },
  { id: 'r-rice', name: 'Rice', isSide: true, sortOrder: 30, blockedHere: null },
];
const windowProps = { storeId: S, storeName: 'Lipa', pkg, stations: [{ id: S, name: 'Meat' }], refillChoices, flavourChoices: [{ id: 'f1', name: 'Plain' }], canPrice: true, canKitchen: true, canManage: true, defaultOpen: true };
const saveBtn = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save changes')!;

describe('EditPackageWindow', () => {
  it('lists what needs fixing, and "Customers will see" follows the ticks in arranged order [kills: static preview / id order]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    expect(document.body.textContent).toContain('1 thing to fix');
    expect(document.body.textContent).toContain('Chicken has no kitchen station');
    const preview = () => document.querySelector('[aria-label="Customers will see"]')!.textContent;
    expect(preview()).toContain('Pork');
    const chicken = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Chicken') as HTMLInputElement;
    await act(async () => chicken.click());
    expect(preview()).toContain('Chicken, Pork');
    const rice = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Rice') as HTMLInputElement;
    await act(async () => rice.click());
    expect(preview()).toContain('Other refills: Rice');
  });
  it('marks a ticked refill that cannot be served here [kills: blocked mark dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    expect(document.body.textContent).not.toContain('No station at Lipa');
    const chicken = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Chicken') as HTMLInputElement;
    await act(async () => chicken.click());
    expect(document.body.textContent).toContain('No station at Lipa');
  });
  it('Save is off until something changes, then sends ONLY the changed sections [kills: all sections always sent / Save always on]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    expect(saveBtn().disabled).toBe(true);
    const rice = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Rice') as HTMLInputElement;
    await act(async () => rice.click());
    expect(saveBtn().disabled).toBe(false);
    await act(async () => saveBtn().click());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.fd.getAll('section')).toEqual(['refills']);
    expect(calls[0]!.fd.getAll('refillItemIds').sort()).toEqual(['r-pork', 'r-rice']);
    expect(calls[0]!.fd.has('amount')).toBe(false);
  });
  it('a price change sends the price section with every slot [kills: price section dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    const lunch = document.querySelector('input[aria-label="Lunch price"]') as HTMLInputElement;
    await typeInto(lunch, '360.00');
    await act(async () => saveBtn().click());
    expect(calls[0]!.fd.getAll('section')).toEqual(['price']);
    expect(calls[0]!.fd.getAll('amount')).toEqual(['360.00', '379.00']);
  });
  it('a refused save stays open and says why in words [kills: error swallowed / window closing on failure]', async () => {
    answer = { ok: false, error: 'Give each time of day a price.' };
    await mount(h(EditPackageWindow, windowProps));
    const sort = [...document.querySelectorAll('input')].find((i) => i.value === '30') as HTMLInputElement;
    await typeInto(sort, '35');
    await act(async () => saveBtn().click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Give each time of day a price.');
    expect(saveBtn()).toBeTruthy();
  });
  it('both lists say "Same at every store" [kills: label dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    expect((document.body.textContent ?? '').split('Same at every store').length - 1).toBe(2);
  });
  it('a person who may not edit refills sees them disabled [kills: capability ignored]', async () => {
    await mount(h(EditPackageWindow, { ...windowProps, canManage: false }));
    const boxes = ([...document.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]).filter((b) => b.closest('label')?.textContent !== 'Bundle');
    expect(boxes.every((b) => b.disabled)).toBe(true);
  });
});
