import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  activeStoreCookie,
  ALL_STORES_ROUTES,
  allStoresRouteFor,
  isAllStoresValue,
  offersAllStores,
  rememberedStoreChoice,
  storeChoice,
} from '../src/lib/active-store';

/**
 * T-764 slice 1 - "All stores" in the top-bar store picker. Pure rules: the cookie parser, the cookie writer, the route list, and the census that keeps
 * a new page from being unclassified (all-capable or one-store) and the cookie owned by ONE file.
 */
const stores = [{ id: '11111111-1111-4111-8111-111111111111' }, { id: '22222222-2222-4222-8222-222222222222' }];
const [A, B] = [stores[0]!.id, stores[1]!.id];
const FOREIGN = '99999999-9999-4999-8999-999999999999';

describe('storeChoice - the one parser of the remembered choice', () => {
  it('a store id the viewer holds is a single store', () => expect(storeChoice(B, stores)).toEqual({ all: false, storeId: B }));
  it('all:<id> is "All stores" with the last single store behind it', () => expect(storeChoice(`all:${B}`, stores)).toEqual({ all: true, storeId: B }));
  it('all: with an id no longer in the list keeps "all" and drops the store (a stale or foreign id is never handed back)', () => {
    expect(storeChoice(`all:${FOREIGN}`, stores)).toEqual({ all: true, storeId: undefined });
    expect(storeChoice(`all:${A}`, [{ id: B }])).toEqual({ all: true, storeId: undefined });
  });
  it('all: with nothing after the colon, and a bare "all"', () => {
    expect(storeChoice('all:', stores)).toEqual({ all: true, storeId: undefined });
    expect(storeChoice('all', stores)).toEqual({ all: true, storeId: undefined });
  });
  it('a single id outside the list, rubbish, empty and absent are no choice at all', () => {
    expect(storeChoice(FOREIGN, stores)).toEqual({ all: false, storeId: undefined });
    expect(storeChoice('all:all:' + A, stores)).toEqual({ all: true, storeId: undefined });
    expect(storeChoice('<script>', stores)).toEqual({ all: false, storeId: undefined });
    expect(storeChoice('', stores)).toEqual({ all: false, storeId: undefined });
    expect(storeChoice(undefined, stores)).toEqual({ all: false, storeId: undefined });
    expect(storeChoice(null, stores)).toEqual({ all: false, storeId: undefined });
  });
  it('isAllStoresValue: all and all:... only', () => {
    for (const v of ['all', 'all:', `all:${A}`]) expect(isAllStoresValue(v)).toBe(true);
    for (const v of [A, 'ALL', 'allx', '', undefined, null]) expect(isAllStoresValue(v)).toBe(false);
  });
  it('rememberedStoreChoice reads the jar through the same parser', () => {
    expect(rememberedStoreChoice({ get: () => ({ value: `all:${A}` }) }, stores)).toEqual({ all: true, storeId: A });
    expect(rememberedStoreChoice({ get: () => undefined }, stores)).toEqual({ all: false, storeId: undefined });
  });
});

describe('activeStoreCookie - the one writer', () => {
  it('a single store writes its id; All stores writes all:<last single store>', () => {
    expect(activeStoreCookie({ all: false, storeId: A })).toBe(`shareat_store=${A}; path=/; max-age=31536000; samesite=lax`);
    expect(activeStoreCookie({ all: true, storeId: B })).toBe(`shareat_store=all:${B}; path=/; max-age=31536000; samesite=lax`);
    expect(activeStoreCookie({ all: true, storeId: undefined })).toMatch(/^shareat_store=all:; /);
  });
  it('what it writes, the parser reads back', () => {
    const value = (c: string) => c.split(';')[0]!.split('=').slice(1).join('=');
    expect(storeChoice(value(activeStoreCookie({ all: true, storeId: B })), stores)).toEqual({ all: true, storeId: B });
    expect(storeChoice(value(activeStoreCookie({ all: false, storeId: A })), stores)).toEqual({ all: false, storeId: A });
  });
});

