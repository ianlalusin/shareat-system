/**
 * Ian 16 Dec — "always use the shared component" for the page title row.
 *
 * `PageHeader` (via `<Page title=... crumb=... description=... actions=...>`) is the ONE title row: on a phone the
 * title and description take the full width and the buttons wrap in their own row under them. A page that
 * hand-writes its own `<h1>` re-creates the squeezed-text-column bug (the /expenses/recurring phone screenshot).
 *
 * This is a ratchet, not a ban: HAND_ROLLED lists every .tsx file under app/ (pages AND their client components) that still writes its own `<h1>` today (the POS
 * is a kiosk with its own shell and is out of scope). A file NOT on the list may not hand-write an `<h1>`; a file
 * ON the list that no longer does must be deleted from it. The list only ever shrinks.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');

const HAND_ROLLED: readonly string[] = [
  'admin/access-defaults/page.tsx',
  'admin/stores/[id]/page.tsx',
  'admin/stores/[id]/pos-preflight/page.tsx',
  'admin/users/[personId]/page.tsx',
  'ap/invoices/[id]/page.tsx',
  'ap/suppliers/[id]/page.tsx',
  'ap/vat/page.tsx',
  'attendance/[dayId]/page.tsx',
  'attendance/lane/page.tsx',
  'attendance/page.tsx',
  'attendance/terminals/page.tsx',
  'budgets/page.tsx',
  'cash-requests/[id]/page.tsx',
  'channel-settlements/page.tsx',
  'clock/page.tsx',
  'commissary/catalogue/page.tsx',
  'commissary/discrepancies/page.tsx',
  'commissary/orders/[id]/page.tsx',
  'commissary/orders/page.tsx',
  'customers/[customerId]/page.tsx',
  'customers/page.tsx',
  'customers/price-lists/[id]/page.tsx',
  'customers/price-lists/page.tsx',
  'documents/[id]/page.tsx',
  'documents/new/page.tsx',
  'documents/page.tsx',
  'error.tsx',
  'expenses/[id]/page.tsx',
  'expenses/new/page.tsx',
  'findings/scorecard/page.tsx',
  'fixed-assets/[id]/page.tsx',
  'fixed-assets/new/page.tsx',
  'franchise/access-log/page.tsx',
  'franchise/sales/page.tsx',
  'franchise/stock/page.tsx',
  'global-error.tsx',
  'inventory/counts/[id]/page.tsx',
  'inventory/counts/page.tsx',
  'inventory/deliveries/[id]/page.tsx',
  'inventory/deliveries/inbound/[shipmentId]/page.tsx',
  'inventory/deliveries/page.tsx',
  'inventory/locations/page.tsx',
  'inventory/low-stock/page.tsx',
  'inventory/page.tsx',
  'inventory/production/page.tsx',
  'inventory/returns/page.tsx',
  'inventory/transfers/page.tsx',
  'inventory/usage/[id]/page.tsx',
  'inventory/usage/page.tsx',
  'items/[id]/page.tsx',
  'items/import/page.tsx',
  'liabilities/[id]/page.tsx',
  'licensees/page.tsx',
  'licensees/sales/page.tsx',
  'loans/[id]/page.tsx',
  'menu/arrange/page.tsx',
  'menu/refill-rules/page.tsx',
  'money-accounts/page.tsx',
  'money-transfers/page.tsx',
  'not-found.tsx',
  'opening-balances/balance-sheet/page.tsx',
  'opening-balances/page.tsx',
  'opening-balances/stock-count/page.tsx',
  'opening-balances/stock-count/sheet/page.tsx',
  'owners/[id]/page.tsx',
  'page.tsx',
  'partners/setup/page.tsx',
  'payroll/page.tsx',
  'payroll/rates/page.tsx',
  'payroll/separations/page.tsx',
  'payroll/statutory-payments/[id]/page.tsx',
  'payroll/statutory-payments/month/page.tsx',
  'payroll/statutory-payments/new/page.tsx',
  'payroll/statutory-payments/page.tsx',
  'payroll/thirteenth-month/page.tsx',
  'pos-reservations/page.tsx',
  'prepaid/[id]/page.tsx',
  'remittance/page.tsx',
  'replay/page.tsx',
  'reports/ap-aging/page.tsx',
  'reports/ar-aging/page.tsx',
  'reports/cash-flow/page.tsx',
  'reports/dual-run/[store]/[week]/page.tsx',
  'reports/dual-run/pack/page.tsx',
  'reports/dual-run/page.tsx',
  'reports/expense-items/page.tsx',
  'reports/journal-lines/page.tsx',
  'reports/pos-data/page.tsx',
  'reports/pos-reconciliation/page.tsx',
  'reports/sales-rollup/page.tsx',
  'reports/store-comparison/page.tsx',
  'salary-advances/mine/page.tsx',
  'salary-advances/page.tsx',
  'sales-days/[id]/edit/page.tsx',
  'sales-days/[id]/page.tsx',
  'sales-days/new/page.tsx',
  'service-charge/page.tsx',
  'setup/page.tsx',
  'sign-in/page.tsx',
  'staff/[employmentId]/credentials/page.tsx',
  'staff/[employmentId]/page.tsx',
  'staff/hire/page.tsx',
  'staff/page.tsx',
  'till/page.tsx',
  'trade/orders/[id]/page.tsx',
  'trade/orders/[id]/print/page.tsx',
  'trade/orders/page.tsx',
  'trade/returns/page.tsx',
  'vouchers/[batchId]/page.tsx',
  'vouchers/page.tsx',
  'wastage/[id]/page.tsx',
  'wastage/page.tsx',
];

function filesWithOwnH1(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (path === join(appRoot, 'pos')) continue; // the kiosk has its own shell
      filesWithOwnH1(path, out);
    } else if (e.name.endsWith('.tsx') && readFileSync(path, 'utf8').includes('<h1')) {
      out.push(relative(appRoot, path).replaceAll('\\', '/'));
    }
  }
  return out.sort();
}

describe('the shared page header (ratchet)', () => {
  it('hard ceiling: the list only shrinks (lower this number as batches land)', () => {
    expect(HAND_ROLLED.length).toBeLessThanOrEqual(112);
  });
  it('no page outside the list hand-writes an <h1>, and none on the list has stopped without being removed', () => {
    expect(filesWithOwnH1(appRoot)).toEqual([...HAND_ROLLED].sort());
  });
});
