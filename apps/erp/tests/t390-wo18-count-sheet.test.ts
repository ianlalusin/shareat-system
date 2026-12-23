import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import postcss from 'postcss';
import { describe, expect, it, vi } from 'vitest';
import {
  SHEET_BLANK_ROWS,
  SHEET_ROWS_PER_COLUMN,
  paginateSheetRows,
  toSheetItems,
  type RawSheetItem,
} from '../src/components/stock-count/sheet-model';
import { CountSheet } from '../src/components/stock-count/CountSheet';
import CountSheetPage from '../src/app/opening-balances/stock-count/sheet/page';

vi.mock('@/lib/store-scope', () => ({
  storePageScope: async () => ({ actor: { orgId: 'org' }, storeId: 's1' }),
}));
vi.mock('@/lib/flash', () => ({ withFlash: async (sp: Promise<object>) => sp }));
vi.mock('../src/app/opening-balances/lib', () => ({
  CONVERSION_DATE: '2027-01-01',
  listStores: async () => [{ id: 's1', name: 'Lipa' }],
  // The default room is deliberately not first, so a first-room fallback is caught.
  loadRooms: async () => [
    { id: 'r-bar', code: 'BAR', name: 'Bar', isDefault: false },
    { id: 'r-kit', code: 'KIT', name: 'Kitchen', isDefault: true },
    { id: 'r-frz', code: 'FRZ', name: 'Freezer', isDefault: false },
  ],
  countedItemIds: async () => new Set<string>(),
  loadSheetItems: async () => [{ id: 'i1', code: 'A-001', name: 'Pork', baseUnit: 'kg', category: 'Meat', purchaseHint: null }],
}));

function mkRaw(over: Partial<RawSheetItem> & { code: string; name: string }): RawSheetItem {
  return {
    id: over.code,
    code: over.code,
    name: over.name,
    kind: over.kind ?? 'raw_material',
    baseUnit: over.baseUnit ?? 'kg',
    status: over.status ?? 'active',
    expenseCategoryId: over.expenseCategoryId ?? null,
    purchaseUnit: over.purchaseUnit ?? null,
    purchaseFactor: over.purchaseFactor ?? null,
  };
}

describe('WO-18 / T-390 — printed stock count sheet model', () => {
  it('includes active stocked items with no movement, excludes retired/merged/service, and sorts by category then name', () => {
    const cats = new Map<string, string>([
      ['cat-meat', 'Meat'],
      ['cat-bev', 'Beverages'],
    ]);
    const raw: RawSheetItem[] = [
      mkRaw({ code: 'PRKB-001', name: 'Pork Belly', expenseCategoryId: 'cat-meat', purchaseUnit: 'box', purchaseFactor: '10.000' }),
      mkRaw({ code: 'BEEF-001', name: 'Beef Shortplate', expenseCategoryId: 'cat-meat' }),
      mkRaw({ code: 'MLKS-001', name: 'Milkis Original', kind: 'retail', baseUnit: 'pcs', expenseCategoryId: 'cat-bev' }),
      mkRaw({ code: 'CHAR-001', name: 'Charcoal', kind: 'supply', baseUnit: 'kg', expenseCategoryId: null }),
      mkRaw({ code: 'RETD-001', name: 'Retired Duck', status: 'inactive', expenseCategoryId: 'cat-meat' }),
      mkRaw({ code: 'MRGD-001', name: 'Merged Pork', status: 'merged', expenseCategoryId: 'cat-meat' }),
      mkRaw({ code: 'RENT-001', name: 'Store Rent', kind: 'service', baseUnit: 'pcs' }),
    ];

    const items = toSheetItems(raw, cats);
    expect(items.map((i) => `${i.category}:${i.name}`)).toEqual([
      'Beverages:Milkis Original',
      'Meat:Beef Shortplate',
      'Meat:Pork Belly',
      'Supply:Charcoal',
    ]);
    expect(items.find((i) => i.code === 'PRKB-001')?.purchaseHint).toBe('1 box = 10 kg');
    // Blind count: SheetItem carries no quantity property.
    for (const item of items) {
      expect('quantity' in item).toBe(false);
    }
  });

  it('paginates into two-column A4 pages, prevents orphan category headings, and keeps all blank rows', () => {
    const items = Array.from({ length: 70 }, (_, idx) => ({
      id: `${idx}`,
      code: `ITM-${String(idx + 1).padStart(3, '0')}`,
      name: `Item ${String(idx + 1).padStart(3, '0')}`,
      baseUnit: 'kg',
      category: idx < 35 ? 'Beverages' : 'Meat',
      purchaseHint: null,
    }));

    const pages = paginateSheetRows(items);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages[0]!.pageNumber).toBe(1);
    expect(pages[0]!.totalPages).toBe(pages.length);
    expect(pages[1]!.pageNumber).toBe(2);

    // Every column stays within SHEET_ROWS_PER_COLUMN and never ends with a bare category header.
    for (const p of pages) {
      for (const col of [p.left, p.right]) {
        expect(col.length).toBeLessThanOrEqual(SHEET_ROWS_PER_COLUMN);
        if (col.length > 0) {
          expect(col[col.length - 1]!.kind).not.toBe('category');
        }
      }
    }

    // All 70 items and all 10 blank rows appear once across the pages.
    const allRows = pages.flatMap((p) => [...p.left, ...p.right]);
    expect(allRows.filter((r) => r.kind === 'item')).toHaveLength(70);
    expect(allRows.filter((r) => r.kind === 'blank')).toHaveLength(SHEET_BLANK_ROWS);
  });
});

