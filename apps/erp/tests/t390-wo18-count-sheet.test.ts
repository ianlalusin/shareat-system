import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  SHEET_BLANK_ROWS,
  SHEET_ROWS_PER_COLUMN,
  paginateSheetRows,
  toSheetItems,
  type RawSheetItem,
} from '../src/app/opening-balances/stock-count/sheet/sheet-model';
import { CountSheet } from '../src/app/opening-balances/stock-count/sheet/CountSheet';

function mkRaw(over: Partial<RawSheetItem> & { code: string; name: string }): RawSheetItem {
  return {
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
        rooms: [{ id: 'room-1', code: 'KIT', name: 'Kitchen' }],
        items,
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
