// @vitest-environment happy-dom
/**
 * T-793 - the Categories tab of /menu as one compact table, in a real DOM. Each case says [kills: ...] the mutant it goes red on.
 * Server actions are stubbed: what is under test is what the person sees. Widths and row heights are checked in the browser, not here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined, editCategoryAction: async () => undefined, retireCategoryAction: async () => undefined }));
const nav = vi.hoisted(() => ({ search: 'tab=categories' }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(nav.search) }));

import { CategoriesTab } from '../src/app/menu/CategoriesTab';
import type { CategoryRow, OverviewItem } from '../src/app/menu/lib';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  nav.search = 'tab=categories';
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

const cat = (id: string, name: string, status = 'active'): CategoryRow => ({ id, name, status }) as CategoryRow;
const item = (id: string, categoryId: string, name: string, o: Partial<OverviewItem> = {}): OverviewItem => ({ id, categoryId, name, itemType: 'a_la_carte', status: 'active', missingRule: false, offeredAtStore: true, variantLabels: [], ...o });

const CATS = [cat('c1', 'Grill'), cat('c2', 'Drinks'), cat('c3', 'Empty shelf'), cat('c4', 'Old shelf', 'retired')];
const ITEMS = [
  item('i1', 'c1', 'Pork'),
  item('i2', 'c1', 'Beef set', { itemType: 'package', missingRule: true }),
  item('i3', 'c1', 'Gone', { status: 'retired' }),
  item('i4', 'c2', 'Cola'),
];

type Props = Parameters<typeof CategoriesTab>[0];
async function mount(o: Partial<Props> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const props: Props = { categories: CATS, allItems: ITEMS, rows: ITEMS.filter((i) => i.status === 'active'), q: '', canManage: true, typed: {}, refusal: null, redirectToken: '', storeId: 's1', ...o };
  const draw = async (p: Props) => act(async () => root.render(h(CategoriesTab, p)));
  await draw(props);
  mounted.push(() => root.unmount());
  return { host, redraw: (n: Partial<Props>) => draw({ ...props, ...n }) };
}
const rowsOf = (host: ParentNode) => [...host.querySelectorAll<HTMLElement>('li[data-menu-row]')];
const rowOf = (host: ParentNode, name: string) => rowsOf(host).find((r) => r.id === `category-${CATS.find((c) => c.name === name)!.id}`)!;
/** What the row shows without its window. */
const shown = (row: HTMLElement): HTMLElement => {
  const copy = row.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('dialog').forEach((d) => d.remove());
  return copy;
};
const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
const editDialog = (row: HTMLElement) => row.querySelector('dialog');
const openEdit = (row: HTMLElement) => act(async () => row.querySelector<HTMLButtonElement>('button[aria-label^="Edit "]')!.click());