describe('ALL_STORES_ROUTES - where the option shows', () => {
  it('the eleven list screens, the dashboard and the reports', () => {
    for (const p of ['/expenses', '/findings', '/findings/scorecard', '/daily-review', '/liabilities', '/loans', '/owners', '/prepaid', '/money-accounts', '/money-transfers', '/settings/customer-app/feedback', '/', '/reports', '/reports/trial-balance', '/reports/dual-run/x/y']) {
      expect(allStoresRouteFor(p), p).toBeDefined();
    }
  });
  it('a one-store screen is not on the list (and "/" does not make every path match)', () => {
    for (const p of ['/till', '/inventory', '/expenses/new', '/expenses/recurring', '/liabilities/abc', '/menu', '/reportsx', '/settings/customer-app', '/pos']) expect(allStoresRouteFor(p), p).toBeUndefined();
  });
  it('the dashboard and the reports are org-wide only; the eleven are not', () => {
    expect(ALL_STORES_ROUTES.filter((r) => r.orgWideOnly).map((r) => r.path).sort()).toEqual(['/', '/reports']);
  });
  it('offersAllStores: two stores or more, and an org-wide viewer on an org-wide route', () => {
    expect(offersAllStores('/expenses', false, 2)).toBe(true);
    expect(offersAllStores('/expenses', false, 1)).toBe(false);
    expect(offersAllStores('/till', true, 5)).toBe(false);
    expect(offersAllStores('/', false, 3)).toBe(false);
    expect(offersAllStores('/', true, 3)).toBe(true);
    expect(offersAllStores('/reports/income-statement', false, 3)).toBe(false);
    expect(offersAllStores('/reports/income-statement', true, 3)).toBe(true);
  });
});

/** Ruling 7: every page.tsx / lib.ts under src/app that imports store-scope, viewing-store or active-store is in exactly one array. */
const ALL_CAPABLE = [
  'app/channel-settlements/review/page.tsx',
  'app/daily-review/lib.ts',
  'app/daily-review/page.tsx',
  'app/documents/page.tsx',
  'app/expenses/page.tsx',
  'app/findings/page.tsx',
  'app/findings/scorecard/page.tsx',
  'app/fixed-assets/page.tsx',
  'app/liabilities/page.tsx',
  'app/loans/page.tsx',
  'app/money-accounts/page.tsx',
  'app/money-transfers/page.tsx',
  'app/owners/page.tsx',
  'app/payroll/statutory-payments/page.tsx',
  'app/prepaid/page.tsx',
  'app/reports/lib.ts',
  'app/sales-days/page.tsx',
  'app/sales-days/receipts/page.tsx',
  'app/settings/ai-hub/page.tsx',
  'app/settings/customer-app/feedback/page.tsx',
  'app/settings/face-clock/page.tsx',
  'app/settings/pos-link/page.tsx',
  'app/settings/social/page.tsx',
  'app/settings/tablets/page.tsx',
  'app/statutory-discounts/page.tsx',
];
const ONE_STORE = [
  'app/checklists/page.tsx',
  'app/checklists/[templateId]/page.tsx',
  'app/settings/checklists/page.tsx',
  // T-771 S5: the pill choosers and the commissary catalogue follow the top bar.
  'app/admin/users/[personId]/page.tsx',
  'app/ap/suppliers/[id]/page.tsx',
  'app/commissary/catalogue/page.tsx',
  // T-771 S4: the create forms that now take the top-bar store (no store select in the form).
  'app/ap/page.tsx',
  'app/cash-requests/page.tsx',
  'app/documents/new/page.tsx',
  'app/fixed-assets/new/page.tsx',
  'app/inventory/deliveries/inbound/[shipmentId]/page.tsx',
  'app/menu/requests/page.tsx',
  'app/opening-balances/balance-sheet/page.tsx',
  'app/payroll/rates/page.tsx',
  'app/staff/hire/page.tsx',
  'app/admin/access-defaults/page.tsx',
  'app/ap/vat/page.tsx',
  'app/attendance/lane/page.tsx',
  'app/attendance/leave/page.tsx',
  'app/attendance/page.tsx',
  'app/attendance/terminals/page.tsx',
  'app/budgets/page.tsx',
  'app/commissary/discrepancies/page.tsx',
  'app/commissary/orders/[id]/page.tsx',
  'app/commissary/orders/page.tsx',
  'app/customers/[customerId]/page.tsx',
  'app/expenses/new/page.tsx',
  'app/expenses/recurring/page.tsx',
  'app/expenses/reimbursements/page.tsx',
  'app/inventory/counts/[id]/page.tsx',
  'app/inventory/counts/[id]/sheet/page.tsx',
  'app/inventory/counts/page.tsx',
  'app/inventory/deliveries/[id]/page.tsx',
  'app/inventory/deliveries/page.tsx',
  'app/inventory/locations/page.tsx',
  'app/inventory/low-stock/page.tsx',
  'app/inventory/page.tsx',
  'app/inventory/production/[id]/page.tsx',
  'app/inventory/production/page.tsx',
  'app/inventory/production/slicer-pay/page.tsx',
  'app/inventory/returns/page.tsx',
  'app/inventory/transfers/page.tsx',
  'app/inventory/usage/[id]/page.tsx',
  'app/inventory/usage/page.tsx',
  'app/items/at-store/page.tsx',
  'app/liabilities/[id]/page.tsx',
  'app/loans/[id]/page.tsx',
  'app/menu/page.tsx',
  'app/menu/refill-rules/page.tsx',
  'app/opening-balances/stock-count/page.tsx',
  'app/opening-balances/stock-count/sheet/page.tsx',
  'app/owners/[id]/page.tsx',
  'app/payroll/page.tsx',
  'app/payroll/separations/page.tsx',
  'app/payroll/thirteenth-month/page.tsx',
  'app/pos-fixes/page.tsx',
  'app/pos-reservations/page.tsx',
  'app/prepaid/[id]/page.tsx',
  'app/prices/page.tsx',
  'app/remittance/page.tsx',
  'app/salary-advances/page.tsx',
  'app/sales-days/new/page.tsx',
  'app/service-charge/page.tsx',
  'app/settings/attendance/page.tsx',
  'app/settings/customer-app/page.tsx',
  'app/settings/online-ordering/page.tsx',
  'app/settings/sales-channels/page.tsx',
  'app/settings/waiting-goods/page.tsx',
  'app/settings/wastage-monitor/page.tsx',
  'app/staff/page.tsx',
  'app/till/page.tsx',
  'app/trade/orders/page.tsx',
  'app/trade/returns/page.tsx',
  'app/wastage/page.tsx',
];

