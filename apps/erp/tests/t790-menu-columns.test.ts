/**
 * DEF-1094: a narrow menu list drops columns. What a dropped column says stays reachable for a viewer with no rights at all: in the ⋯ list or in the row's sub-line.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/app/menu/package-actions', () => ({}));
vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined, editCategoryAction: async () => undefined, retireCategoryAction: async () => undefined }));
vi.mock('../src/app/menu/item-actions', () => ({}));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

import { menuView, priced } from './helpers/menu-view';
import { ItemsTab } from '../src/app/menu/ItemsTab';
import { PackagesTab } from '../src/app/menu/PackagesTab';
import { RefillsTab } from '../src/app/menu/RefillsTab';

const viewer = {
  storeId: 's', storeName: 'Lipa', canPrice: false, canManage: false, canKitchen: false, canSell: false,
  stations: [{ id: 'st', name: 'Grill station' }], itemCategories: [{ id: 'c', name: 'Drinks' }], itemsLeftOut: 0, items: [], otherStores: [], refillChoices: [], flavourChoices: [], hourRows: [],
} as never;
const slots = [{ daypartId: null, daypartName: null, amount: '150.00', bundleHeads: null, extraHeadAmount: null }];
const online = { text: 'Store + ₱5', amount: '155.00', kind: 'pesos', figure: '5' };
const common = { itemId: 'i', variantId: 'v', on: true, stationId: 'st', mayFlip: true, problems: [], status: 'ready' };

const item = { ...common, key: 'v', name: 'Cola', categoryId: 'c', categoryName: 'Drinks', slots, storePrice: '150.00', online, onHand: '24.000000', onHandUnit: 'pcs', soldOut: false, soldOutWhy: null, soldOutVariantId: null, notSoldHere: false, virtual: null, itemName: 'Cola', storeLive: true, price: priced() };
const pack = { ...common, name: 'Feast', variantIds: ['v'], slots, isBundle: false, willSee: { meats: ['Pork'], sides: [] }, hidden: [], hoursText: 'Lunch only', refillItemIds: ['r'], flavourIds: ['f', 'g'] };
const refill = { ...common, name: 'Pork', isSide: true, flavourIds: [], packageCount: 2 };

/** The ⋯ list and the sub-line, the two places a narrow row still says things. */
function kept(html: string): string {
  const sheet = html.slice(html.indexOf('data-row-sheet-closed'));
  const sub = [...html.matchAll(/<p class="menu-sub[^"]*">([^<]*)<\/p>/g)].map((m) => m[1]).join(' ');
  return `${sheet.replace(/<[^>]+>/g, '')} ${sub}`;
}

describe('a viewer with no rights loses nothing on a narrow list', () => {
  it('items [kills: no read line]', () => {
    const t = kept(renderToStaticMarkup(h(ItemsTab, { view: menuView({ categories: [{ id: 'c', name: 'Drinks', status: 'active' }] as never }), data: viewer, rows: [item as never] })));
    for (const words of ['Kitchen station: Grill station', 'Category: Drinks', 'Online: On']) expect(t).toContain(words);
    expect(t).not.toContain('Stock (base unit)');
    expect(t).not.toContain('Online price:');
  });
  it('packages [kills: hours only in its column]', () => {
    const t = kept(renderToStaticMarkup(h(PackagesTab, { data: viewer, rows: [pack as never], openEdit: null })));
    for (const words of ['Hours: Lunch only', 'Kitchen station: Grill station', '₱150', '1 refill · 2 flavours']) expect(t).toContain(words);
  });
  it('refills [kills: kitchen only in its column]', () => {
    const t = kept(renderToStaticMarkup(h(RefillsTab, { data: viewer, rows: [refill as never], openEdit: null })));
    for (const words of ['Kitchen station: Grill station', 'Other refill: Yes', 'No flavours · in 2 packages']) expect(t).toContain(words);
  });
});

describe('the column rules in globals.css', () => {
  const css = readFileSync(join(__dirname, '../src/app/globals.css'), 'utf8');
  const dropped = [...css.matchAll(/^.*\{ display: none; \}$/gm)].map((m) => m[0]).filter((l) => l.includes('.menu-list-'));

  it('never drops the name, and drops the status column only from the header (the row puts it under the name)', () => {
    expect(dropped.length).toBeGreaterThan(10);
    for (const line of dropped) {
      expect(line).not.toContain("'name'");
      if (line.includes("'status'")) expect(line).toContain("[role='row']");
    }
  });
  it('every dropped column is marked in its tab [kills: a rule that matches nothing]', () => {
    for (const line of dropped) {
      const list = /\.menu-list-(\w+)/.exec(line)![1]!;
      const tab = readFileSync(join(__dirname, `../src/app/menu/${list[0]!.toUpperCase()}${list.slice(1)}Tab.tsx`), 'utf8');
      for (const [, name] of line.matchAll(/data-col='(\w+)'/g)) expect(tab, `${list}: ${name}`).toMatch(new RegExp(`data-col="${name}"|col\\('${name}'`));
    }
  });
});
