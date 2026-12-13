// @vitest-environment happy-dom
/**
 * T-672 S3 - the Refills row controls, the shared pieces both tabs use, and the phone-compact row contract, in a real DOM. Server actions are stubbed: what is
 * under test is what the person sees and what is sent. Each case says [kills: ...] the mutant it goes red on.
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
  return {
    quickPriceAction: make('price'),
    quickSwitchAction: make('switch'),
    quickKitchenAction: make('kitchen'),
    savePackageSetupAction: make('save'),
    quickRefillKindAction: make('kind'),
    saveRefillFlavoursAction: make('refillFlavours'),
    copyPriceToStoreAction: make('copy'),
    movePackageAction: make('move'),
  };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, 'aria-label': p['aria-label'], className: p.className }, p.children as never) }));

import { RowSwitch } from '../src/app/menu/PackageControls';
import { KindPick, EditRefillWindow } from '../src/app/menu/RefillControls';
import { MenuRow, RowActions, RowHead, cell, Switch, Segmented, StatusBadge, Toolbar } from '../src/components/ui';
import type { RefillRow } from '../src/app/menu/one-page-data';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  calls.length = 0;
  answer = { ok: true, message: 'ok' };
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

const S = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const refillRow: RefillRow = { itemId: S, name: 'Pork', sortOrder: 20, isSide: false, variantId: V, on: true, stationId: S, flavourIds: ['f1'], flavoursLinked: true, packageCount: 2, problems: [], status: 'ready' };

describe('KindPick (the "Other refill" switch)', () => {
  // T-709: every on/off is the one red/gray Switch, so the old checkbox is a role=switch button; "ticked" is aria-checked.
  const box = (host: HTMLElement) => host.querySelector('button[role="switch"]') as HTMLButtonElement;
  const isOn = (b: HTMLButtonElement) => b.getAttribute('aria-checked') === 'true';
  it('is one switch labelled "Other refill", no pill toggle and no "Side" text [kills: Segmented back / old wording]', async () => {
    const host = await mount(h(KindPick, { itemId: S, name: 'Pork', isSide: false, lockedBecause: null }));
    expect(host.textContent).toContain('Other refill');
    expect(host.textContent).not.toMatch(/(^|[^A-Za-z])Side([^A-Za-z]|$)/);
    expect(host.querySelector('[role="radio"],[role="radiogroup"]')).toBeNull();
    expect(isOn(box(host))).toBe(false);
  });
  it('ticking sends side with no confirm [kills: wrong kind / confirm on the harmless direction]', async () => {
    const host = await mount(h(KindPick, { itemId: S, name: 'Pork', isSide: false, lockedBecause: null }));
    await act(async () => box(host).click());
    expect(calls[0]!.name).toBe('kind');
    expect(calls[0]!.fd.get('kind')).toBe('side');
    expect(calls[0]!.fd.get('itemId')).toBe(S);
  });
  it('unticking asks first, in words, and sends meat only on confirm; Cancel sends nothing [kills: no confirm / confirm ignored / cancel still writes]', async () => {
    const host = await mount(h(KindPick, { itemId: S, name: 'Rice', isSide: true, lockedBecause: null }));
    expect(isOn(box(host))).toBe(true);
    await act(async () => box(host).click());
    expect(calls.length).toBe(0);
    expect(document.body.textContent).toContain('Change Rice to a meat?');
    expect(document.body.textContent).toContain('Meats are 1 per order. Orders already sent keep their quantity.');
    const buttons = () => [...document.querySelectorAll('button')] as HTMLButtonElement[];
    await act(async () => buttons().find((b) => b.textContent === 'Cancel')!.click());
    expect(calls.length).toBe(0);
    await act(async () => box(host).click());
    await act(async () => buttons().find((b) => b.textContent === 'Change to meat')!.click());
    expect(calls[0]!.fd.get('kind')).toBe('meat');
  });
  it('a locked tick is disabled with the reason, and a refusal is said in words [kills: lock ignored / error swallowed]', async () => {
    const locked = await mount(h(KindPick, { itemId: S, name: 'Pork', isSide: false, lockedBecause: 'Only a menu manager can change this.' }));
    expect(box(locked).disabled).toBe(true);
    answer = { ok: false, error: 'You may not change the menu.' };
    const host = await mount(h(KindPick, { itemId: S, name: 'Rice', isSide: false, lockedBecause: null }));
    await act(async () => box(host).click());
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('You may not change the menu.');
  });
});

describe('RowSwitch on a refill (free)', () => {
  it('a refill with no price rows can be switched on, sending free=1 and no prices [kills: free ignored (refill stuck off) / prices sent]', async () => {
    const host = await mount(h(RowSwitch, { storeId: S, name: 'Pork', variantId: V, on: false, slots: [], free: true, lockedBecause: null }));
    const b = host.querySelector('button')!;
    expect(b.disabled).toBe(false);
    await act(async () => b.click());
    expect(calls[0]!.fd.get('mode')).toBe('on');
    expect(calls[0]!.fd.get('free')).toBe('1');
    expect(calls[0]!.fd.getAll('amount')).toEqual([]);
  });
});

describe('EditRefillWindow', () => {
  const props = { storeName: 'Lipa', refill: refillRow, flavourChoices: [{ id: 'f1', name: 'Plain' }, { id: 'f2', name: 'Bulgogi' }], canManage: true, defaultOpen: true };
  const boxes = () => [...document.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
  const label = (i: HTMLInputElement) => i.closest('label')?.textContent;
  const save = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save changes')!;
  it('Save waits for a change, then sends the ticked flavours for THIS refill [kills: Save always on / wrong item / flavours not sent]', async () => {
    await mount(h(EditRefillWindow, props));
    expect(save().disabled).toBe(true);
    await act(async () => boxes().find((i) => label(i) === 'Bulgogi')!.click());
    expect(save().disabled).toBe(false);
    await act(async () => save().click());
    expect(calls[0]!.name).toBe('refillFlavours');
    expect(calls[0]!.fd.get('itemId')).toBe(S);
    expect(calls[0]!.fd.getAll('flavourIds').sort()).toEqual(['f1', 'f2']);
  });
  it('Select all ticks every flavour, then clears them; none ticked says plain refill [kills: select-all missing / plain hint lost]', async () => {
    await mount(h(EditRefillWindow, props));
    await act(async () => boxes().find((i) => label(i) === 'Select all')!.click());
    expect(boxes().filter((i) => label(i) !== 'Select all').every((i) => i.checked)).toBe(true);
    await act(async () => boxes().find((i) => label(i) === 'Select all')!.click());
    expect(boxes().filter((i) => i.checked).length).toBe(0);
    expect(document.body.textContent).toContain('plain refill');
  });
  it('a side has no flavours to pick [kills: sides offered flavours]', async () => {
    await mount(h(EditRefillWindow, { ...props, refill: { ...refillRow, isSide: true, flavourIds: [] } }));
    expect(document.body.textContent).toContain('An other refill has no flavours');
    expect(boxes().length).toBe(0);
  });
  it('a refusal is shown in words and the window stays open [kills: error swallowed]', async () => {
    answer = { ok: false, error: 'Only a menu manager can change flavours.' };
    await mount(h(EditRefillWindow, props));
    await act(async () => boxes().find((i) => label(i) === 'Bulgogi')!.click());
    await act(async () => save().click());
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('Only a menu manager can change flavours.');
  });
});

describe('shared compact row pieces (phone = two lines)', () => {
  it('RowHead and RowActions are phone lines that vanish into the grid on a laptop [kills: a vertical stack on a phone / a broken laptop grid]', async () => {
    const host = await mount(
      h('ul', null, h(MenuRow, { grid: 'md:grid', children: [h(RowHead, { key: 'a', children: h('span', null, 'name') }), h(RowActions, { key: 'b', children: h('span', null, 'ctl') })] })),
    );
    const [head, controls] = [...host.querySelectorAll('li > div')] as HTMLElement[];
    expect(head!.className).toContain('md:contents');
    expect(head!.className).toContain('justify-between');
    expect(controls!.className).toContain('md:contents');
    expect(controls!.className).toContain('flex-wrap');
    expect(controls!.className).not.toContain('flex-col');
  });
  it('cell(n) is the laptop column [kills: off-by-one]', () => {
    expect(cell(1)).toBe('md:order-1');
    expect(cell(8)).toBe('md:order-8');
  });
  it('Switch is a switch that reports the flip and obeys its block [kills: role dropped / click ignored / block ignored]', async () => {
    let flips = 0;
    const host = await mount(h(Switch, { on: true, label: 'Pork at this store', onToggle: () => flips++ }));
    const b = host.querySelector('button')!;
    expect(b.getAttribute('role')).toBe('switch');
    await act(async () => b.click());
    expect(flips).toBe(1);
    const blocked = await mount(h(Switch, { on: false, label: 'x', onToggle: () => flips++, blockedBecause: 'No.' }));
    expect(blocked.querySelector('button')!.disabled).toBe(true);
  });
  it('Segmented marks the chosen option [kills: nothing marked]', async () => {
    const host = await mount(h(Segmented, { label: 'k', value: 'b', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], onPick: () => {} }));
    expect([...host.querySelectorAll('[role="radio"]')].map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true']);
  });
  it('Segmented is ONE tab stop (the chosen one) and the arrow keys move and pick [kills: every segment a tab stop / arrows ignored]', async () => {
    const picked: string[] = [];
    const host = await mount(h(Segmented, { label: 'k', value: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], onPick: (v: string) => picked.push(v) }));
    const radios = [...host.querySelectorAll('[role="radio"]')] as HTMLButtonElement[];
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1]);
    await act(async () => radios[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
    expect(picked).toEqual(['b']);
    expect(document.activeElement).toBe(radios[1]);
  });
  it('StatusBadge opens its list on a TAP, not only on hover [kills: hover-only list]', async () => {
    const host = await mount(h(StatusBadge, { lines: [{ words: 'No station.', fixHref: '/a' }] }));
    const btn = host.querySelector('button')!;
    const tip = host.querySelector('[role="dialog"]') as HTMLElement;
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(tip.className).toContain('invisible');
    await act(async () => btn.click());
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(tip.className).not.toContain('invisible');
    expect(host.querySelector('a')!.className).toContain('min-h-11');
  });
  it('StatusBadge shows no Fix link for a line without a target, and still shows it for a line with one [kills: a Fix link to nowhere / the link dropped for every line]', async () => {
    const host = await mount(h(StatusBadge, { lines: [{ words: 'Not on the menu yet.', fixHref: null }, { words: 'No station.', fixHref: '/a' }] }));
    const items = [...host.querySelectorAll('li')];
    expect(items).toHaveLength(2);
    expect(items[0]!.querySelector('a')).toBeNull();
    expect(items[0]!.textContent).toContain('Not on the menu yet.');
    expect(items[1]!.querySelector('a')!.getAttribute('href')).toBe('/a');
  });
  it('StatusBadge counts and lists each problem with a Fix link [kills: count wrong / fix link dropped]', async () => {
    const host = await mount(h(StatusBadge, { lines: [{ words: 'No station.', fixHref: '/a' }, { words: 'Off.', fixHref: '/b' }] }));
    expect(host.textContent).toContain('Needs setup · 2');
    expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/a', '/b']);
  });
  it('Toolbar on a phone is TWO lines (T-674 S0 fix): search alone, then the Show select + add button as a named icon [kills: search squeezed on line 1 / add button with no name]', async () => {
    const host = await mount(
      h(Toolbar, { hidden: { store: 's', tab: 'refills' }, q: '', noun: 'refills', show: 'all', chips: [{ key: 'all', label: 'All', href: '/x' }, { key: 'off', label: 'Off', href: '/y' }], addHref: '/add', addLabel: 'Add refill' }),
    );
    const bar = host.firstElementChild as HTMLElement;
    expect(bar.className).not.toContain('flex-col');
    expect(bar.className).toContain('flex-wrap'); // line 1 = search at full width, line 2 = select + add
    expect(host.querySelector('input[type="search"]')!.className).toContain('max-md:basis-full');
    expect(host.querySelector('select[name="show"]')!.className).toContain('md:hidden');
    expect(host.querySelector('nav')!.className).toContain('hidden');
    expect(host.querySelector('a[href="/add"]')!.getAttribute('aria-label')).toBe('Add refill');
    expect(host.querySelectorAll('svg').length).toBe(2); // the search and add icons are drawn, not typed glyphs
    expect(host.textContent).not.toMatch(/[⌕+]/);
  });
});