const SRC = join(__dirname, '..', 'src');
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const rel = (p: string): string => relative(SRC, p).split(sep).join('/');
const ALL_FILES = walk(SRC).map((p) => ({ file: rel(p), src: readFileSync(p, 'utf8') }));
const IMPORTS = /(?:from|import)\s+'[^']*(?:store-scope|viewing-store(?:-page)?|active-store)'/;
const TOUCHING = ALL_FILES.filter((f) => /^app\/.*(?:\/page\.tsx|\/lib\.ts)$/.test(f.file) && IMPORTS.test(f.src)).map((f) => f.file);

describe('census - every page that follows the top-bar store is classified', () => {
  it('no file is in both arrays', () => expect(ALL_CAPABLE.filter((f) => ONE_STORE.includes(f))).toEqual([]));
  it('a page or lib that imports store-scope / viewing-store / active-store but is in neither array fails (classify it)', () => {
    expect(TOUCHING.filter((f) => !ALL_CAPABLE.includes(f) && !ONE_STORE.includes(f))).toEqual([]);
  });
  it('no stale entry: every listed file still exists and still imports one of the three', () => {
    expect([...ALL_CAPABLE, ...ONE_STORE].filter((f) => !TOUCHING.includes(f))).toEqual([]);
  });
  it('an all-capable screen reads the choice through storeListScope; a one-store screen never does', () => {
    const src = (f: string) => ALL_FILES.find((x) => x.file === f)!.src;
    for (const f of ALL_CAPABLE.filter((x) => x.endsWith('page.tsx'))) expect(src(f), f).toContain('storeListScope(');
    for (const f of ONE_STORE) expect(src(f), f).not.toContain('storeListScope(');
  });
  it('the eleven all-capable pages are exactly the opted-in routes (minus the dashboard and reports, which go through reportScope)', () => {
    const pages = ALL_CAPABLE.filter((f) => f.endsWith('page.tsx')).map((f) => '/' + f.replace(/^app\//, '').replace(/\/page\.tsx$/, ''));
    const routes = ALL_STORES_ROUTES.filter((r) => r.path !== '/' && r.path !== '/reports').map((r) => r.path);
    expect(pages.sort()).toEqual(routes.sort());
  });
});

describe('one file owns the cookie, for reads and writes', () => {
  it('no file other than lib/active-store.ts names ACTIVE_STORE_COOKIE or the literal cookie name', () => {
    const offenders = ALL_FILES.filter((f) => f.file !== 'lib/active-store.ts' && /ACTIVE_STORE_COOKIE|shareat_store/.test(f.src)).map((f) => f.file);
    expect(offenders).toEqual([]);
  });
  it('the picker builds its cookie with activeStoreCookie and does not write document.cookie by hand', () => {
    const picker = ALL_FILES.find((f) => f.file === 'components/shell/HeaderStorePicker.tsx')!.src;
    expect(picker).toContain('activeStoreCookie(');
    expect(picker).not.toMatch(/document\.cookie\s*=\s*`/);
  });
});
