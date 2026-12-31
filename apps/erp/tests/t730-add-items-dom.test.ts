// @vitest-environment happy-dom
/**
 * T-730 S3 - the Categories tab's "Add items" in a real DOM: one dialog, a searchable checklist of the items that sit in OTHER categories, tick many, one save.
 * The server action is stubbed: what is under test is what the person sees and what is sent. Each case says [kills: ...] the mutant it goes red on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams('tab=categories') }));

import { AddItemsButton, AddItemsHost, type MovableItem } from '../src/app/menu/AddItemsModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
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
async function click(el: Element | null) {
  expect(el, 'element to click is missing').not.toBeNull();
  await act(async () => (el as HTMLElement).click());
}
const text = (el: Element | null): string => el?.textContent ?? '';

const CATS = [{ id: 'c-drinks', name: 'Drinks' }, { id: 'c-grill', name: 'Grill' }, { id: 'c-add', name: 'Add-ons' }];
const ITEMS: MovableItem[] = [
  { id: 'i-coke', name: 'Coke', categoryId: 'c-drinks', categoryName: 'Drinks' },
  { id: 'i-pork', name: 'Pork belly', categoryId: 'c-grill', categoryName: 'Grill' },
  { id: 'i-rice', name: 'Extra rice', categoryId: 'c-add', categoryName: 'Add-ons' },
  { id: 'i-tea', name: 'Iced tea', categoryId: 'c-add', categoryName: 'Add-ons' },
];
const page = () =>
  h(AddItemsHost, {
    categories: CATS,
    items: ITEMS,
    tab: 'categories',
    store: 'store-1',
    children: [h(AddItemsButton, { key: 'd', categoryId: 'c-drinks', name: 'Drinks' }), h(AddItemsButton, { key: 'g', categoryId: 'c-grill', name: 'Grill' })],
  });
const openFor = async (host: HTMLElement, name: string) => click(host.querySelector(`button[aria-label="Add items to ${name}"]`));
const rowsIn = (host: ParentNode) => [...host.querySelectorAll('ul[aria-label="Items to move"] li')].map((l) => text(l));
const search = async (host: ParentNode, q: string) =>
  act(async () => {
    const el = host.querySelector<HTMLInputElement>('input[aria-label="Search items"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, q);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const tick = async (host: ParentNode, name: string) => click([...host.querySelectorAll('ul[aria-label="Items to move"] label')].find((l) => text(l).startsWith(name))?.querySelector('input') ?? null);

describe('Add items', () => {
  it('closed: the checklist is not in the page at all (a search on the tab must not find items in it) [kills: items rendered into a closed dialog]', async () => {
    const host = await mount(page());
    expect(host.querySelector('ul[aria-label="Items to move"]')).toBeNull();
    expect(text(host)).not.toContain('Pork belly');
  });
  it('lists the items of OTHER categories with where they are now, never the category itself [kills: own items offered / category label missing]', async () => {
    const host = await mount(page());
    await openFor(host, 'Drinks');
    expect(rowsIn(host)).toEqual(['Pork bellyGrill', 'Extra riceAdd-ons', 'Iced teaAdd-ons']);
    document.body.querySelector('dialog')!.removeAttribute('open');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') ?? null);
    await openFor(host, 'Grill');
    expect(rowsIn(host)).toEqual(['CokeDrinks', 'Extra riceAdd-ons', 'Iced teaAdd-ons']);
  });
  it('the search narrows by item name or by its category, and ticks survive a search [kills: ticks lost when filtering]', async () => {
    const host = await mount(page());
    await openFor(host, 'Drinks');
    await tick(host, 'Pork belly');
    await search(host, 'add-ons');
    expect(rowsIn(host)).toEqual(['Extra riceAdd-ons', 'Iced teaAdd-ons']);
    await tick(host, 'Iced tea');
    await search(host, '');
    expect(text(host.querySelector('[role="status"]'))).toBe('2 ticked');
    expect([...host.querySelectorAll('input[name="itemId"]')].map((i) => (i as HTMLInputElement).value)).toEqual(['i-pork', 'i-tea']);
  });
  it('Save is off until something is ticked, then says how many; it posts the category, the tab, the store and every ticked item once [kills: wrong category / items dropped / no way back to the store]', async () => {
    const host = await mount(page());
    await openFor(host, 'Drinks');
    const save = () => [...host.querySelectorAll('button[type="submit"]')].find((b) => b.textContent?.startsWith('Add')) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await tick(host, 'Pork belly');
    await tick(host, 'Extra rice');
    expect(save().textContent).toBe('Add 2 items');
    // the test React does not run form actions, so read what the form WOULD send, exactly as a submit does
    const sent = new FormData(host.querySelector('form')!);
    expect(sent.get('categoryId')).toBe('c-drinks');
    expect(sent.get('tab')).toBe('categories');
    expect(sent.get('store')).toBe('store-1');
    expect(sent.getAll('itemId')).toEqual(['i-pork', 'i-rice']);
  });
});

describe('where the button is wired', () => {
  const tab = readFileSync(join(import.meta.dirname, '../src/app/menu/CategoriesTab.tsx'), 'utf8');
  it('only a menu manager sees it, only on an ACTIVE category, and the list is a la carte items only [kills: gate dropped / packages offered]', () => {
    expect(tab).toContain("const manage = canManage && c.status === 'active';");
    expect(tab).toMatch(/const controls: RowControl\[\] = manage[\s\S]*<AddItemsButton categoryId=\{c\.id\} name=\{c\.name\} \/>[\s\S]*: \[\];/);
    expect(tab).toContain("i.itemType === 'a_la_carte' && i.status === 'active'");
  });
});
