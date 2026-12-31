// @vitest-environment happy-dom
/**
 * Menu edit gates: staff (record_sale only) may toggle "Sold out today" only — never Edit, On/Off,
 * price, kitchen, category, add/rename flavour, or batch actions. Managers (canPrice + canKitchen,
 * no manage_menu) keep store price/on-off/kitchen and never see catalog Edit/Category controls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/menu/package-actions', () => {
  const ok = async () => ({ ok: true as const, message: 'ok' });
  return {
    quickPriceAction: ok,
    quickSwitchAction: ok,
    quickKitchenAction: ok,
    savePackageSetupAction: ok,
    quickRefillKindAction: ok,
    saveRefillFlavoursAction: ok,
    copyPriceToStoreAction: ok,
    movePackageAction: ok,
    reorderPackagesAction: ok,
  };
});
vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined, editCategoryAction: async () => undefined, retireCategoryAction: async () => undefined }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
vi.mock('../src/app/menu/item-actions', () => {
  const ok = async () => ({ ok: true as const, message: 'ok' });
  return {
    onlinePriceAction: ok,
    soldOutTodayAction: ok,
    moveCategoryAction: ok,
    addToMenuAction: ok,
    startFlavourListTabAction: ok,
    addFlavourTabAction: ok,
    renameFlavourTabAction: ok,
    flavourSwitchAction: ok,
    moveFlavourAction: ok,
    reorderFlavoursListAction: ok,
  };
});
vi.mock('next/link', () => ({
  default: (p: { href: string; children: unknown; [k: string]: unknown }) =>
    h('a', { href: p.href, 'aria-label': p['aria-label'], 'data-edit-for': p['data-edit-for'], className: p.className }, p.children as never),
}));

import { menuView, priced } from './helpers/menu-view';
import { ItemsTab } from '../src/app/menu/ItemsTab';
import { PackagesTab } from '../src/app/menu/PackagesTab';
import { RefillsTab } from '../src/app/menu/RefillsTab';
import { FlavoursTab } from '../src/app/menu/FlavoursTab';
import type { OnePageData, PackageRow, RefillRow } from '../src/app/menu/one-page-data';
import type { FlavourRow, ItemRow } from '../src/app/menu/items-data';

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

const S = '11111111-1111-4111-8111-111111111111';
const V1 = '22222222-2222-4222-8222-222222222221';
const MOVE_TO = [{ id: 'cat-drinks', name: 'Drinks' }, { id: 'cat-sides', name: 'Sides' }];
const onlineView = { text: 'Same as store', amount: '150.00', kind: 'same' as const, figure: '' };

const baseData = (overrides: Partial<OnePageData> = {}): OnePageData =>
  ({
    storeId: S,
    storeName: 'Lipa',
    canPrice: false,
    canKitchen: false,
    canManage: false,
    canSell: true,
    hasDayparts: false,
    hourRows: [],
    stations: [{ id: 'st-1', name: 'Kitchen' }],
    otherStores: [],
    refillChoices: [],
    flavourChoices: [],
    flavourGroupId: 'grp-1',
    itemCategories: [{ id: 'cat-drinks', name: 'Drinks' }],
    itemsLeftOut: 0,
    items: [],
    ...overrides,
  }) as unknown as OnePageData;

const itemRow: ItemRow = {
  key: V1,
  itemId: 'item-1',
  variantId: V1,
  soldOutVariantId: null,
  name: 'Coke',
  categoryId: 'cat-drinks',
  categoryName: 'Drinks',
  on: true,
  mayFlip: true,
  slots: [{ daypartId: null, daypartName: null, amount: '50.00', bundleHeads: null, extraHeadAmount: null }],
  storePrice: '50.00',
  online: onlineView,
  onHand: '10',
  onHandUnit: 'pcs',
  stationId: 'st-1',
  soldOut: false,
  soldOutWhy: null,
  problems: [],
  status: 'ready',
  virtual: null,
  itemName: 'Coke',
  storeLive: true,
  price: priced('50.00', '150.00'),
} as unknown as ItemRow;

const pkgRow: PackageRow = {
  itemId: 'pkg-1',
  name: 'Pork Unli',
  sortOrder: 1,
  variantIds: [V1],
  variantId: V1,
  on: true,
  onStoreChannel: true,
  mayFlip: true,
  isBundle: false,
  slots: [{ daypartId: null, daypartName: null, amount: '320.00', bundleHeads: null, extraHeadAmount: null }],
  allSlotsPriced: true,
  hoursText: 'All day',
  stationId: 'st-1',
  refillItemIds: [],
  flavourIds: [],
  flavoursEvery: false,
  flavourMin: null,
  flavourMax: null,
  problems: [],
  status: 'ready',
  willSee: { meats: [], sides: [], flavours: [] },
  hidden: [],
} as unknown as PackageRow;

const refillRow: RefillRow = {
  itemId: 'ref-1',
  name: 'Pork Belly',
  variantId: V1,
  isSide: false,
  on: true,
  stationId: 'st-1',
  flavourIds: [],
  flavoursEvery: false,
  packageCount: 1,
  sortOrder: 1,
  problems: [],
  status: 'ready',
} as unknown as RefillRow;

const flavourRow: FlavourRow = {
  id: 'fl-1',
  name: 'Garlic',
  sortOrder: 1,
  on: true,
  priceDelta: '0.00',
  refills: 1,
  packages: 1,
  setupWords: null,
};

/** What can be acted on inside the ⋯ list: T-790 gives every viewer one for the columns a narrow list drops, as read lines. */
const inMore = (host: Element): string[] => [...host.querySelectorAll('[data-row-sheet-closed] :is(a, button, input, select, textarea)')].map((e) => e.getAttribute('aria-label') ?? e.textContent ?? '');