describe('WO-18 / T-390 — printed stock count sheet markup', () => {
  it('renders two-column A4 print layout with repeating headings, page number and room on every page, Counted by, blank rows, and zero quantities', () => {
    const cats = new Map<string, string>([['cat-meat', 'Meat']]);
    const items = toSheetItems(
      [
        ...Array.from({ length: 70 }, (_, idx) =>
          mkRaw({
            code: `MT-${String(idx + 1).padStart(3, '0')}`,
            name: `Meat Cut ${String(idx + 1).padStart(3, '0')}`,
            expenseCategoryId: 'cat-meat',
          }),
        ),
        mkRaw({ code: 'OLD-001', name: 'Retired Brisket', status: 'inactive', expenseCategoryId: 'cat-meat' }),
      ],
      cats,
    );

    const html = renderToStaticMarkup(
      createElement(CountSheet, {
        storeName: 'Lipa',
        date: '31 December 2026',
        packs: [{ room: { id: 'room-1', code: 'KIT', name: 'Kitchen' }, items }],
      }),
    );

    // Active unmoved items are on the sheet; retired item is not.
    expect(html).toContain('Meat Cut 001');
    expect(html).toContain('Meat Cut 070');
    expect(html).not.toContain('Retired Brisket');

    // Compact two-column A4 CSS.
    expect(html).toContain('@page');
    expect(html).toContain('A4');
    expect(html).toContain('grid-template-columns: 1fr 1fr');

    // Multi-page: every page carries the room name, its page number, repeating table headers, and Counted by.
    expect(html).toContain('Page 1 of 2');
    expect(html).toContain('Page 2 of 2');
    expect(html.match(/Kitchen \(KIT\)/g)?.length).toBe(2);
    expect(html.match(/Counted by/g)?.length).toBe(2);
    // 2 pages x 2 columns = 4 column tables, each with its own thead (Item / Unit / Qty).
    expect(html.match(/<thead>/g)?.length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('Found here, not listed');

    // Blind count: every Qty cell in the body is completely empty.
    const qtyCells = [...html.matchAll(/<td class="col-qty">([\s\S]*?)<\/td>/g)].map((m) => m[1]!.trim());
    expect(qtyCells.length).toBe(70 + SHEET_BLANK_ROWS);
    expect(qtyCells.every((c) => c === '')).toBe(true);
  });

  it('loadSheetItems reads no stock_movements, opening_counts, or itemsMovedInRoom (stays blind and lists all active stocked items)', () => {
    const libSrc = readFileSync(path.resolve(__dirname, '../src/app/opening-balances/lib.ts'), 'utf8');
    const fnMatch = /export async function loadSheetItems[\s\S]*?\n\}/.exec(libSrc);
    expect(fnMatch, 'loadSheetItems should exist in opening-balances/lib.ts').not.toBeNull();
    const body = fnMatch![0];
    expect(body).toContain('itemsRepo.listItems');
    expect(body).toContain('stockedOnly: true');
    expect(body).not.toContain('itemsMovedInRoom');
    expect(body).not.toContain('countsForRoom');
    expect(body).not.toContain('countsForStore');
    expect(body).not.toContain('stock_movements');
    expect(body).not.toContain('opening_counts');
  });
});

