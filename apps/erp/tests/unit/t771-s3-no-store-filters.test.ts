import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-771 S3 - the report and list filters lose their in-page store selector; the store comes from the top bar (bible row 599).
 * A source census: each file listed below must not render a store chooser (`<Select|Picker|select name="store">`, `StorePicker`, a visible `name="storeId"` input)
 * and each PAGE must read the store through the top-bar helpers. A `type="hidden"` input that only CARRIES a store is allowed (it is not a selector).
 *
 * Red today: the files below that still render a store select (RangeForm, the three report filter components, expense-items, dual-run, pos-data,
 * pos-reconciliation, sales-rollup, sales-days, fixed-assets, documents, payroll/statutory-payments, channel-settlements/review, statutory-discounts);
 * already green: journal-lines and sales-days/receipts (they only carry a hidden store). Sales-days, fixed-assets, documents, statutory-payments,
 * statutory-discounts and the review page also read the store from `?store=` alone.
 * Excluded on purpose: reports/store-comparison (its `name="stores"` picker chooses which stores to COMPARE, several at once - not a "which store am I in" filter),
 * DayDetail's paying-store field (a second store, answer b) and the create forms (S4).
 * Spec names RangeForm under components/reports; it is components/dashboard/RangeForm.tsx on disk.
 */
const SRC = join(__dirname, '../../src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

const COMPONENTS = [
  'components/dashboard/RangeForm.tsx',
  'components/reports/ReportFilters.tsx',
  'components/reports/BalanceSheetFilters.tsx',
  'components/reports/AgingFilters.tsx',
];
const PAGES = [
  'app/reports/expense-items/page.tsx',
  'app/reports/dual-run/page.tsx',
  'app/reports/pos-data/page.tsx',
  'app/reports/pos-reconciliation/page.tsx',
  'app/reports/sales-rollup/page.tsx',
  'app/reports/journal-lines/page.tsx',
  'app/sales-days/page.tsx',
  'app/sales-days/receipts/page.tsx',
  'app/fixed-assets/page.tsx',
  'app/documents/page.tsx',
  'app/payroll/statutory-payments/page.tsx',
  'app/channel-settlements/review/page.tsx',
  'app/statutory-discounts/page.tsx',
];

/** Every JSX opening tag that names a store field `store` / `storeId` and is not a hidden carrier; plus any StorePicker. */
function storeChoosers(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/<\s*StorePicker\b/g)) found.push(`StorePicker@${m.index}`);
  for (const m of text.matchAll(/<(\w+)\b([^>]*?)\bname=(?:"|\{?['"])(store|storeId)(?:"|['"]\}?)/g)) {
    const tail = text.slice(m.index!, m.index! + m[0].length + 160).split('/>')[0]!;
    if (/type=["']hidden["']/.test(m[0]) || /type=["']hidden["']/.test(tail)) continue;
    found.push(`<${m[1]} name="${m[3]}">`);
  }
  return found;
}
const TOP_BAR = /storeListScope|storePageScope|followTopBar|viewingStoreFor|viewingStoreId/;

describe('T-771 S3: no in-page store selector on the report/list filters', () => {
  for (const f of [...COMPONENTS, ...PAGES]) {
    it(`${f} renders no store chooser`, () => {
      expect(storeChoosers(read(f))).toEqual([]);
    });
  }
  for (const f of PAGES) {
    it(`${f} reads the store from the top bar`, () => {
      const dir = f.replace(/\/page\.tsx$/, '');
      let sibling = '';
      try {
        sibling = read(`${dir}/lib.ts`);
      } catch {
        /* no sibling lib */
      }
      expect(TOP_BAR.test(read(f)) || TOP_BAR.test(sibling), 'storeListScope / reportScope({ followTopBar: true }) / viewingStoreFor').toBe(true);
    });
  }
});

describe('T-771 S3: reports/store-comparison is left alone (picks which stores to COMPARE)', () => {
  it('still has its multi-store picker', () => {
    expect(read('app/reports/store-comparison/page.tsx')).toContain('name="stores"');
  });
});

describe('T-771 S3 audit leftovers read the top bar', () => {
  it('menu/page.tsx has no stores[0] fallback', () => {
    expect(read('app/menu/page.tsx')).not.toMatch(/\?\?\s*stores\[0\]/);
  });
  it('opening-balances/stock-count/sheet/page.tsx has no stores[0] fallback', () => {
    expect(read('app/opening-balances/stock-count/sheet/page.tsx')).not.toMatch(/\?\?\s*stores\[0\]/);
  });
  it('reports/lib.ts followTopBar has no stores[0] fallback for a store-limited viewer', () => {
    expect(read('app/reports/lib.ts')).not.toMatch(/stores\[0\]\?\.id/);
  });
});