describe('menu edit gates by role capability', () => {
  it('staff on ItemsTab see ONLY the Sold out switch — no Edit, On switch, checkboxes, batch bar, links, or anything to act on under ⋯', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data: baseData(), rows: [itemRow], moveTo: MOVE_TO }));
    const switches = [...host.querySelectorAll('[role="switch"]')];
    expect(switches).toHaveLength(1);
    expect(switches[0]!.getAttribute('aria-label')).toContain('sold out');
    expect(host.querySelector('a[data-edit-for]')).toBeNull();
    expect(host.querySelector('a[href="/menu/items/item-1"]')).toBeNull();
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(inMore(host)).toEqual([]);
  });

  it('staff on PackagesTab, RefillsTab, and FlavoursTab see zero edit, switch, kitchen or add controls, in the row or under ⋯', async () => {
    const p = await mount(h(PackagesTab, { data: baseData(), rows: [pkgRow], openEdit: null }));
    expect(p.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(p.querySelector('[data-edit-for]')).toBeNull();
    expect(p.querySelector('a[href="/menu/items/pkg-1"]')).toBeNull();
    expect(inMore(p)).toEqual([]);

    const r = await mount(h(RefillsTab, { data: baseData(), rows: [refillRow], openEdit: null }));
    expect(r.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(r.querySelector('[data-edit-for]')).toBeNull();
    expect(r.querySelector('select')).toBeNull();
    expect(r.querySelector('a[href="/menu/items/ref-1"]')).toBeNull();
    expect(inMore(r)).toEqual([]);

    const f = await mount(h(FlavoursTab, { data: baseData(), rows: [flavourRow], hasAny: true }));
    expect(f.querySelector('input[aria-label="New flavour"]')).toBeNull();
    expect(f.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(f.querySelector('button[aria-label="Rename Garlic"]')).toBeNull();
    expect(inMore(f)).toEqual([]);
  });

  it('manager (canPrice + canKitchen, no manage_menu) keeps store controls and never sees catalog Edit or Category', async () => {
    const mgr = baseData({ canPrice: true, canKitchen: true, canManage: false, canSell: true });

    const items = await mount(h(ItemsTab, { view: menuView(), data: mgr, rows: [itemRow], moveTo: MOVE_TO }));
    expect(items.querySelector('a[data-edit-for]')).toBeNull();
    expect([...items.querySelectorAll('[role="switch"]')].filter((e) => !e.closest('[data-row-sheet-closed]'))).toHaveLength(3); // On + Online + Sold out in the row
      expect([...items.querySelectorAll('[data-row-sheet-closed] [role="switch"]')]).toHaveLength(2); // On and Online again, for a narrow list
    expect(items.querySelector('[data-row-more]')).not.toBeNull();

    const pkgs = await mount(h(PackagesTab, { data: mgr, rows: [pkgRow], openEdit: null }));
    expect(pkgs.querySelector('[data-edit-for="pkg-1"]')).not.toBeNull(); // price + kitchen inside window
    expect(pkgs.querySelectorAll('[role="switch"]')).toHaveLength(1);

    const refs = await mount(h(RefillsTab, { data: mgr, rows: [refillRow], openEdit: null }));
    expect(refs.querySelector('[data-edit-for="ref-1"]')).toBeNull();
    expect(inMore(refs)).toEqual(['Kitchen station']); // the picker again, for when its column is dropped
    expect(refs.querySelector('select')).not.toBeNull();
  });

  it('admin (all capabilities) sees Edit, Online, On, Sold out, Category, and ⋯ controls', async () => {
    const admin = baseData({ canPrice: true, canKitchen: true, canManage: true, canSell: true });
    const items = await mount(h(ItemsTab, { view: menuView(), data: admin, rows: [itemRow], moveTo: MOVE_TO }));
    expect(items.querySelector('a[data-edit-for="item-1"]')).not.toBeNull();
    expect([...items.querySelectorAll('[role="switch"]')].filter((e) => !e.closest('[data-row-sheet-closed]'))).toHaveLength(3); // On + Online + Sold out in the row
      expect([...items.querySelectorAll('[data-row-sheet-closed] [role="switch"]')]).toHaveLength(2); // On and Online again, for a narrow list
    expect(items.querySelector('[data-row-more]')).not.toBeNull();
  });
});

const STAFF = () => baseData();
const MANAGER = () => baseData({ canPrice: true, canKitchen: true, canManage: false, canSell: true });
const ADMIN = () => baseData({ canPrice: true, canKitchen: true, canManage: true, canSell: true });
const ROLES = [['staff', STAFF], ['manager', MANAGER], ['admin', ADMIN]] as const;

/** The laptop columns a row fills: every top-level `md:order-N` cell, plus the ⋯ button (placed with an inline style order). */
function rowColumns(row: Element): number[] {
  const cols: number[] = [];
  for (const el of row.querySelectorAll('*')) {
    const m = /(?:^|\s)md:order-(\d+)(?:\s|$)/.exec(el.getAttribute('class') ?? '');
    if (m && !el.parentElement?.closest('[class*="md:order-"]')) cols.push(Number(m[1]));
    if (el.hasAttribute('data-row-more')) cols.push(Number((el as HTMLElement).style.order));
  }
  return cols.sort((a, b) => a - b);
}

describe('desktop columns stay under their headers', () => {
  const tabs = [
    ['Items', (d: OnePageData) => h(ItemsTab, { view: menuView(), data: d, rows: [itemRow], moveTo: MOVE_TO })],
    ['Packages', (d: OnePageData) => h(PackagesTab, { data: d, rows: [pkgRow], openEdit: null })],
    ['Refills', (d: OnePageData) => h(RefillsTab, { data: d, rows: [refillRow], openEdit: null })],
    ['Flavours', (d: OnePageData) => h(FlavoursTab, { data: d, rows: [flavourRow], hasAny: true })],
  ] as const;
  for (const [tab, render] of tabs) {
    for (const [role, make] of ROLES) {
      it(`${tab} as ${role}: every row fills columns 1..N once, in the header's order`, async () => {
        const host = await mount(render(make()));
        const header = host.querySelector('[role="row"]')!;
        const n = header.children.length;
        const row = host.querySelector('li[id^="row-"]')!;
        const cols = rowColumns(row);
        const hasMore = row.querySelector('[data-row-more]') !== null;
        // the ⋯ is the last column; it alone may be absent (nothing after it can shift)
        expect(cols).toEqual(Array.from({ length: hasMore ? n : n - 1 }, (_, i) => i + 1));
      });
    }
  }

  it('closed gates show read-only values: kitchen name on Refills, price change on Flavours', async () => {
    const r = await mount(h(RefillsTab, { data: STAFF(), rows: [refillRow], openEdit: null }));
    expect(r.querySelector('li .md\\:order-2')?.textContent).toBe('Kitchen');
    const f = await mount(h(FlavoursTab, { data: STAFF(), rows: [flavourRow], hasAny: true }));
    expect(f.querySelector('li .md\\:order-3')?.textContent).toBe('no change');
  });
});

describe('menu gates: manager, admin and mutants', () => {
  it('manager on Flavours: price change and On present; rename and add absent', async () => {
    const f = await mount(h(FlavoursTab, { data: MANAGER(), rows: [flavourRow], hasAny: true }));
    expect(f.querySelector('input[aria-label="Garlic price change at this store"]')).not.toBeNull();
    expect(f.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(f.querySelector('button[aria-label="Rename Garlic"]')).toBeNull();
    expect(f.querySelector('input[aria-label="New flavour"]')).toBeNull();
    expect(inMore(f)).toEqual([]);
  });

  it('Refills kitchen picker follows canKitchen alone', async () => {
    const noKitchen = await mount(h(RefillsTab, { data: baseData({ canPrice: true, canKitchen: false }), rows: [refillRow], openEdit: null }));
    expect(noKitchen.querySelector('select[aria-label="Kitchen station"]')).toBeNull();
    const kitchenOnly = await mount(h(RefillsTab, { data: baseData({ canKitchen: true }), rows: [refillRow], openEdit: null }));
    expect(kitchenOnly.querySelector('select[aria-label="Kitchen station"]')).not.toBeNull();
    expect(kitchenOnly.querySelectorAll('[role="switch"]')).toHaveLength(0);
  });

  it('Packages Edit: price-only manager sees Copy price and no Retire; manager-only sees Retire and no Copy price', async () => {
    const stores = [{ id: 's2', name: 'Batangas' }];
    const price = await mount(h(PackagesTab, { data: baseData({ canPrice: true, otherStores: stores }), rows: [pkgRow], openEdit: 'pkg-1' }));
    expect(price.textContent).toContain('Copy price to Batangas');
    expect(price.textContent).not.toContain('Retire');
    const mgr = await mount(h(PackagesTab, { data: baseData({ canManage: true, otherStores: stores }), rows: [pkgRow], openEdit: 'pkg-1' }));
    await act(async () => (mgr.querySelector('#pkg-tab-details') as HTMLButtonElement).click());
    expect(mgr.textContent).toContain('Retire');
    expect(mgr.textContent).not.toContain('Copy price');
    const none = await mount(h(PackagesTab, { data: baseData({ canKitchen: true }), rows: [pkgRow], openEdit: 'pkg-1' }));
    expect(none.textContent).not.toContain('Copy price');
    await act(async () => (none.querySelector('#pkg-tab-details') as HTMLButtonElement).click());
    expect(none.textContent).not.toContain('Retire');
  });

  it('manager has no Category control on Items; admin has it', async () => {
    const m = await mount(h(ItemsTab, { view: menuView(), data: MANAGER(), rows: [itemRow], moveTo: MOVE_TO }));
    expect(m.querySelector('[aria-label*="Category" i][role="combobox"], select[aria-label*="ategory"]')).toBeNull();
    const a = await mount(h(ItemsTab, { view: menuView(), data: ADMIN(), rows: [itemRow], moveTo: MOVE_TO }));
    expect(a.textContent).toContain('Category:');
  });

  it('admin sees everything on Packages, Refills and Flavours', async () => {
    const p = await mount(h(PackagesTab, { data: { ...ADMIN(), otherStores: [{ id: 's2', name: 'Batangas' }] } as OnePageData, rows: [pkgRow], openEdit: 'pkg-1' }));
    expect(p.querySelector('[data-edit-for="pkg-1"]')).not.toBeNull();
    expect(p.querySelectorAll('[role="switch"]')).toHaveLength(2); // row On + Bundle switch in Edit dialog
    for (const w of ['Copy price to Batangas', 'Kitchen station', 'Edit']) expect(p.textContent).toContain(w);
    await act(async () => (p.querySelector('#pkg-tab-details') as HTMLButtonElement).click());
    expect(p.textContent).toContain('Retire');
    const pClosed = await mount(h(PackagesTab, { data: { ...ADMIN(), otherStores: [{ id: 's2', name: 'Batangas' }] } as OnePageData, rows: [pkgRow], openEdit: null }));
    expect(pClosed.querySelectorAll('[role="switch"]')).toHaveLength(1);
    const r = await mount(h(RefillsTab, { data: ADMIN(), rows: [refillRow], openEdit: null }));
    expect(r.querySelector('[data-edit-for="ref-1"]')).not.toBeNull();
    expect(r.querySelectorAll('[role="switch"]')).toHaveLength(2); // On + the inline "Other refill" switch
    expect(r.querySelector('select[aria-label="Kitchen station"]')).not.toBeNull();
    expect(r.textContent).toContain('Other refill');
    const f = await mount(h(FlavoursTab, { data: ADMIN(), rows: [flavourRow], hasAny: true }));
    expect(f.querySelector('input[aria-label="New flavour"]')).not.toBeNull();
    expect(f.querySelector('button[aria-label="Rename Garlic"]')).not.toBeNull();
    expect(f.querySelector('input[aria-label="Garlic price change at this store"]')).not.toBeNull();
    expect(f.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(f.querySelector('[data-row-more]')).not.toBeNull();
  });

  it('batch bar: absent for staff, present for canPrice once a row is ticked', async () => {
    const s = await mount(h(ItemsTab, { view: menuView(), data: STAFF(), rows: [itemRow], moveTo: MOVE_TO }));
    expect(s.querySelector('input[aria-label="Amount to add or take off"]')).toBeNull();
    const m = await mount(h(ItemsTab, { view: menuView(), data: MANAGER(), rows: [itemRow], moveTo: MOVE_TO }));
    expect(m.querySelector('input[aria-label="Amount to add or take off"]')).toBeNull(); // nothing ticked yet
    await act(async () => (m.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    expect(m.querySelector('input[aria-label="Amount to add or take off"]')).not.toBeNull();
  });
});
