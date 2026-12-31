// @vitest-environment happy-dom
/**
 * T-794 - the À la carte list of /menu: a row per category that opens to its items, with the two prices typed in place. docs/tasks/794-menu-one-list.md.
 * Server actions are stubbed: what is under test is what the person sees and what is sent. Widths and row heights are checked in the browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const { calls, state, make } = vi.hoisted(() => {
  const calls: { name: string; fd: FormData }[] = [];
  const state: { answer: { ok: true; message: string } | { ok: false; error: string }; gate: Promise<void> | null } = { answer: { ok: true, message: 'ok' }, gate: null };
  const make = (name: string) => async (fd: FormData) => {
    calls.push({ name, fd });
    if (state.gate) await state.gate;
    return state.answer;
  };
  return { calls, state, make };
});
vi.mock('../src/app/menu/package-actions', () => ({ quickPriceAction: make('price'), quickSwitchAction: make('switch'), quickKitchenAction: make('kitchen') }));
vi.mock('../src/app/menu/item-actions', () => ({
  onlinePriceAction: make('online'),
  soldOutTodayAction: make('soldout'),
  moveCategoryAction: make('moveCat'),
  addToMenuAction: make('addToMenu'),
  quickStorePriceAction: make('quickStore'),
  keepPriceAction: make('keep'),
}));
vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined, editCategoryAction: async () => undefined, retireCategoryAction: async () => undefined }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams('tab=items'), useRouter: () => ({}) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: unknown }) => h('a', { href, ...rest }, children as never) }));

import { ItemsTab, type ItemsView } from '../src/app/menu/ItemsTab';
import type { ItemRow } from '../src/app/menu/items-data';
import type { CategoryRow, OverviewItem } from '../src/app/menu/lib';
import type { OnePageData } from '../src/app/menu/one-page-data';
import { costWords, onlineView, storeView, type OnlineViewInput, type StoreViewInput } from '../src/app/menu/row-price';
import { boxView, menuView } from './helpers/menu-view';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  calls.length = 0;
  state.answer = { ok: true, message: 'ok' };
  state.gate = null;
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

const S = '11111111-1111-4111-8111-111111111111';
const slot = (amount: string | null) => [{ daypartId: null, daypartName: null, amount, bundleHeads: null, extraHeadAmount: null }];
const onlineSame = { text: 'Same as store', amount: '150.00', kind: 'same' as const, figure: '' };
const notOnline = { text: 'Not online', amount: null, kind: 'none' as const, figure: '' };

const row = (id: string, categoryId: string, name: string, o: Partial<ItemRow> = {}): ItemRow => ({
  key: id,
  itemId: `item-${id}`,
  variantId: id,
  name,
  itemName: name,
  categoryId,
  categoryName: categoryId === 'c1' ? 'Grill' : 'Drinks',
  on: true,
  slots: slot('150.00'),
  storePrice: '150.00',
  online: onlineSame,
  storeLive: true,
  price: { store: boxView('150.00'), online: boxView('150.00') },
  onHand: null,
  onHandUnit: null,
  stationId: 'st',
  soldOut: false,
  soldOutWhy: null,
  soldOutVariantId: null,
  mayFlip: true,
  notSoldHere: false,
  virtual: null,
  problems: [],
  status: 'ready',
  ...o,
});

const cat = (id: string, name: string, status = 'active') => ({ id, name, status }) as CategoryRow;
const over = (id: string, categoryId: string, name: string, o: Partial<OverviewItem> = {}): OverviewItem => ({ id, categoryId, name, itemType: 'a_la_carte', status: 'active', missingRule: false, offeredAtStore: true, variantLabels: [], ...o });
const CATS = [cat('c1', 'Grill'), cat('c2', 'Drinks'), cat('c3', 'Empty shelf'), cat('c4', 'Old shelf', 'retired')];
const ROWS = [row('v1', 'c1', 'Pork'), row('v2', 'c1', 'Beef'), row('v3', 'c2', 'Cola', { status: 'needs_setup' })];
const OVERVIEW = [over('item-v1', 'c1', 'Pork'), over('item-v2', 'c1', 'Beef'), over('crate', 'c1', 'Crate'), over('item-v3', 'c2', 'Cola'), over('old', 'c1', 'Gone', { status: 'retired' })];
const view = (o: Partial<ItemsView> = {}) => menuView({ categories: CATS, overview: OVERVIEW, ...o });

const data = (o: Partial<OnePageData> = {}): OnePageData =>
  ({
    storeId: S,
    storeName: 'Lipa',
    canPrice: true,
    canPair: true,
    canKitchen: true,
    canManage: true,
    canSell: true,
    stations: [{ id: 'st', name: 'Grill station' }],
    items: ROWS,
    ...o,
  }) as unknown as OnePageData;
const STAFF = { canPrice: false, canKitchen: false, canManage: false };
const PRICER = { canManage: false };

type Props = Parameters<typeof ItemsTab>[0];
async function mount(o: Partial<Props> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const props: Props = { data: data(), rows: ROWS, moveTo: [{ id: 'c1', name: 'Grill' }, { id: 'c2', name: 'Drinks' }], view: view(), ...o };
  const draw = async (p: Props) => act(async () => root.render(h(ItemsTab, p)));
  await draw(props);
  mounted.push(() => root.unmount());
  return { host, redraw: (n: Partial<Props>) => draw({ ...props, ...n }) };
}
const one = (o: Partial<ItemRow> = {}) => {
  const rows = [row('v1', 'c1', 'Pork', o)];
  return { rows, data: data({ items: rows }) };
};

const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const section = (host: ParentNode, name: string) => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
const toggle = (host: ParentNode, name: string) => section(host, name).querySelector<HTMLButtonElement>('h2 button')!;
const open = (host: ParentNode, name: string) => toggle(host, name).getAttribute('aria-expanded') === 'true';
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const names = (host: ParentNode) => [...host.querySelectorAll('section[aria-label]')].map((s) => s.getAttribute('aria-label'));
const line = (host: ParentNode, id = 'v1') => host.querySelector<HTMLElement>(`#row-${id}`)!;
/** What the row itself shows, without the ⋯ list. */
const inRow = (host: ParentNode, selector: string, id = 'v1') => [...line(host, id).querySelectorAll<HTMLElement>(selector)].filter((e) => !e.closest('[data-row-sheet-closed]'));
const box = (host: ParentNode, kind: 'Store' | 'Online', id = 'v1') => line(host, id).querySelector<HTMLInputElement>(`input[aria-label^="${kind} price of"]`)!;
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = (el: HTMLInputElement, k: string) => act(async () => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const leave = (el: HTMLInputElement) => act(async () => el.blur());
const sent = (i = 0) => ({ name: calls[i]!.name, ...Object.fromEntries(calls[i]!.fd.entries()) });
const onSwitch = (host: ParentNode, label: string) => inRow(host, `[role="switch"][aria-label="${label}"]`)[0] as HTMLButtonElement;

describe('one row per category', () => {
  it('the first starts open, the others closed; the name is a button that says so and owns its items [kills: all open; no aria]', async () => {
    const { host } = await mount();
    expect(names(host)).toEqual(['Grill', 'Drinks', 'Empty shelf']);
    expect([open(host, 'Grill'), open(host, 'Drinks')]).toEqual([true, false]);
    const body = document.getElementById(toggle(host, 'Drinks').getAttribute('aria-controls')!)!;
    expect(body.hidden).toBe(true);
    expect(body.querySelector('#row-v3'), 'a closed category keeps its items in the page').not.toBeNull();
    expect(toggle(host, 'Grill').querySelector('a, button')).toBeNull();
  });

  it('opening, closing and Open all / Close all; the state survives a save that redraws [kills: state lost on redraw]', async () => {
    const { host, redraw } = await mount();
    await click(toggle(host, 'Drinks'));
    await redraw({ view: view({ redirectToken: 'after-a-save' }) });
    expect(open(host, 'Drinks')).toBe(true);
    const all = () => [...host.querySelectorAll('button')].find((b) => /^(Open|Close) all$/.test(words(b)))!;
    expect(words(all())).toBe('Open all');
    await click(all());
    expect(names(host).every((n) => open(host, n!))).toBe(true);
    expect(words(all())).toBe('Close all');
    await click(all());
    expect(names(host).every((n) => !open(host, n!))).toBe(true);
  });

  it('a search or a chip opens every category with a match and leaves out the rest [kills: matches hidden in a closed category]', async () => {
    const { host } = await mount({ rows: [ROWS[2]!], view: view({ q: 'cola' }) });
    expect(names(host)).toEqual(['Drinks']);
    expect(open(host, 'Drinks')).toBe(true);
    document.body.replaceChildren();
    const chip = await mount({ rows: [ROWS[0]!, ROWS[2]!], view: view({ show: 'needs' }) });
    expect(names(chip.host)).toEqual(['Grill', 'Drinks']);
    expect([open(chip.host, 'Grill'), open(chip.host, 'Drinks')]).toEqual([true, true]);
  });

  it('closed items keep a typed price and a tick [kills: the body unmounted]', async () => {
    const { host } = await mount();
    state.answer = { ok: false, error: 'no' };
    await type(box(host, 'Store'), '999');
    await click(line(host).querySelector('input[type="checkbox"]')!);
    await click(toggle(host, 'Grill'));
    await click(toggle(host, 'Grill'));
    expect(box(host, 'Store').value).toBe('999');
    expect(line(host).querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  });

  it('the count is of active à la carte items; needs-setup and the not-listed line with the full list [kills: listed rows counted; retired counted]', async () => {
    const { host } = await mount();
    expect(words(toggle(host, 'Grill'))).toContain('3 items');
    expect(words(toggle(host, 'Drinks'))).toContain('1 item');
    expect(words(toggle(host, 'Drinks'))).toContain('1 needs setup');
    expect(words(toggle(host, 'Grill'))).not.toContain('setup');
    expect(words(toggle(host, 'Empty shelf'))).toContain('No items');
    const note = section(host, 'Grill').querySelector('[data-not-listed]')!;
    expect(words(note)).toContain('1 more item is not listed here.');
    expect(note.querySelector('a')!.getAttribute('href')).toBe(`/menu/stores/${S}`);
    expect(section(host, 'Drinks').querySelector('[data-not-listed]')).toBeNull();
  });

  it('an item not sold here has no row on All, and the not-listed line counts it [kills: counted, then missing without a word]', async () => {
    const items = [ROWS[0]!, ROWS[1]!, row('v3', 'c2', 'Cola', { notSoldHere: true })];
    const { host } = await mount({ data: data({ items }), rows: items.slice(0, 2) });
    expect(words(toggle(host, 'Drinks'))).toContain('1 item');
    expect(words(section(host, 'Drinks').querySelector('[data-not-listed]'))).toContain('1 more item is not listed here.');
  });

  it('column names show once in a category that has rows [kills: names repeated per row]', async () => {
    const { host } = await mount();
    expect(section(host, 'Grill').querySelectorAll('[role="row"]')).toHaveLength(1);
    expect(section(host, 'Empty shelf').querySelector('[role="row"]')).toBeNull();
  });

  it('an empty category is listed only for who manages the menu, on All with no search [kills: empty rows for everyone]', async () => {
    expect(names((await mount({ data: data(PRICER) })).host)).toEqual(['Grill', 'Drinks']);
    document.body.replaceChildren();
    expect(names((await mount({ view: view({ q: 'o' }) })).host)).toEqual(['Grill', 'Drinks']);
  });

  it('"Not on the menu yet" is the first row and starts open [kills: hidden behind a click]', async () => {
    const virtual = row('stock:1', '', 'Pork cheek', { variantId: '', virtual: { stockItemId: 's1', code: 'X-1', canAdd: true } });
    const { host } = await mount({ rows: [virtual, ...ROWS] });
    expect(names(host)[0]).toBe('Not on the menu yet');
    expect(open(host, 'Not on the menu yet')).toBe(true);
    expect(open(host, 'Grill')).toBe(true);
  });

  it('Retired shows retired categories without buttons, and retired items as a name, a badge and no controls [kills: controls on retired]', async () => {
    const { host } = await mount({ rows: [], view: view({ show: 'retired' }) });
    expect(names(host)).toEqual(['Grill', 'Old shelf']);
    expect(words(section(host, 'Old shelf'))).toContain('Retired');
    expect([...section(host, 'Old shelf').querySelectorAll('button, dialog, form')].filter((e) => !e.closest('h2'))).toHaveLength(0);
    const gone = section(host, 'Grill').querySelector('li')!;
    expect(gone.querySelector('a')!.getAttribute('href')).toBe('/menu/items/old');
    expect(words(gone)).toBe('GoneRetired');
    expect(gone.querySelector('input, button, select')).toBeNull();
  });
});

const rowControls = (host: ParentNode) => inRow(host, 'input, select, [role="switch"], a[data-edit-for]').map((e) => e.getAttribute('aria-label') ?? words(e.closest('label')));
const categoryButtons = (host: ParentNode) =>
  [...section(host, 'Grill').querySelector('h2')!.parentElement!.querySelectorAll('button, a')].filter((e) => !e.closest('dialog') && !e.closest('h2')).map(words);

describe('who sees what', () => {
  it('admin: Add items, Arrange and Edit on the category; every control in the row, in column order', async () => {
    const { host } = await mount();
    expect(categoryButtons(host)).toEqual(['Add items', 'Arrange', 'Edit']);
    expect(section(host, 'Grill').querySelector('a[aria-label="Arrange order: Grill"]')!.getAttribute('href')).toBe('/menu/arrange?category=c1');
    expect(rowControls(host)).toEqual(['Select Pork', 'Store price of Pork', 'Online price of Pork', 'Kitchen station', 'Pork at this store', 'Online for Pork', 'Pork sold out today', 'Edit Pork']);
    expect(words(inRow(host, 'a[data-edit-for]')[0])).toBe('Edit');
  });
  it('a price manager: boxes and switches, no category buttons and no Edit', async () => {
    const { host } = await mount({ data: data(PRICER) });
    expect(categoryButtons(host)).toEqual([]);
    expect(rowControls(host)).toEqual(['Select Pork', 'Store price of Pork', 'Online price of Pork', 'Kitchen station', 'Pork at this store', 'Online for Pork', 'Pork sold out today']);
  });
  it('staff: Sold out only, prices as plain text [kills: a box or a link for staff]', async () => {
    const { host } = await mount({ data: data(STAFF) });
    expect(categoryButtons(host)).toEqual([]);
    expect(rowControls(host)).toEqual(['Pork sold out today']);
    expect(words(line(host))).toContain('₱150');
    expect(line(host).querySelector('a[href^="/prices"]')).toBeNull();
  });
  it('a row this person cannot flip has disabled boxes with the reason [kills: a box the server refuses]', async () => {
    const { host } = await mount(one({ mayFlip: false }));
    expect(box(host, 'Store').disabled).toBe(true);
    expect(box(host, 'Online').disabled).toBe(true);
    expect(box(host, 'Store').title).toContain('super admin');
  });
  it('the ⋯ holds On, Online, Kitchen, Category and Edit', async () => {
    const { host } = await mount();
    const sheet = words(line(host).querySelector('[data-row-sheet-closed]'));
    for (const w of ['On at Lipa', 'Online', 'Kitchen station', 'Category', 'Edit']) expect(sheet).toContain(w);
  });
});

describe('the store price box', () => {
  it('Enter saves through the quick store price [kills: wrong action]', async () => {
    const { host } = await mount(one());
    await type(box(host, 'Store'), '1,200');
    await key(box(host, 'Store'), 'Enter');
    expect(calls).toHaveLength(1);
    expect(sent()).toEqual({ name: 'quickStore', storeId: S, variantId: 'v1', amount: '1200' });
  });
  it('leaving the box saves [kills: Enter only]', async () => {
    const { host } = await mount(one());
    await type(box(host, 'Store'), '160');
    await leave(box(host, 'Store'));
    expect(sent()).toMatchObject({ name: 'quickStore', amount: '160' });
  });
  it('Escape puts the old value back and does NOT save, not even by the blur [kills: the blur saving the typed text]', async () => {
    const { host } = await mount(one());
    await type(box(host, 'Store'), '999');
    await key(box(host, 'Store'), 'Escape');
    await leave(box(host, 'Store'));
    expect(box(host, 'Store').value).toBe('150.00');
    expect(calls).toHaveLength(0);
  });
  it('Enter then the blur is one call [kills: two saves]', async () => {
    const { host } = await mount(one());
    let release!: () => void;
    state.gate = new Promise((r) => (release = r));
    await type(box(host, 'Store'), '160');
    await key(box(host, 'Store'), 'Enter');
    await leave(box(host, 'Store'));
    await act(async () => release());
    expect(calls).toHaveLength(1);
  });
  it('an unchanged value writes nothing [kills: a save per visit]', async () => {
    const { host } = await mount(one());
    await type(box(host, 'Store'), '150');
    await leave(box(host, 'Store'));
    expect(calls).toHaveLength(0);
    expect(box(host, 'Store').value).toBe('150.00');
  });
  it('a refusal stays under the box in words with the typed text; leaving again does not repeat it [kills: text reverted]', async () => {
    state.answer = { ok: false, error: 'Manual price must be a whole peso amount.' };
    const { host } = await mount(one());
    await type(box(host, 'Store'), '1.5');
    await leave(box(host, 'Store'));
    expect(words(line(host).querySelector('[role="alert"]'))).toBe('Manual price must be a whole peso amount.');
    expect(box(host, 'Store').value).toBe('1.5');
    await act(async () => box(host, 'Store').focus());
    await leave(box(host, 'Store'));
    expect(calls).toHaveLength(1);
  });
  it('an idle box follows a new value from the server; typing in progress survives it [kills: stale box / typing overwritten]', async () => {
    const start = one();
    const { host, redraw } = await mount(start);
    const next = (amount: string) => one({ price: { store: boxView(amount), online: boxView(amount) } });
    await redraw(next('170.00'));
    expect(box(host, 'Store').value).toBe('170.00');
    expect(box(host, 'Online').value).toBe('170.00');
    await type(box(host, 'Store'), '18');
    await redraw(next('175.00'));
    expect(box(host, 'Store').value).toBe('18');
  });
  it('the toast says how many sizes moved [kills: silent]', async () => {
    state.answer = { ok: true, message: 'Price saved. 2 sizes updated too.' };
    const { host } = await mount(one());
    await type(box(host, 'Store'), '160');
    await key(box(host, 'Store'), 'Enter');
    expect(words(document.body)).toContain('Price saved. 2 sizes updated too.');
  });
  it('an item that is off keeps the typed price and stays off; On then sends that price [kills: typing switches it on]', async () => {
    const off = one({ on: false, status: 'off', storeLive: false, online: notOnline, price: { store: boxView('', false), online: boxView('', false) } });
    const { host } = await mount(off);
    expect(onSwitch(host, 'Pork at this store').disabled).toBe(true);
    expect(words(inRow(host, '[data-switch-reason]')[0])).toBe('Type a price first.');
    let release!: () => void;
    state.gate = new Promise((r) => (release = r));
    await type(box(host, 'Store'), '120');
    await leave(box(host, 'Store'));
    expect(calls).toHaveLength(1);
    expect(sent()).toEqual({ name: 'keep', storeId: S, variantId: 'v1', channel: 'store', amount: '120' });
    // pressed straight after typing, while the save is still on its way
    await click(onSwitch(host, 'Pork at this store'));
    await act(async () => release());
    expect(calls[1]!.name).toBe('switch');
    expect([calls[1]!.fd.get('mode'), calls[1]!.fd.get('amount'), calls[1]!.fd.get('slot')]).toEqual(['on', '120', 'all']);
  });
  it('a typed price that is not saved and is not a whole peso blocks On; a stored one with centavos does not [kills: sold at 0 or with centavos]', async () => {
    const off = one({ on: false, status: 'off', storeLive: false, online: notOnline, price: { store: boxView('99.50', false), online: boxView('', false) } });
    const { host } = await mount(off);
    expect(onSwitch(host, 'Pork at this store').disabled).toBe(false);
    state.answer = { ok: false, error: 'no' };
    for (const typed of ['0', '12.50', 'abc']) {
      await type(box(host, 'Store'), typed);
      expect(onSwitch(host, 'Pork at this store').disabled, typed).toBe(true);
      expect(words(inRow(host, '[data-switch-reason]')[0])).toBe('Type a whole peso price.');
    }
    await type(box(host, 'Store'), '');
    expect(words(inRow(host, '[data-switch-reason]')[0])).toBe('Type a price first.');
    await type(box(host, 'Store'), '1,200');
    expect(onSwitch(host, 'Pork at this store').disabled).toBe(false);
  });
  it('another store\'s price is the placeholder, not a value, and On stays blocked [kills: a suggestion sent as the price]', async () => {
    const off = one({ on: false, storeLive: false, online: notOnline, price: { store: { kind: 'box', value: '', live: false, tip: null, suggestion: { amount: '90.00', store: 'Batangas' } }, online: boxView('', false) } });
    const { host } = await mount(off);
    expect(box(host, 'Store').value).toBe('');
    expect(box(host, 'Store').placeholder).toBe('90.00');
    expect(box(host, 'Store').title).toBe('Price at Batangas');
    expect(onSwitch(host, 'Pork at this store').disabled).toBe(true);
  });
  it('a price with words has no box: it links to /prices, searched by the item [kills: a box over a by-hour price]', async () => {
    const { host } = await mount(one({ name: 'Pork (Large)', itemName: 'Pork', price: { store: { kind: 'text', text: 'By hour', title: 'Lunch ₱100, Dinner ₱120', badge: null }, online: boxView('150.00') } }));
    expect(line(host).querySelector('input[aria-label^="Store price"]')).toBeNull();
    const link = line(host).querySelector('a[href^="/prices"]')!;
    expect(link.getAttribute('href')).toBe(`/prices?tab=menu&store=${S}&q=Pork`);
    expect(link.getAttribute('title')).toBe('Lunch ₱100, Dinner ₱120');
  });
});

describe('the online price box and switch', () => {
  it('typing an amount on an online item sets its own price; emptying the box is Same as store [kills: an empty own price]', async () => {
    const { host } = await mount(one());
    await type(box(host, 'Online'), '165');
    await key(box(host, 'Online'), 'Enter');
    expect(sent()).toEqual({ name: 'online', storeId: S, variantId: 'v1', kind: 'own', value: '165', onlyIfOnline: '1' });
    document.body.replaceChildren();
    calls.length = 0;
    const again = await mount(one());
    await type(box(again.host, 'Online'), '');
    await leave(box(again.host, 'Online'));
    expect(sent()).toEqual({ name: 'online', storeId: S, variantId: 'v1', kind: 'same', value: '', onlyIfOnline: '1' });
  });
  it('the rule it follows is part of the box name and tip [kills: an unexplained number]', async () => {
    const { host } = await mount(one({ price: { store: boxView('150.00'), online: { kind: 'box', value: '155.00', live: true, tip: 'Store + ₱5', suggestion: null } }, online: { text: 'Store + ₱5', amount: '155.00', kind: 'pesos', figure: '5' } }));
    expect(box(host, 'Online').getAttribute('aria-label')).toBe('Online price of Pork, Store + ₱5');
    expect(box(host, 'Online').title).toBe('Store + ₱5');
    expect(onSwitch(host, 'Online for Pork').title).toBe('Off and on again gives Same as store, not Store + ₱5.');
  });
  it('online off: typing keeps the price and never puts it online; switching on then uses it as its own [kills: typing goes live / Same as store used]', async () => {
    const off = one({ online: notOnline, price: { store: boxView('150.00'), online: boxView('', false) } });
    const { host } = await mount(off);
    await type(box(host, 'Online'), '170');
    await leave(box(host, 'Online'));
    expect(sent()).toEqual({ name: 'keep', storeId: S, variantId: 'v1', channel: 'online', amount: '170' });
    expect(calls).toHaveLength(1);
    await type(box(host, 'Online'), '175');
    await click(onSwitch(host, 'Online for Pork'));
    expect(sent(1)).toMatchObject({ name: 'online', kind: 'own', value: '175' });
    expect(calls[1]!.fd.has('onlyIfOnline'), 'the switch is how it goes online').toBe(false);
  });
  it('with no kept price, switching on is Same as store [kills: blank own price]', async () => {
    const { host } = await mount(one({ online: notOnline, price: { store: boxView('150.00'), online: boxView('', false) } }));
    await click(onSwitch(host, 'Online for Pork'));
    expect(sent()).toMatchObject({ kind: 'same' });
  });
  it('it needs the item on at the counter, and says which is missing [kills: /prices named]', async () => {
    const off = (store: string) => one({ on: false, storeLive: false, online: notOnline, price: { store: boxView(store, false), online: boxView('', false) } });
    const priced = await mount(off('150.00'));
    expect(words(inRow(priced.host, '[data-switch-reason]').at(-1))).toBe('Switch the item on first.');
    document.body.replaceChildren();
    const unpriced = await mount(off(''));
    expect(words(inRow(unpriced.host, '[data-switch-reason]').at(-1))).toBe('Set a store price first.');
  });
});

const storeIn = (o: Partial<StoreViewInput>): StoreViewInput => ({ live: [{ daypartId: null, amount: '100.00', bundleHeads: null }], slots: [], offPrice: null, lastByHour: false, scheduled: null, cost: null, copiesMain: false, suggestion: null, ...o });
const onlineIn = (o: Partial<OnlineViewInput>): OnlineViewInput => ({ on: true, amount: '100.00', rule: { words: 'Same as store', own: false }, offPrice: null, scheduled: null, counterByHour: false, ...o });
const hours = [
  { daypartId: 'a', daypartName: 'Lunch', amount: '100.00', bundleHeads: null },
  { daypartId: 'b', daypartName: 'Dinner', amount: '120.00', bundleHeads: null },
];

describe('which price columns are a box', () => {
  it('one plain price on sale: a box; a size that copies says so', () => {
    expect(storeView(storeIn({}))).toMatchObject({ kind: 'box', value: '100.00', live: true, tip: null });
    expect(storeView(storeIn({ copiesMain: true }))).toMatchObject({ tip: "Copies the main item's price" });
  });
  it('by hour, a single menu hour, a bundle, and an off item that last sold by hour: no box, every price in the title', () => {
    expect(storeView(storeIn({ live: hours }))).toEqual({ kind: 'text', text: 'By hour', title: 'Lunch ₱100, Dinner ₱120', badge: null });
    expect(storeView(storeIn({ live: [hours[0]!] }))).toMatchObject({ kind: 'text', text: 'By hour' });
    expect(storeView(storeIn({ live: [{ daypartId: null, amount: '900.00', bundleHeads: 3 }] }))).toMatchObject({ kind: 'text', text: 'Bundle' });
    expect(storeView(storeIn({ live: [], slots: slot(null), lastByHour: true }))).toMatchObject({ kind: 'text', text: 'By hour' });
  });
  it('priced from cost: no box on or off, the rule in the title, "New cost" while one waits', () => {
    const cost = { words: costWords('percent_markup', '50.0000'), newCost: true };
    expect(storeView(storeIn({ cost }))).toEqual({ kind: 'text', text: '₱100', title: 'Cost + 50%', badge: 'New cost' });
    expect(storeView(storeIn({ cost, live: [], slots: slot(null) }))).toMatchObject({ kind: 'text', text: 'Not set' });
    expect(costWords('fixed_markup', '5.0000')).toBe('Cost + ₱5');
  });
  it('off: the kept price in a box; another store only as a suggestion; a scheduled price as words', () => {
    expect(storeView(storeIn({ live: [], slots: slot('80.00'), offPrice: '80.00' }))).toMatchObject({ kind: 'box', value: '80.00', live: false });
    expect(storeView(storeIn({ live: [], slots: slot('90.00'), suggestion: { amount: '90.00', store: 'B' } }))).toMatchObject({ value: '', suggestion: { amount: '90.00' } });
    expect(storeView(storeIn({ live: [], slots: slot(null), scheduled: '₱90 from Jan 5' }))).toEqual({ kind: 'text', text: '₱90 from Jan 5', title: null, badge: null });
  });
  it('online: by hour and scheduled are words; off shows the kept price with the tip; own has no rule tip', () => {
    expect(onlineView(onlineIn({ counterByHour: true }))).toMatchObject({ kind: 'text', text: 'By hour', title: 'Same as store' });
    expect(onlineView(onlineIn({ counterByHour: true, bundle: true }))).toMatchObject({ kind: 'text', text: 'Bundle' });
    expect(onlineView(onlineIn({ on: false, counterByHour: true }))).toMatchObject({ kind: 'text', text: 'By hour' });
    expect(onlineView(onlineIn({ on: false, scheduled: '₱90 from Jan 5' }))).toMatchObject({ kind: 'text' });
    expect(onlineView(onlineIn({ on: false, offPrice: '130.00' }))).toMatchObject({ kind: 'box', value: '130.00', live: false, tip: 'Not online yet. Switch Online on to sell it.' });
    expect(onlineView(onlineIn({ rule: { words: '₱160 (its own price)', own: true } }))).toMatchObject({ kind: 'box', tip: null });
  });
});

describe('the category Edit window (T-793)', () => {
  const editButton = (host: ParentNode, name: string) => section(host, name).querySelector<HTMLButtonElement>(`button[aria-label="Edit ${name}"]`)!;
  const dialogOf = (host: ParentNode, name: string) => section(host, name).querySelector('h2')!.parentElement!.querySelector('dialog')!;

  it('rename and Retire by typing the name, both inside; nothing about retiring on the row', async () => {
    const { host } = await mount();
    await click(editButton(host, 'Grill'));
    const dialog = dialogOf(host, 'Grill');
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('Grill');
    expect([...dialog.querySelectorAll<HTMLInputElement>('input[name="store"]')].every((i) => i.value === S)).toBe(true);
    expect([...dialog.querySelectorAll('button')].map(words)).toContain('Retire category');
  });
  it('a refused rename opens that window again, holding the typing and the reason', async () => {
    const { host, redraw } = await mount();
    await redraw({ view: view({ redirectToken: 't1', typed: { c2: { kind: 'typed', fields: { name: 'Grill' } } }, refusal: 'There is already a category with that name.' }) });
    const dialog = dialogOf(host, 'Drinks');
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('Grill');
    expect(words(dialog)).toContain('There is already a category with that name.');
  });
  it('a refused Retire shuts the window, so the reason on the page shows', async () => {
    const { host, redraw } = await mount();
    await click(editButton(host, 'Grill'));
    await redraw({ view: view({ redirectToken: 't2', refusal: 'This category still holds active items.' }) });
    expect(host.querySelectorAll('dialog[open]')).toHaveLength(0);
  });
});