const sheetHtml = renderToStaticMarkup(
  createElement(CountSheet, {
    storeName: 'Lipa',
    date: '31 December 2026',
    packs: [{ room: { id: 'room-1', code: 'KIT', name: 'Kitchen' }, items: [{ id: 'i1', code: 'A-001', name: 'Pork', baseUnit: 'kg', category: 'Meat', purchaseHint: null }] }],
  }),
);
// The sheet always renders one <style> and every match of these groups is non-null.
const sheetCss = /<style>([\s\S]*?)<\/style>/.exec(sheetHtml)![1]!;

/** [classes, elements]: enough for these selectors (no ids). */
function weight(selector: string): [number, number] {
  return [
    selector.match(/\.[\w-]+|\[[^\]]*\]/g)?.length ?? 0,
    selector.split(/[\s>+~]+/).filter((part) => /^[a-z]/.test(part)).length,
  ];
}
const beats = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

describe('T-390 — one paper per page, no scroll bars', () => {
  it('the column wrapper has no overflow class (globals.css turns .overflow-x-auto table boxes into scrollers)', () => {
    const wrappers = [...sheetHtml.matchAll(/<div class="([^"]*)"><table/g)].map((m) => m[1]!);
    expect(wrappers.length).toBeGreaterThan(0);
    for (const cls of wrappers) expect(cls).toBe('count-sheet-col');
  });

  it("the sheet's row heights outrank every global tbody row height", () => {
    const globalRules: string[] = [];
    postcss.parse(readFileSync(path.resolve(__dirname, '../src/app/globals.css'), 'utf8')).walkRules((rule) => {
      if (!rule.nodes.some((n) => n.type === 'decl' && n.prop === 'height')) return;
      globalRules.push(...rule.selectors.filter((sel) => /tbody\s*>\s*tr(:[\w-]+)?$/.test(sel)));
    });
    expect(globalRules).toContain('.erp-page tbody > tr');

    const ours: string[] = [];
    postcss.parse(sheetCss).walkRules((rule) => {
      if (/tr\.count-sheet-(row|cat)$/.test(rule.selector) && rule.nodes.some((n) => n.type === 'decl' && n.prop === 'height'))
        ours.push(rule.selector);
    });
    expect(ours).toHaveLength(2);
    for (const mine of ours)
      for (const theirs of globalRules) expect(beats(weight(mine), weight(theirs)), `${mine} vs ${theirs}`).toBe(true);
  });

  it('a printed page is shorter than the 277mm paper, so the footer cannot spill onto a blank paper', () => {
    const min = Number(/min-height:\s*(\d+)mm/.exec(sheetCss)![1]);
    expect(min).toBeLessThan(277);
  });
});

describe('T-390 — the sheet page renders one room', () => {
  async function open(room?: string) {
    const el = await CountSheetPage({ searchParams: Promise.resolve({ store: 's1', ...(room ? { room } : {}) }) });
    return renderToStaticMarkup(el as never);
  }
  const titles = (html: string) => [...html.matchAll(/<h1 class="count-sheet-title">([\s\S]*?)<\/h1>/g)].map((m) => m[1]!.replaceAll('<!-- -->', ''));

  it('only the chosen room', async () => {
    const html = await open('r-frz');
    expect(titles(html)).toEqual(['Lipa — Freezer (FRZ)']);
    expect(html).toContain('/opening-balances/stock-count/sheet?store=s1&amp;room=r-bar');
  });

  it('no room, or a room of another store, gives the default room', async () => {
    expect(titles(await open())).toEqual(['Lipa — Kitchen (KIT)']);
    expect(titles(await open('elsewhere'))).toEqual(['Lipa — Kitchen (KIT)']);
  });
});
