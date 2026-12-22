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
  };
});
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
  };
});
vi.mock('next/link', () => ({
  default: (p: { href: string; children: unknown; [k: string]: unknown }) =>
    h('a', { href: p.href, 'aria-label': p['aria-label'], 'data-edit-for': p['data-edit-for'], className: p.className }, p.children as never),
}));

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
    stations: [{ id: 'st-1', name: 'Kitchen' }],
    otherStores: [],
    refillChoices: [],
    flavourChoices: [],
    flavourGroupId: 'grp-1',
    itemCategories: [{ id: 'cat-drinks', name: 'Drinks' }],
    itemsLeftOut: 0,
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
  online: onlineView,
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

describe('menu edit gates by role capability', () => {
  it('staff on ItemsTab see ONLY the Sold out switch — no Edit, On switch, checkboxes, batch bar, links, or ⋯ menu', async () => {
    const host = await mount(h(ItemsTab, { data: baseData(), rows: [itemRow], moveTo: MOVE_TO }));
    const switches = [...host.querySelectorAll('[role="switch"]')];
    expect(switches).toHaveLength(1);
    expect(switches[0]!.getAttribute('aria-label')).toContain('sold out');
    expect(host.querySelector('a[data-edit-for]')).toBeNull();
    expect(host.querySelector('a[href="/menu/items/item-1"]')).toBeNull();
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(host.querySelector('[data-row-more]')).toBeNull();
  });

  it('staff on PackagesTab, RefillsTab, and FlavoursTab see zero edit, switch, kitchen, add, or ⋯ controls', async () => {
    const p = await mount(h(PackagesTab, { data: baseData(), rows: [pkgRow], openEdit: null }));
    expect(p.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(p.querySelector('[data-edit-for]')).toBeNull();
    expect(p.querySelector('a[href="/menu/items/pkg-1"]')).toBeNull();
    expect(p.querySelector('[data-row-more]')).toBeNull();

    const r = await mount(h(RefillsTab, { data: baseData(), rows: [refillRow], openEdit: null }));
    expect(r.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(r.querySelector('[data-edit-for]')).toBeNull();
    expect(r.querySelector('select')).toBeNull();
    expect(r.querySelector('a[href="/menu/items/ref-1"]')).toBeNull();
    expect(r.querySelector('[data-row-more]')).toBeNull();

    const f = await mount(h(FlavoursTab, { data: baseData(), rows: [flavourRow], hasAny: true }));
    expect(f.querySelector('input[aria-label="New flavour"]')).toBeNull();
    expect(f.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(f.querySelector('button[aria-label="Rename Garlic"]')).toBeNull();
    expect(f.querySelector('[data-row-more]')).toBeNull();
  });

  it('manager (canPrice + canKitchen, no manage_menu) keeps store controls and never sees catalog Edit or Category', async () => {
    const mgr = baseData({ canPrice: true, canKitchen: true, canManage: false, canSell: true });

    const items = await mount(h(ItemsTab, { data: mgr, rows: [itemRow], moveTo: MOVE_TO }));
    expect(items.querySelector('a[data-edit-for]')).toBeNull();
    expect(items.querySelectorAll('[role="switch"]')).toHaveLength(2); // On + Sold out
    expect(items.querySelector('[data-row-more]')).not.toBeNull();

    const pkgs = await mount(h(PackagesTab, { data: mgr, rows: [pkgRow], openEdit: null }));
    expect(pkgs.querySelector('[data-edit-for="pkg-1"]')).not.toBeNull(); // price + kitchen inside window
    expect(pkgs.querySelectorAll('[role="switch"]')).toHaveLength(1);

    const refs = await mount(h(RefillsTab, { data: mgr, rows: [refillRow], openEdit: null }));
    expect(refs.querySelector('[data-edit-for="ref-1"]')).toBeNull();
    expect(refs.querySelector('[data-row-more]')).toBeNull();
    expect(refs.querySelector('select')).not.toBeNull();
  });

  it('admin (all capabilities) sees Edit, On, Sold out, Category, and ⋯ controls', async () => {
    const admin = baseData({ canPrice: true, canKitchen: true, canManage: true, canSell: true });
    const items = await mount(h(ItemsTab, { data: admin, rows: [itemRow], moveTo: MOVE_TO }));
    expect(items.querySelector('a[data-edit-for="item-1"]')).not.toBeNull();
    expect(items.querySelectorAll('[role="switch"]')).toHaveLength(2);
    expect(items.querySelector('[data-row-more]')).not.toBeNull();
  });
});
