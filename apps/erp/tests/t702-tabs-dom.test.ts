// @vitest-environment happy-dom
/**
 * T-702 R2 - the Packages and Refills TABS hand the "no kitchen" fact to the ON switch. RowSwitch itself is covered in t672-package-controls-dom; this is the wiring:
 * a row with no station renders the switch disabled with "Pick a kitchen first.", a row with one does not.
 * Mutants: `noKitchen={...}` dropped from PackagesTab or RefillsTab, or inverted, and the matching test goes red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/menu/package-actions', () => {
  const noop = async () => ({ ok: true, message: 'ok' });
  return { quickPriceAction: noop, quickSwitchAction: noop, quickKitchenAction: noop, savePackageSetupAction: noop, quickRefillKindAction: noop, saveRefillFlavoursAction: noop, copyPriceToStoreAction: noop, movePackageAction: noop };
});
vi.mock('../src/app/menu/item-actions', () => {
  const noop = async () => ({ ok: true, message: 'ok' });
  return { onlinePriceAction: noop, soldOutTodayAction: noop, moveCategoryAction: noop, addToMenuAction: noop };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown }) => h('a', { href: p.href }, p.children as never) }));

import { PackagesTab } from '../src/app/menu/PackagesTab';
import { RefillsTab } from '../src/app/menu/RefillsTab';
import type { OnePageData, PackageRow, RefillRow } from '../src/app/menu/one-page-data';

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
const data = {
  storeId: S,
  storeName: 'Lipa',
  hasDayparts: false,
  hourRows: [],
  stations: [{ id: 'st1', name: 'Grill' }],
  canPrice: true,
  canPair: true,
  canKitchen: true,
  canManage: true,
  canSell: true,
  otherStores: [],
  refillChoices: [],
  flavourChoices: [],
} as unknown as OnePageData;

const pkg = (id: string, name: string, stationId: string | null): PackageRow =>
  ({
    itemId: `item-${id}`,
    name,
    sortOrder: 1,
    variantIds: [`var-${id}`],
    variantId: `var-${id}`,
    on: false,
    onStoreChannel: false,
    mayFlip: true,
    isBundle: false,
    slots: [{ daypartId: null, daypartName: null, amount: '349.00', bundleHeads: null, extraHeadAmount: null }],
    allSlotsPriced: true,
    hoursText: 'All day',
    stationId,
    refillItemIds: [],
    flavourIds: [],
    flavoursEvery: false,
    flavourMin: null,
    flavourMax: null,
    problems: [],
    status: 'off',
    willSee: { meats: [], sides: [] },
    hidden: [],
    online: { text: 'Same as store', amount: '349.00', kind: 'same', figure: '' },
  }) as unknown as PackageRow;

const refill = (id: string, name: string, stationId: string | null): RefillRow => ({
  itemId: `item-${id}`,
  name,
  sortOrder: 1,
  isSide: false,
  variantId: `var-${id}`,
  on: false,
  stationId,
  flavourIds: [],
  flavoursLinked: false,
  packageCount: 1,
  problems: [],
  status: 'off',
});

const switches = (host: HTMLElement, name: string) => [...host.querySelectorAll(`[role="switch"][aria-label="${name} at this store"]`)] as HTMLButtonElement[];

describe('T-702 R2: the tabs pass "no kitchen" to the ON switch', () => {
  it('Packages: a package with no kitchen has its switch disabled with "Pick a kitchen first."; one with a kitchen is enabled [kills: noKitchen dropped from PackagesTab]', async () => {
    const host = await mount(h(PackagesTab, { data, rows: [pkg('a', 'Unli Pork', null), pkg('b', 'Unli Beef', 'st1')], openEdit: null }));
    const none = switches(host, 'Unli Pork');
    expect(none.length).toBeGreaterThan(0);
    for (const b of none) {
      expect(b.disabled).toBe(true);
      expect(b.title).toBe('Pick a kitchen first.');
    }
    const has = switches(host, 'Unli Beef');
    expect(has.length).toBeGreaterThan(0);
    for (const b of has) expect(b.disabled).toBe(false);
  });

  it('Refills: a refill with no kitchen has its switch disabled with "Pick a kitchen first."; one with a kitchen is enabled [kills: noKitchen dropped from RefillsTab]', async () => {
    const host = await mount(h(RefillsTab, { data, rows: [refill('a', 'Pork', null), refill('b', 'Beef', 'st1')], openEdit: null }));
    const none = switches(host, 'Pork');
    expect(none.length).toBeGreaterThan(0);
    for (const b of none) {
      expect(b.disabled).toBe(true);
      expect(b.title).toBe('Pick a kitchen first.');
    }
    const has = switches(host, 'Beef');
    expect(has.length).toBeGreaterThan(0);
    for (const b of has) expect(b.disabled).toBe(false);
  });
});
