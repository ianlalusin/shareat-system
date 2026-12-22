import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCategoryPills,
  categoryKeyOf,
  filterByCategories,
  lowStockHref,
  orderSetupItems,
  parseLowStockView,
  parseSelectedCats,
  resolveItemCategory,
  toggleCategory,
} from '../src/app/inventory/low-stock/filters';

const ROOT = join(__dirname, '..', '..', '..');

describe('low-stock view & category filter helpers', () => {
  it('parseLowStockView accepts low, setup, all and defaults anything else to low', () => {
    expect(parseLowStockView(undefined)).toBe('low');
    expect(parseLowStockView('')).toBe('low');
    expect(parseLowStockView('other')).toBe('low');
    expect(parseLowStockView('setup')).toBe('setup');
    expect(parseLowStockView('all')).toBe('all');
  });

  it('resolveItemCategory prefers subcategory, then category, then kind label', () => {
    expect(
      resolveItemCategory({
        kind: 'raw_material',
        subcategoryName: 'Noodles',
        categoryName: 'Food',
        kindLabel: 'Raw material',
      }),
    ).toEqual({ key: 'noodles', label: 'Noodles' });

    expect(
      resolveItemCategory({
        kind: 'retail',
        subcategoryName: '  ',
        categoryName: 'Drinks',
        kindLabel: 'Retail item',
      }),
    ).toEqual({ key: 'drinks', label: 'Drinks' });

    expect(
      resolveItemCategory({
        kind: 'supply',
        subcategoryName: null,
        categoryName: null,
        kindLabel: 'Supply',
      }),
    ).toEqual({ key: 'supply', label: 'Supply' });

    expect(categoryKeyOf('Meat (sliced)')).toBe('meat-sliced');
  });

  it('parseSelectedCats dedupes, trims, lowercases and ignores blanks', () => {
    expect(parseSelectedCats(undefined)).toEqual([]);
    expect(parseSelectedCats(' Noodles , drinks,noodles, ')).toEqual(['noodles', 'drinks']);
  });

  it('toggleCategory supports additive multi-select and untoggling', () => {
    const step1 = toggleCategory([], 'noodles');
    expect(step1).toEqual(['noodles']);
    const step2 = toggleCategory(step1, 'drinks');
    expect(step2).toEqual(['noodles', 'drinks']);
    const step3 = toggleCategory(step2, 'noodles');
    expect(step3).toEqual(['drinks']);
    const step4 = toggleCategory(step3, 'drinks');
    expect(step4).toEqual([]);
  });

  it('parseLowStockView survives a duplicated view param', () => {
    expect(parseLowStockView(['setup', 'setup'])).toBe('setup');
  });

  it('orderSetupItems drops thresholded items and puts moving items first, then by name', () => {
    const items = [
      { name: 'Beta', threshold: null, movingWithoutThreshold: false },
      { name: 'Zed', threshold: null, movingWithoutThreshold: true },
      { name: 'Has', threshold: '5', movingWithoutThreshold: true },
      { name: 'Alpha', threshold: null, movingWithoutThreshold: false },
      { name: 'Mid', threshold: null, movingWithoutThreshold: true },
    ];
    expect(orderSetupItems(items).map((i) => i.name)).toEqual(['Mid', 'Zed', 'Alpha', 'Beta']);
  });

  it('filterByCategories returns all rows when empty, and OR-matches when multiple categories are selected', () => {
    const rows = [
      { id: '1', categoryKey: 'noodles' },
      { id: '2', categoryKey: 'drinks' },
      { id: '3', categoryKey: 'meat' },
    ];
    expect(filterByCategories(rows, []).map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(filterByCategories(rows, ['noodles']).map((r) => r.id)).toEqual(['1']);
    expect(filterByCategories(rows, ['noodles', 'drinks']).map((r) => r.id)).toEqual(['1', '2']);
  });

  it('buildCategoryPills counts rows, sorts by count desc then label, and keeps 0-count selected pills clickable', () => {
    const rows = [
      { categoryKey: 'drinks', categoryLabel: 'Drinks' },
      { categoryKey: 'noodles', categoryLabel: 'Noodles' },
      { categoryKey: 'drinks', categoryLabel: 'Drinks' },
    ];
    const allLabels = new Map([
      ['drinks', 'Drinks'],
      ['noodles', 'Noodles'],
      ['sauces', 'Sauces'],
    ]);
    const pills = buildCategoryPills(rows, allLabels, ['noodles', 'sauces'], {
      storeId: 's1',
      view: 'low',
      q: '',
    });
    expect(pills.map((p) => `${p.key}:${p.count}:${p.active}`)).toEqual([
      'drinks:2:false',
      'noodles:1:true',
      'sauces:0:true',
    ]);
    expect(pills[0]!.href).toBe('/inventory/low-stock?store=s1&cat=noodles%2Csauces%2Cdrinks');
    expect(pills[1]!.href).toBe('/inventory/low-stock?store=s1&cat=sauces');
    expect(pills[2]!.href).toBe('/inventory/low-stock?store=s1&cat=noodles');
  });

  it('lowStockHref omits default view, empty cats, and empty query', () => {
    expect(lowStockHref({ storeId: 's1', view: 'low', cats: [], q: '' })).toBe('/inventory/low-stock?store=s1');
    expect(lowStockHref({ storeId: 's1', view: 'setup', cats: ['noodles', 'drinks'], q: 'ramen' })).toBe(
      '/inventory/low-stock?store=s1&view=setup&cat=noodles%2Cdrinks&q=ramen',
    );
  });
});

describe('low-stock page source contracts', () => {
  it('supports view tabs (low/setup/all), multi-select category pills, and keeps EditableRecord on default low view', () => {
    const page = readFileSync(join(ROOT, 'apps/erp/src/app/inventory/low-stock/page.tsx'), 'utf8');
    expect(page).toContain('aria-label="Filter by category"');
    expect(page).toContain('Setup needed');
    expect(page).toContain('<Toolbar hidden={toolbarHidden} q={q}');
    expect(page).toContain("toolbarHidden.cat = selectedCats.join(',')");
    expect(page).toContain('toolbarHidden.view = view');
    expect(page).toContain('orderSetupItems(enrichedItems)');
    expect(page).toContain('filterByCategories(lowRows, selectedCats)');
    expect(page).toContain('filterByCategories(setupItems, selectedCats)');
    expect(page).toContain('filterByCategories(allItems, selectedCats)');
    expect(page).toContain('EditableRecord');
    expect(page).toContain('action={setThresholdAction}');
    expect(page).toContain('LOW_STOCK_THRESHOLD');
    expect(page).toContain('typedFor(sp, LOW_STOCK_THRESHOLD, item.id, actor.personId)');
    expect(page.match(/<HelpTip /g)).toHaveLength(1);
  });
});