describe('one table', () => {
  it('has one header row and one row per category, in the shared list style [kills: a card per category]', async () => {
    const { host } = await mount();
    expect(host.querySelectorAll('.menu-list.menu-list-categories')).toHaveLength(1);
    const head = host.querySelectorAll('[role="row"]');
    expect(head).toHaveLength(1);
    expect([...head[0]!.children].map((c) => c.textContent).filter(Boolean)).toEqual(['Category', 'Items', 'Position']);
    expect(rowsOf(host)).toHaveLength(4);
    expect(host.querySelector('section')).toBeNull();
  });
  it('items sit side by side in one wrapping cell, each its own link; the row is not one big link [kills: one item per line; stretched link]', async () => {
    const { host } = await mount();
    const row = rowOf(host, 'Grill');
    const lists = shown(row).querySelectorAll('ul');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.className).toMatch(/\bflex-wrap\b/);
    expect([...lists[0]!.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/menu/items/i1', '/menu/items/i2']);
    expect(row.querySelector('[data-row-link]')).toBeNull();
    for (const a of lists[0]!.querySelectorAll('a')) expect(a.className).toContain('min-h-11');
  });
  it('beside a name only what is not normal [kills: "À la carte" on every item; a badge dropped]', async () => {
    const { host } = await mount();
    const li = [...shown(rowOf(host, 'Grill')).querySelectorAll('ul li')].map(words);
    expect(li).toEqual(['Pork', 'Beef setPackageNo stock rule']);
  });
  it('the count is of ACTIVE items only; "No items" when none; a retired category has its badge [kills: retired item counted]', async () => {
    const { host } = await mount();
    expect(words(rowOf(host, 'Grill'))).toContain('2 active items');
    expect(words(rowOf(host, 'Drinks'))).toContain('1 active item');
    expect(words(rowOf(host, 'Drinks'))).not.toContain('1 active items');
    expect(words(rowOf(host, 'Empty shelf'))).toContain('No items');
    expect(words(rowOf(host, 'Old shelf'))).toContain('Retired');
  });
  it('the empty words differ for a search [kills: one message]', async () => {
    expect(words(rowOf((await mount()).host, 'Empty shelf'))).toContain('No items to show here.');
    document.body.replaceChildren();
    expect(words(rowOf((await mount({ q: 'x', rows: [] })).host, 'Grill'))).toContain('No items here match the search.');
  });
});

describe('who sees what', () => {
  it('position is one link to the arrange page, named for the category, on active rows only [kills: separate "Arrange order" text; retired numbered]', async () => {
    const { host } = await mount();
    const link = shown(rowOf(host, 'Drinks')).querySelector('a[href="/menu/arrange?category=c2"]')!;
    expect(link.textContent).toBe('2 of 3');
    expect(link.getAttribute('aria-label')).toBe('Arrange order: Drinks');
    expect(link.getAttribute('title')).toBe('Arrange order: Drinks');
    expect(words(shown(rowOf(host, 'Drinks')))).not.toContain('Arrange order');
    expect(rowOf(host, 'Old shelf').querySelector('a[href^="/menu/arrange"]')).toBeNull();
  });
  it('a retired category has no button and no window; a viewer who cannot manage sees none [kills: gate dropped]', async () => {
    const { host } = await mount();
    expect(rowOf(host, 'Old shelf').querySelectorAll('button, dialog, form')).toHaveLength(0);
    expect([...shown(rowOf(host, 'Grill')).querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Add items to Grill', 'Edit Grill']);
    document.body.replaceChildren();
    const read = (await mount({ canManage: false })).host;
    for (const row of rowsOf(read)) expect(row.querySelectorAll('button, dialog, form, a[href^="/menu/arrange"]')).toHaveLength(0);
  });
});

describe('the Edit window', () => {
  it('Retire is inside it and not on the row, with its sentence as plain text [kills: red button on every row; help tip kept]', async () => {
    const { host } = await mount();
    const row = rowOf(host, 'Grill');
    expect(words(shown(row))).not.toContain('Retir');
    expect(editDialog(row)!.hasAttribute('open')).toBe(false);
    await openEdit(row);
    const dialog = editDialog(row)!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('Grill');
    expect([...dialog.querySelectorAll('button')].map(words)).toContain('Retire category');
    expect(words(dialog)).toContain('Retiring a category hides it, and every item in it, from every store menu. It is refused while the category still holds active items.');
    expect(host.textContent).not.toContain('Holds ');
  });
  it('a refused rename opens that window again, holding the typing and the reason [kills: typing lost; window shut; reason hidden behind it]', async () => {
    const { host, redraw } = await mount();
    await redraw({ redirectToken: 't1', typed: { c2: { kind: 'typed', fields: { name: 'Grill' } } }, refusal: 'There is already a category with that name.' });
    const dialog = editDialog(rowOf(host, 'Drinks'))!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('Grill');
    expect(words(dialog)).toContain('There is already a category with that name.');
    expect(editDialog(rowOf(host, 'Grill'))!.hasAttribute('open')).toBe(false);
  });
  it('a refused Retire shuts the window, so the reason on the page shows [kills: window left over the page banner]', async () => {
    const { host, redraw } = await mount();
    await openEdit(rowOf(host, 'Grill'));
    await redraw({ redirectToken: 't2', refusal: 'This category still holds active items.' });
    expect(host.querySelectorAll('dialog[open]')).toHaveLength(0);
  });
});
