import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-711 (Ian, 2026-12-13: "since we have store switcher at the nav bar delete the on page store switchers so they wont conflict").
 *
 * The top bar (HeaderStorePicker) is the ONLY control that chooses the store a screen is viewing. It sends `?store=<id>` and remembers the
 * choice in a cookie that `storePageScope` / `viewingStoreId` read. A page that draws its own tabs, chips or select for the same job
 * can disagree with it.
 *
 * Source scan, no render. It fails when a page under src/app (or the shared filter forms) draws:
 *   1. a kit `<StorePicker` or an old `<StoreBar`;
 *   2. a `<nav aria-label="Store">` of store tabs;
 *   3. a visible store select/picker named `store` (a GET form field);
 *   4. a link built from a store list: `?store=${s.id}` or `?store=${s.storeId}` inside a map.
 * Controls that choose a DIFFERENT store (the one a copy reads from, a transfer's other end, a hire's store, a filter whose first
 * choice is "All stores") are allowed, one line each below. A hidden `name="store"` input is always allowed: it only carries the page's store.
 */
const ROOT = join(__dirname, '..', 'src');

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string): string => relative(ROOT, p).split(sep).join('/');
const SOURCES = [...files(join(ROOT, 'app')), ...files(join(ROOT, 'components', 'reports')), ...files(join(ROOT, 'components', 'dashboard'))].map((p) => ({ file: rel(p), src: readFileSync(p, 'utf8') }));

const PICKER = /<(?:StorePicker|StoreBar)\b/;
const STORE_NAV = /<nav\b[^>]*aria-label="Store"/;
const STORE_SELECT = /<(?:Select|select|Picker)\b(?:(?!\n\s*\/?>)[^>])*?\bname="store"/;
const STORE_LINK_IN_LIST = /\?store=\$\{(?:s|st)\.(?:id|storeId)\}/;

/** file -> why it may keep the control. */
const ALLOW_PICKER: Record<string, string> = {
  'app/admin/users/[personId]/permissions.tsx': 'the store a person\'s store-scoped capability grants are judged at, not the screen\'s viewing store',
  'app/dev/kit/KitDemo.tsx': 'the dev kit demo of the component itself',
};
const ALLOW_NAV: Record<string, string> = {
  'app/liabilities/unpaid/page.tsx': 'report chips whose first choice is All stores; the top bar cannot say "all"',
};
const ALLOW_SELECT: Record<string, string> = {
  'app/channel-settlements/review/page.tsx': 'filter with an All stores choice',
  'app/dev/form-grid/page.tsx': 'the dev form-grid demo, not a product screen',
  'app/documents/new/page.tsx': 'the store a new document is filed under',
  'app/documents/page.tsx': 'filter with an All stores choice',
  'app/expenses/page.tsx': 'filter with an All stores choice',
  'app/fixed-assets/page.tsx': 'filter with an All stores choice',
  'app/inventory/deliveries/inbound/[shipmentId]/page.tsx': 'the store that receives this shipment',
  'app/money-accounts/page.tsx': 'filter with an All stores choice',
  'app/payroll/statutory-payments/page.tsx': 'filter with an All stores choice',
  'app/reports/dual-run/page.tsx': 'report filter with an All stores choice',
  'app/reports/expense-items/page.tsx': 'report filter with an All stores choice',
  'app/reports/pos-data/page.tsx': 'report filter with an All stores choice',
  'app/reports/pos-reconciliation/page.tsx': 'report filter with an All stores choice',
  'app/reports/sales-rollup/page.tsx': 'report filter with an All stores choice',
  'app/sales-days/page.tsx': 'filter with an All stores choice',
  'app/settings/customer-app/feedback/page.tsx': 'report filter with an All my stores choice (T-731)',
  'app/staff/hire/page.tsx': 'the store a new hire is employed at',
  'app/statutory-discounts/page.tsx': 'filter with an All stores choice',
  'components/dashboard/RangeForm.tsx': 'dashboard range with an All stores choice',
  'components/reports/AgingFilters.tsx': 'report filter with an All stores choice',
  'components/reports/BalanceSheetFilters.tsx': 'report filter with an All stores choice',
  'components/reports/ReportFilters.tsx': 'report filter with an All stores choice',
};
const ALLOW_LINK: Record<string, string> = {
  'app/ap/suppliers/[id]/page.tsx': 'chooses WHICH store\'s open bills to pay, each chip shows what that store owes',
  'app/customers/[customerId]/page.tsx': 'chooses WHICH store\'s receivables to collect, each chip shows what that store is owed',
  'app/liabilities/unpaid/page.tsx': 'report chips whose first choice is All stores',
  'app/opening-balances/page.tsx': 'the progress list of ALL stores, one row per store, each linking to that store\'s count',
};

function offenders(pattern: RegExp, allow: Record<string, string>): string[] {
  return SOURCES.filter((s) => pattern.test(s.src) && !(s.file in allow)).map((s) => s.file);
}

describe('T-711 - the top bar is the only viewing-store switcher', () => {
  it('no page draws a StorePicker or StoreBar of its own', () => expect(offenders(PICKER, ALLOW_PICKER)).toEqual([]));
  it('no page draws a <nav aria-label="Store"> of store tabs', () => expect(offenders(STORE_NAV, ALLOW_NAV)).toEqual([]));
  it('no page draws a visible store select/picker named "store"', () => expect(offenders(STORE_SELECT, ALLOW_SELECT)).toEqual([]));
  it('no page builds ?store= links from a store list', () => expect(offenders(STORE_LINK_IN_LIST, ALLOW_LINK)).toEqual([]));

  it('every allowlist entry is still real, so a stale line cannot hide a new offender', () => {
    const all: [RegExp, Record<string, string>][] = [[PICKER, ALLOW_PICKER], [STORE_NAV, ALLOW_NAV], [STORE_SELECT, ALLOW_SELECT], [STORE_LINK_IN_LIST, ALLOW_LINK]];
    const stale = all.flatMap(([re, allow]) => Object.keys(allow).filter((f) => !SOURCES.some((s) => s.file === f && re.test(s.src))));
    expect(stale).toEqual([]);
  });

  it('the top bar still draws the one switcher, and the helpers pages read it through exist', () => {
    const shell = readFileSync(join(ROOT, 'components', 'shell', 'TopBar.tsx'), 'utf8');
    expect(shell).toContain('<HeaderStorePicker');
    expect(readFileSync(join(ROOT, 'lib', 'viewing-store.ts'), 'utf8')).toContain('ACTIVE_STORE_COOKIE');
  });
});
