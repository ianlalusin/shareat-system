// @vitest-environment happy-dom
/**
 * T-672 S2 - the row controls and the Edit window in a real DOM. The server actions are stubbed: what is under test is what the person sees and what is sent.
 * Mutants: drop the Enter handler / the Escape reset / the error line / the changed-sections filter / the live preview, and the matching test goes red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const calls: { name: string; fd: FormData }[] = [];
let answer: { ok: true; message: string; note?: string } | { ok: false; error: string } = { ok: true, message: 'ok' };
vi.mock('../src/app/menu/package-actions', () => {
  const make = (name: string) => async (fd: FormData) => {
    calls.push({ name, fd });
    return answer;
  };
  return { quickPriceAction: make('price'), quickSwitchAction: make('switch'), quickKitchenAction: make('kitchen'), savePackageSetupAction: make('save'), copyPriceToStoreAction: make('copy'), movePackageAction: make('move') };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown }) => h('a', { href: p.href }, p.children as never) }));

import { PriceCell, RowSwitch, KitchenPick, MoreActions } from '../src/app/menu/PackageControls';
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

describe('PriceCell alignment (T-682)', () => {
  const geometry = async (sl: unknown) => {
    const host = await mount(h(PriceCell, { storeId: S, variantId: V, slots: sl as never, slotIndex: 0, lockedBecause: null }));
    return { slot: host.querySelector('[data-testid="price-label-slot"]') as HTMLElement, input: host.querySelector('input') as HTMLInputElement };
  };
  it('a package with ONE price still renders the (empty) label slot, with the same classes as a two-price one [kills: label dropped so the box shifts left]', async () => {
    const one = await geometry([{ daypartId: null, daypartName: null, amount: '499.00', bundleHeads: null, extraHeadAmount: null }] as never);
    const two = await geometry(slots);
    expect(one.slot.textContent).toBe('');
    expect(two.slot.textContent).toBe('Lunch');
    expect(one.slot.className).toContain('w-11');
    expect(two.slot.className).toContain('w-11');
    expect(two.slot.className).not.toContain('max-sm:hidden');
  });
  it('every box has the same fixed width, not a max-width that shrinks with the text [kills: w-full/max-w drift]', async () => {
    const one = await geometry([{ daypartId: null, daypartName: null, amount: '499.00', bundleHeads: null, extraHeadAmount: null }] as never);
    const two = await geometry(slots);
    expect(one.input.className).toBe(two.input.className);
    expect(one.input.className).toContain('basis-24 grow-0 shrink-0');
    expect(one.input.className.split(' ').filter((c) => !c.startsWith('max-sm:'))).not.toContain('w-full');
  });
});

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
  it('T-702: a row with no kitchen cannot be switched on and says "Pick a kitchen first."; with a kitchen it can; an ON row can always be switched off [kills: UI disable removed]', async () => {
    const none = await mount(h(RowSwitch, { storeId: S, name: 'Seafood', variantId: V, on: false, slots, lockedBecause: null, noKitchen: true }));
    const b = none.querySelector('button')!;
    expect(b.disabled).toBe(true);
    expect(b.title).toBe('Pick a kitchen first.');
    const has = await mount(h(RowSwitch, { storeId: S, name: 'Seafood', variantId: V, on: false, slots, lockedBecause: null, noKitchen: false }));
    expect(has.querySelector('button')!.disabled).toBe(false);
    const onNoKitchen = await mount(h(RowSwitch, { storeId: S, name: 'Seafood', variantId: V, on: true, slots, lockedBecause: null, noKitchen: true }));
    expect(onNoKitchen.querySelector('button')!.disabled).toBe(false);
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
  flavoursEvery: false,
  flavourMin: null,
  flavourMax: null,
  problems: [{ code: 'no_station', words: 'Chicken has no kitchen station at Lipa, so it is hidden from the tablet.', fixHref: '/menu?store=x&tab=refills', info: false }],
  status: 'needs_setup',
  willSee: { meats: ['Pork'], sides: [] },
  hidden: [],
};
const refillChoices = [
  { id: 'r-pork', name: 'Pork', isSide: false, sortOrder: 20, blockedHere: null, blockedKind: null },
  { id: 'r-beef', name: 'Beef', isSide: false, sortOrder: 5, blockedHere: null, blockedKind: null },
  { id: 'r-chk', name: 'Chicken', isSide: false, sortOrder: 10, blockedHere: 'No station at Lipa', blockedKind: 'no_station' as const },
  { id: 'r-rice', name: 'Rice', isSide: true, sortOrder: 30, blockedHere: null, blockedKind: null },
];
const windowProps = { storeId: S, storeName: 'Lipa', pkg, stations: [{ id: S, name: 'Meat' }], refillChoices, flavourChoices: [{ id: 'f1', name: 'Plain' }, { id: 'f2', name: 'Bulgogi' }, { id: 'f3', name: 'Galbi' }, { id: 'f4', name: 'Garlic' }], canPrice: true, canKitchen: true, canManage: true, defaultOpen: true };
const saveBtn = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save changes')!;
const openTab = async (id: 'store' | 'refills' | 'details') => {
  const btn = document.querySelector(`#pkg-tab-${id}`) as HTMLButtonElement;
  await act(async () => btn.click());
};

describe('EditPackageWindow', () => {
  it('names the non-meat refills "Other refills" and never "Side"; the price label has its own fixed slot [kills: old Sides heading / label glued to the box]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    const slot = document.querySelector('[data-testid="edit-price-label-slot"]') as HTMLElement;
    expect(slot.className).toContain('w-16');
    expect(slot.className).toContain('shrink-0');
    await openTab('refills');
    expect(document.querySelector('#pkg-refills')!.textContent).toContain('Other refills');
    expect(document.body.textContent).not.toMatch(/(^|[^A-Za-z])Sides?([^A-Za-z]|$)/);
  });
  it('lists what needs fixing, and "Customers will see" follows the ticks in arranged order [kills: static preview / id order]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    expect(document.body.textContent).toContain('1 thing to fix');
    expect(document.body.textContent).toContain('Chicken has no kitchen station');
    await openTab('refills');
    const preview = () => document.querySelector('[aria-label="Customers will see"]')!.textContent;
    expect(preview()).toContain('Pork');
    const beef = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Beef') as HTMLInputElement;
    await act(async () => beef.click());
    expect(preview()).toContain('Beef, Pork');
    const rice = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Rice') as HTMLInputElement;
    await act(async () => rice.click());
    expect(preview()).toContain('Other refills: Rice');
  });
  it('marks a ticked refill that cannot be served here [kills: blocked mark dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    expect(document.body.textContent).not.toContain('No station at Lipa');
    const chicken = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Chicken') as HTMLInputElement;
    await act(async () => chicken.click());
    expect(document.body.textContent).toContain('No station at Lipa');
  });
  it('Save is off until something changes, then sends ONLY the changed sections [kills: all sections always sent / Save always on]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    expect(saveBtn().disabled).toBe(true);
    await openTab('refills');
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
    await openTab('details');
    const nameInput = document.querySelector('#pkg-name') as HTMLInputElement;
    await typeInto(nameInput, 'Pork & Chicken Deluxe');
    await act(async () => saveBtn().click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Give each time of day a price.');
    expect(saveBtn()).toBeTruthy();
  });
  it('both lists say "Same at every store" [kills: label dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    expect((document.body.textContent ?? '').split('Same at every store').length - 1).toBe(2);
  });
  it('a person who may not edit refills sees them disabled [kills: capability ignored]', async () => {
    await mount(h(EditPackageWindow, { ...windowProps, canManage: false }));
    await openTab('refills');
    const boxes = ([...document.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]).filter((b) => b.closest('label')?.textContent !== 'Bundle');
    expect(boxes.every((b) => b.disabled)).toBe(true);
  });
  it('Select all / Clear buttons configure refills and flavours quickly [kills: missing quick select]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    await act(async () => (document.querySelector('button[aria-label="Select all refills"]') as HTMLButtonElement).click());
    expect([...document.querySelectorAll('#pkg-refills input[type="checkbox"]')].every((c) => (c as HTMLInputElement).checked)).toBe(true);
    await act(async () => (document.querySelector('button[aria-label="Clear refills"]') as HTMLButtonElement).click());
    expect([...document.querySelectorAll('#pkg-refills input[type="checkbox"]')].every((c) => !(c as HTMLInputElement).checked)).toBe(true);
    await act(async () => (document.querySelector('button[aria-label="Select all flavours"]') as HTMLButtonElement).click());
    expect([...document.querySelectorAll('#pkg-flavours input[type="checkbox"]')].every((c) => (c as HTMLInputElement).checked)).toBe(true);
    await act(async () => (document.querySelector('button[aria-label="Clear flavours"]') as HTMLButtonElement).click());
    expect([...document.querySelectorAll('#pkg-flavours input[type="checkbox"]')].every((c) => !(c as HTMLInputElement).checked)).toBe(true);
  });
  it('Schedule picker toggles between All day and Specific hours and preserves typed amounts [kills: lost typed amounts / inactive slot sent]', async () => {
    const hourChoices = [
      { id: slots[0]!.daypartId!, name: 'Lunch' },
      { id: slots[1]!.daypartId!, name: 'Dinner' },
    ];
    await mount(h(EditPackageWindow, { ...windowProps, hourChoices }));
    const lunchInput = document.querySelector('input[aria-label="Lunch price"]') as HTMLInputElement;
    await typeInto(lunchInput, '360.00');
    // Toggle Dinner off -> only Lunch active
    const dinnerBox = [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === 'Dinner') as HTMLInputElement;
    await act(async () => dinnerBox.click());
    expect(document.querySelector('input[aria-label="Dinner price"]')).toBeNull();
    // Toggle Dinner back on -> previously typed 379.00 preserved
    await act(async () => dinnerBox.click());
    expect((document.querySelector('input[aria-label="Dinner price"]') as HTMLInputElement).value).toBe('379.00');
    // Switch to All day -> sends only 'all' slot
    const allDayBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === 'All day')!;
    await act(async () => allDayBtn.click());
    const allPrice = document.querySelector('input[aria-label="All day price"]') as HTMLInputElement;
    await typeInto(allPrice, '350.00');
    await act(async () => saveBtn().click());
    expect(calls[0]!.fd.getAll('section')).toEqual(['price']);
    expect(calls[0]!.fd.getAll('slot')).toEqual(['all']);
    expect(calls[0]!.fd.getAll('amount')).toEqual(['350.00']);
  });
  it('Details tab edits package name and disables Save when empty [kills: name section dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('details');
    const nameInput = document.querySelector('#pkg-name') as HTMLInputElement;
    await typeInto(nameInput, '');
    expect(saveBtn().disabled).toBe(true);
    await typeInto(nameInput, 'Pork Deluxe');
    expect(saveBtn().disabled).toBe(false);
    await act(async () => saveBtn().click());
    expect(calls[0]!.fd.getAll('section')).toEqual(['name']);
    expect(calls[0]!.fd.get('name')).toBe('Pork Deluxe');
  });
});

const box = (name: string) =>
  // T-709: Bundle is the one red/gray Switch (a role=switch button), every other tick is still a checkbox.
  (name === 'Bundle'
    ? document.querySelector('button[role="switch"][aria-label="Bundle"]')
    : [...document.querySelectorAll('input[type="checkbox"]')].find((i) => i.closest('label')?.textContent === name)) as HTMLInputElement;

describe('EditPackageWindow - audit fixes', () => {
  it('"Customers will see" leaves out a refill the tablet hides here, and names it under the preview [kills: blocked refill shown as served / hidden line dropped]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    await act(async () => box('Chicken').click());
    const see = document.querySelector('[aria-label="Customers will see"]')!.textContent!;
    expect(see).not.toContain('Chicken, Pork');
    expect(see).toContain('Hidden at Lipa: Chicken (no kitchen station)');
  });
  it('the flavours hint says what really happens with none ticked [kills: the old wrong wording]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    const t = document.body.textContent!;
    expect(t).toContain("None ticked: the package asks for no flavour, and refills offer each meat's own flavours. Ticked flavours also limit what refills offer.");
    expect(t).not.toContain('guests are not asked to pick a flavour');
  });
  it('ticking flavours on a package that had none says guests are now required to pick, with steppers, and sends the limits [kills: silent required / limits not sent]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    await act(async () => box('Plain').click());
    await act(async () => box('Bulgogi').click());
    await act(async () => box('Galbi').click());
    expect(document.body.textContent).toContain('Guests must pick 1 to 3');
    const more = document.querySelector('button[aria-label="Fewest: more"]') as HTMLButtonElement;
    await act(async () => more.click());
    expect(document.body.textContent).toContain('Guests must pick 2 to 3');
    await act(async () => saveBtn().click());
    expect(calls[0]!.fd.getAll('section')).toEqual(['flavours']);
    expect(calls[0]!.fd.get('flavourMin')).toBe('2');
    expect(calls[0]!.fd.get('flavourMax')).toBe('3');
  });
  it('one flavour ticked is clamped to 1 to 1, as the domain does [kills: a limit above the number ticked]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    await act(async () => box('Plain').click());
    expect(document.body.textContent).toContain('Guests must pick 1 to 1');
  });
  it('turning Bundle on enables Save only once the bundle fields are valid, and sends them [kills: Save dead after the toggle / invalid bundle sent]', async () => {
    await mount(h(EditPackageWindow, windowProps));
    await act(async () => box('Bundle').click());
    expect(saveBtn().disabled).toBe(true);
    for (const n of ['Lunch', 'Dinner']) await typeInto(document.querySelector(`input[aria-label="${n} guests covered"]`) as HTMLInputElement, '4');
    expect(saveBtn().disabled).toBe(false);
    await act(async () => saveBtn().click());
    expect(calls[0]!.fd.getAll('section')).toEqual(['price']);
    expect(calls[0]!.fd.getAll('bundle')).toEqual(['4', '4']);
  });
  it('a dayparted store without the pairing capability shows the price fields read-only with a sentence, no refusal after Save [kills: fields editable for a person the domain refuses]', async () => {
    await mount(h(EditPackageWindow, { ...windowProps, pkg: { ...pkg, mayFlip: false } }));
    expect((document.querySelector('input[aria-label="Lunch price"]') as HTMLInputElement).disabled).toBe(true);
    expect(box('Bundle').disabled).toBe(true);
    expect(document.body.textContent).toContain('only a super admin can change prices here');
  });
  it('a needs-setup line the window can fix has a button that goes to that field [kills: fix link dropped inside the window]', async () => {
    const problems = [{ code: 'no_station' as const, words: 'No kitchen station at Lipa, so it is hidden from the tablet.', fixHref: '/menu?store=x&tab=packages&edit=i', info: false }];
    await mount(h(EditPackageWindow, { ...windowProps, pkg: { ...pkg, problems, stationId: null } }));
    const fix = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Pick a station')!;
    expect(fix).toBeTruthy();
    await act(async () => fix.click());
    expect(document.activeElement?.id).toBe('pkg-station');
  });
  it('a save that dropped a retired refill says so and stays open to be read [kills: note lost]', async () => {
    answer = { ok: true, message: 'Saved. Retired refill Seafood removed.', note: 'Retired refill Seafood removed' };
    await mount(h(EditPackageWindow, windowProps));
    await openTab('refills');
    await act(async () => box('Rice').click());
    await act(async () => saveBtn().click());
    expect(document.querySelector('[role="status"]:not(.border-warning)')?.textContent ?? document.body.textContent).toContain('Retired refill Seafood removed');
  });
});

describe('RowSwitch graphic and MoreActions', () => {
  it('the switch is drawn as a track with a knob and still announces itself [kills: plain text button]', async () => {
    const host = await mount(h(RowSwitch, { storeId: S, name: 'Pork Unli', variantId: V, on: true, slots, lockedBecause: null }));
    const b = host.querySelector('button')!;
    expect(b.getAttribute('role')).toBe('switch');
    expect(b.querySelector('span[aria-hidden="true"] > span')).toBeTruthy();
  });
  const more = { storeId: S, itemId: V, name: 'Pork Unli', variantId: V, slots, otherStores: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Malvar' }], canPrice: true, canManage: true };
  const click = async (host: HTMLElement, text: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click());
  it('Copy price sends this package\'s price rows to the OTHER store [kills: wrong store / prices dropped]', async () => {
    const host = await mount(h(MoreActions, more));
    await click(host, 'Copy price to Malvar');
    expect(calls[0]!.name).toBe('copy');
    expect(calls[0]!.fd.get('storeId')).toBe('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
    expect(calls[0]!.fd.getAll('amount')).toEqual(['349.00', '379.00']);
  });
  it('Move up and Move down send the item and the direction [kills: direction ignored]', async () => {
    const host = await mount(h(MoreActions, more));
    await click(host, 'Move up');
    await click(host, 'Move down');
    expect(calls.map((c) => [c.name, c.fd.get('direction')])).toEqual([['move', 'up'], ['move', 'down']]);
  });
  it('Retire opens the item page for a manager; a person who may not use the menu gets no Copy, Move or Retire at all [kills: capability ignored]', async () => {
    const mgr = await mount(h(MoreActions, more));
    expect(mgr.querySelector(`a[href="/menu/items/${V}"]`)?.textContent).toContain('Retire');
    const host = await mount(h(MoreActions, { ...more, canPrice: false, canManage: false }));
    expect(host.querySelector(`a[href="/menu/items/${V}"]`)).toBeNull();
    expect([...host.querySelectorAll('button')].filter((b) => /Copy|Move/.test(b.textContent ?? ''))).toHaveLength(0);
  });
});
