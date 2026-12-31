// @vitest-environment happy-dom
/**
 * T-673 S3 - the screens in a real DOM: the sold-out badge says WHY (system at zero stock vs a person), "Available again" on an automatic row says what happens next,
 * the store notice, the stock column, the business-rule line, and the findings filter and fix links. Each case says [kills: ...] the mutant it goes red on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const { calls, state, make } = vi.hoisted(() => {
  const calls: { name: string; fd: FormData }[] = [];
  const state: { answer: { ok: true; message: string } } = { answer: { ok: true, message: 'ok' } };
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
  savePackageSetupAction: make('save'),
  copyPriceToStoreAction: make('copy'),
  movePackageAction: make('move'),
}));
vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined, editCategoryAction: async () => undefined, retireCategoryAction: async () => undefined }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
vi.mock('../src/app/menu/item-actions', () => ({
  onlinePriceAction: make('online'),
  soldOutTodayAction: make('soldout'),
  moveCategoryAction: make('moveCat'),
  addToMenuAction: make('addToMenu'),
  startFlavourListTabAction: make('startFlavours'),
  addFlavourTabAction: make('addFlavour'),
  renameFlavourTabAction: make('renameFlavour'),
  flavourSwitchAction: make('flavourSwitch'),
  moveFlavourAction: make('moveFlavour'),
}));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, 'aria-label': p['aria-label'], 'data-edit-for': p['data-edit-for'], className: p.className }, p.children as never) }));

import { menuView, priced } from './helpers/menu-view';
import { ItemsTab, SoldOutBadge } from '../src/app/menu/ItemsTab';
import { SaleStockNotice } from '../src/app/menu/SaleStockNotice';
import { soldOutWhyOf } from '../src/app/menu/items-data';
import { lowersStockWords } from '../src/app/settings/business-rules/lib';
import { filterFindings, findingFixLinks, firstParam } from '../src/app/findings/lib';
import type { OnePageData } from '../src/app/menu/one-page-data';
import type { ItemRow } from '../src/app/menu/items-data';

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
const text = (el: Element | null): string => el?.textContent ?? '';

const S = '11111111-1111-4111-8111-111111111111';
const VA = '22222222-2222-4222-8222-222222222221';
const VM = '22222222-2222-4222-8222-222222222222';
const VN = '22222222-2222-4222-8222-222222222223';
const view = { text: 'Same as store', amount: '150.00', kind: 'same' as const, figure: '' };
const item = (o: Partial<ItemRow> & { variantId: string; name: string }): ItemRow => ({
  key: o.variantId,
  itemId: `item-${o.variantId}`,
  categoryId: 'cat-drinks',
  categoryName: 'Drinks',
  on: true,
  slots: [{ daypartId: null, daypartName: null, amount: '150.00', bundleHeads: null, extraHeadAmount: null }],
  storePrice: '150.00',
  online: view,
  itemName: o.name,
  storeLive: true,
  price: priced(),
  onHand: '24.000000',
  onHandUnit: 'pcs',
  stationId: 'st1',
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
const rows: ItemRow[] = [
  item({ variantId: VA, name: 'Coke', onHand: '0.000000', soldOut: true, soldOutWhy: { auto: true, by: 'POS usage pull (system)', at: '2:05 pm' } }),
  item({ variantId: VM, name: 'Sprite', soldOut: true, soldOutWhy: { auto: false, by: 'Ana Reyes', at: '1:30 pm' } }),
  item({ variantId: VN, name: 'Water', onHand: null }),
];
const data = {
  storeId: S,
  storeName: 'Lipa',
  hasDayparts: false,
  stations: [{ id: 'st1', name: 'Bar' }],
  canPrice: true,
  canPair: true,
  canKitchen: true,
  canManage: true,
  canSell: true,
  otherStores: [],
  packages: [],
  refills: [],
  items: rows,
  itemCategories: [{ id: 'cat-drinks', name: 'Drinks' }],
  itemsLeftOut: 0,
} as unknown as OnePageData;

describe('sold-out badge says why', () => {
  it('an automatic mark reads "Sold out · stock 0"; a person mark reads "Sold out" with who and when on hover [kills: both rows read the same / who+when missing]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const coke = host.querySelector(`#row-${VA}`)!;
    const sprite = host.querySelector(`#row-${VM}`)!;
    expect(text(coke)).toContain('Sold out · stock 0');
    expect(text(sprite)).not.toContain('stock 0');
    expect(text(sprite)).toContain('Sold out');
    const spriteHover = [...sprite.querySelectorAll('[title]')].map((n) => n.getAttribute('title')).join('|');
    expect(spriteHover).toContain('Ana Reyes');
    expect(spriteHover).toContain('1:30 pm');
    const cokeHover = [...coke.querySelectorAll('[title]')].map((n) => n.getAttribute('title')).join('|');
    expect(cokeHover).toContain('stock at this store reached 0');
  });
  it('"Available again" on an automatic row says it goes sold out again at the next sale if stock is still 0; a manual row says nothing of it [kills: rule 7 consequence unsaid / said on manual rows]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const coke = host.querySelector(`#row-${VA}`)!;
    expect(coke.querySelector('[data-auto-sold-out]')?.getAttribute('title')).toContain('goes sold out again at the next sale if stock is still 0');
    // the ⋯ list spells it out in a visible line (the Sold out switch itself is in the row now, so the note moved to the ⋯)
    await act(async () => (coke.querySelector('[data-row-more]') as HTMLButtonElement).click());
    expect(document.querySelector(`#row-${VA} dialog [data-auto-clear-note], dialog [data-auto-clear-note]`)?.textContent).toContain('next sale if stock is still 0');
    const sprite = host.querySelector(`#row-${VM}`)!;
    expect(sprite.querySelector('[data-auto-sold-out]')).toBeNull();
    await act(async () => (sprite.querySelector('[data-row-more]') as HTMLButtonElement).click());
    expect(sprite.querySelectorAll('[data-auto-clear-note]').length).toBe(0);
    expect(document.querySelectorAll('[data-auto-clear-note]').length).toBe(1);
  });
  it('switching an automatic row off still sends the existing clear (soldOut=0) [kills: override rewired / switch dead on auto rows]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const sw = host.querySelector<HTMLElement>(`#row-${VA} [role="switch"][aria-label="Coke sold out today"]`)!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    await act(async () => sw.click());
    expect(calls.filter((c) => c.name === 'soldout').map((c) => c.fd.get('soldOut'))).toContain('0');
  });
  it('stock column is removed from ItemsTab (lives on /items & /inventory)', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    expect(host.querySelector(`#row-${VA} [title^="On hand"]`)).toBeNull();
    expect(host.querySelector(`#row-${VN} [title^="On hand"]`)).toBeNull();
  });
  it('row shows Online, On, Sold out switches, circular Edit link, and narrow-screen ⋯', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const li = host.querySelector(`#row-${VA}`)!;
    expect(li.querySelector('[role="switch"][aria-label="Online for Coke"]')).not.toBeNull();
    expect(li.querySelector('[role="switch"][aria-label="Coke at this store"]')).not.toBeNull();
    expect(li.querySelector('[role="switch"][aria-label="Coke sold out today"]')).not.toBeNull();
    expect(li.querySelector('[data-edit-for]')).not.toBeNull();
    expect(li.querySelector('[data-row-more]')).not.toBeNull();
  });
});

describe('soldOutWhyOf picks the right mark', () => {
  const at = new Date('2026-12-04T06:05:00Z');
  const mark = (o: Partial<{ menuItemId: string; variantId: string | null; reason: string; setByName: string }>) => ({ menuItemId: 'i1', variantId: null, reason: 'manual', setByName: 'Ana', setAt: at, ...o });
  it('a person mark wins over the system one; another size mark is not this size [kills: auto shadows a person / size mix-up]', () => {
    expect(soldOutWhyOf([mark({ reason: 'auto_stock', setByName: 'sys' }), mark({})], 'i1', 'v1', true)).toMatchObject({ auto: false, by: 'Ana' });
    expect(soldOutWhyOf([mark({ variantId: 'v2' })], 'i1', 'v1')).toBeNull();
    expect(soldOutWhyOf([mark({ reason: 'auto_stock', variantId: 'v1' })], 'i1', 'v1')).toMatchObject({ auto: true });
    expect(soldOutWhyOf([], 'i1', 'v1')).toBeNull();
  });
  it('the name of the person is only for a viewer who manages the store settings; everyone else reads "staff" and still gets the time [kills: name shown to every viewer]', async () => {
    expect(soldOutWhyOf([mark({})], 'i1', 'v1', false)).toMatchObject({ auto: false, by: 'staff', at: expect.any(String) });
    expect(soldOutWhyOf([mark({})], 'i1', 'v1')).toMatchObject({ by: 'staff' });
    const host = await mount(h(SoldOutBadge, { why: soldOutWhyOf([mark({})], 'i1', 'v1', false) }));
    expect(host.innerHTML).toContain('Marked sold out by staff at ');
    expect(host.innerHTML).not.toContain('Ana');
  });
});

describe('store notice on the menu page', () => {
  it('a store that lowers stock says so [kills: notice missing]', async () => {
    const host = await mount(h(SaleStockNotice, { status: { orgFlagOn: true, lowers: true, whyNot: null }, storeId: S, storeName: 'Lipa' }));
    expect(text(host)).toContain('This store lowers stock at each sale');
    expect(host.querySelector('a')).toBeNull();
  });
  it('setting On but the new POS is not live: says so and links to the store page [kills: reasons swapped]', async () => {
    const host = await mount(h(SaleStockNotice, { status: { orgFlagOn: true, lowers: false, whyNot: 'pos_not_live' }, storeId: S, storeName: 'Lipa', canManageStores: true }));
    expect(text(host)).toContain('new POS is not live');
    expect(host.querySelector('a')?.getAttribute('href')).toBe(`/admin/stores/${S}`);
  });
  it('not live, but the viewer cannot manage stores: plain words, no link to the store page [kills: store link shown to everyone]', async () => {
    const host = await mount(h(SaleStockNotice, { status: { orgFlagOn: true, lowers: false, whyNot: 'pos_not_live' }, storeId: S, storeName: 'Lipa', canManageStores: false }));
    expect(text(host)).toContain('new POS is not live');
    expect(host.querySelector('a')).toBeNull();
    expect(host.innerHTML).not.toContain('/admin/stores');
  });
  it('setting Off: nothing is drawn [kills: notice shown while Off]', async () => {
    const host = await mount(h(SaleStockNotice, { status: { orgFlagOn: false, lowers: false, whyNot: null }, storeId: S, storeName: 'Lipa' }));
    expect(host.textContent).toBe('');
  });
});

describe('business rules line', () => {
  it('names the stores it applies to; says why when none [kills: line without stores / same words On and Off]', () => {
    expect(lowersStockWords(true, [{ name: 'Lipa' }, { name: 'Tanauan' }])).toBe('Applies today to: Lipa, Tanauan.');
    expect(lowersStockWords(true, [])).toContain('usage source set to the menu rules');
    expect(lowersStockWords(false, [])).toContain('while it is Off');
  });
});

describe('findings: a repeated ?store= takes the first value', () => {
  it('array -> first, string -> itself, missing -> undefined [kills: last value wins / array passed through]', () => {
    expect(firstParam(['a', 'b'])).toBe('a');
    expect(firstParam('c')).toBe('c');
    expect(firstParam(undefined)).toBeUndefined();
    expect(firstParam([])).toBeUndefined();
  });
});

describe('findings: the sale-stock filter and fix links', () => {
  const f = [
    { kind: 'saleStockShort', storeId: 'a' },
    { kind: 'saleStockFailed', storeId: 'b' },
    { kind: 'saleStockNeedsSetup', storeId: 'a' },
    { kind: 'depreciationNotBooked', storeId: 'a' },
  ];
  it('only=saleStock keeps the three sale kinds; store keeps one store; an unknown value hides nothing [kills: filter leaks other kinds / ignores store / unknown hides all]', () => {
    expect(filterFindings(f, { only: 'saleStock' }).map((x) => x.kind)).toEqual(['saleStockShort', 'saleStockFailed', 'saleStockNeedsSetup']);
    expect(filterFindings(f, { only: 'saleStock', store: 'a' }).map((x) => x.kind)).toEqual(['saleStockShort', 'saleStockNeedsSetup']);
    expect(filterFindings(f, { only: 'whatever' })).toHaveLength(4);
  });
  it('a short sale is fixed by receiving the delivery or counting, for that store; a recipe by the recipes [kills: no fix link / wrong store / wrong page]', () => {
    expect(findingFixLinks('saleStockShort', 'a')).toEqual([
      { label: 'Receive a delivery', href: '/inventory/deliveries?store=a' },
      { label: 'Count the stock', href: '/inventory/counts?store=a' },
    ]);
    expect(findingFixLinks('saleStockFailed', 'a').map((l) => l.href)).toEqual(['/inventory/counts?store=a']);
    expect(findingFixLinks('saleStockNeedsSetup', 'a').map((l) => l.href)).toEqual(['/inventory/cookbook']);
    expect(findingFixLinks('depreciationNotBooked', 'a')).toEqual([]);
  });
});
