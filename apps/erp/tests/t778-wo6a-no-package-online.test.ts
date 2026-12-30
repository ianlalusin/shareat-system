/**
 * T-778 WO-6a: a package offers no online price on the Packages tab, to a viewer who may price or one who may not.
 * MUTANT: the Online price column or ⋯ control left on PackagesTab.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/app/menu/package-actions', () => ({}));
vi.mock('../src/app/menu/item-actions', () => ({}));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

import { PackagesTab } from '../src/app/menu/PackagesTab';

const data = (may: boolean) =>
  ({ storeId: 's', storeName: 'Lipa', canPrice: may, canManage: may, canKitchen: may, canSell: may, stations: [{ id: 'st', name: 'Grill station' }], itemCategories: [], itemsLeftOut: 0, otherStores: [], refillChoices: [], flavourChoices: [], hourRows: [] }) as never;
const pack = {
  itemId: 'i', variantId: 'v', variantIds: ['v'], name: 'Feast', on: true, stationId: 'st', mayFlip: true, problems: [], status: 'ready', isBundle: false, hidden: [], hoursText: 'All day',
  slots: [{ daypartId: null, daypartName: null, amount: '150.00', bundleHeads: null, extraHeadAmount: null }], willSee: { meats: ['Pork'], sides: [] }, refillItemIds: [], flavourIds: [],
  online: { text: 'Store + ₱5', amount: '155.00', kind: 'pesos', figure: '5' },
} as never;

describe('Packages tab', () => {
  it.each([true, false])('shows no online price (may price: %s) [kills: the control left on Packages]', (may) => {
    const html = renderToStaticMarkup(h(PackagesTab, { data: data(may), rows: [pack], openEdit: null }));
    expect(html).toContain('Feast');
    expect(html.toLowerCase()).not.toContain('online');
    expect(html).not.toContain('155');
  });
});
