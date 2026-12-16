/**
 * Ian 16 Dec: "every button is one or two words; a longer name goes on hover."
 *
 * A button whose words are long wraps in a narrow cell (the giant "Void settlement" circle). The rule: a button's visible
 * words are 1-2 words. The full name belongs in the hover title / accessible name (`ConfirmDestructive shortLabel`, or
 * `title` + `aria-label` on a Button), never in the button face.
 *
 * Ratchet, not a ban: LONG lists each file's CURRENT count of buttons with 3+ words (the pages still to be reworded).
 * A file may never gain one, a count that drops must be lowered, a file at 0 must be removed. The list only shrinks.
 * Scanned: <Button>/<SubmitButton> children text, label="..." on <ConfirmDestructive>/<SubmitButton>, trigger="..." (FormModal);
 * the POS and staff app are separate surfaces and are skipped.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');

const LONG: Readonly<Record<string, number>> = {
  'admin/access-defaults/page.tsx': 1,
  'admin/permissions/PersonTable.tsx': 1,
  'admin/pos-tablets/TablesSection.tsx': 1,
  'admin/pos-tablets/TillsSection.tsx': 2,
  'admin/stores/[id]/page.tsx': 2,
  'admin/users/[personId]/page.tsx': 1,
  'ap/invoices/[id]/page.tsx': 1,
  'attendance/[dayId]/page.tsx': 1,
  'cash-requests/[id]/page.tsx': 2,
  'cash-requests/page.tsx': 1,
  'channel-settlements/review/DayDetail.tsx': 5,
  'channel-settlements/upload/UploadForm.tsx': 1,
  'clock/FaceEnrol.tsx': 1,
  'copy-from-store/CopyFromStoreDialog.tsx': 2,
  'customers/[customerId]/page.tsx': 1,
  'customers/price-lists/page.tsx': 2,
  'dev/form-grid/page.tsx': 1,
  'expenses/recurring/page.tsx': 1,
  'findings/page.tsx': 2,
  'fixed-assets/[id]/page.tsx': 1,
  'franchise/LookForms.tsx': 2,
  'inbox/[id]/page.tsx': 2,
  'inventory/counts/[id]/page.tsx': 2,
  'inventory/locations/page.tsx': 1,
  'inventory/production/[id]/page.tsx': 2,
  'inventory/production/page.tsx': 1,
  'inventory/production/slicer-pay/page.tsx': 1,
  'inventory/returns/page.tsx': 1,
  'inventory/usage/[id]/page.tsx': 1,
  'items/import/ImportFlow.tsx': 1,
  'items/import/page.tsx': 1,
  'items/page.tsx': 3,
  'liabilities/[id]/page.tsx': 1,
  'licensees/page.tsx': 2,
  'licensees/sales/SalesLookForm.tsx': 1,
  'loans/[id]/page.tsx': 4,
  'menu/ItemControls.tsx': 1,
  'menu/flavours/page.tsx': 1,
  'menu/items/[id]/page.tsx': 3,
  'menu/page.tsx': 1,
  'menu/prices/page.tsx': 3,
  'money-accounts/page.tsx': 2,
  'money-transfers/page.tsx': 2,
  'opening-balances/balance-sheet/page.tsx': 5,
  'opening-balances/page.tsx': 2,
  'partners/setup/SetupForm.tsx': 2,
  'payroll/page.tsx': 1,
  'payroll/thirteenth-month/page.tsx': 1,
  'prepaid/[id]/page.tsx': 1,
  'prepaid/page.tsx': 2,
  'remittance/page.tsx': 1,
  'replay/page.tsx': 2,
  'reports/pos-reconciliation/page.tsx': 1,
  'sales-days/[id]/page.tsx': 3,
  'sales-days/new/page.tsx': 1,
  'settings/attendance/page.tsx': 3,
  'settings/face-clock/page.tsx': 2,
  'settings/pos-link/page.tsx': 5,
  'settings/sales-channels/page.tsx': 2,
  'settings/social/page.tsx': 1,
  'settings/tablets/StaffList.tsx': 1,
  'settings/usage-tolerance/page.tsx': 1,
  'setup/page.tsx': 1,
  'statutory-discounts/page.tsx': 1,
  'till/page.tsx': 1,
  'trade/orders/[id]/page.tsx': 2,
  'trade/orders/page.tsx': 1,
  'trade/returns/page.tsx': 1,
  'vouchers/[batchId]/page.tsx': 1,
  'wastage/[id]/page.tsx': 2,
};

const CHILDREN = /<(Button|SubmitButton)\b[^>]*>\s*([^<{}\n][^<{}]*?)\s*<\/\1>/gs;
const LABEL = /<(ConfirmDestructive|SubmitButton)\b[^>]*?\blabel="([^"]+)"/gs;
const TRIGGER = /\btrigger="([^"]+)"/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (p === join(appRoot, 'pos') || p === join(appRoot, 'staff')) continue;
      walk(p, out);
    } else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

function countLong(src: string): number {
  let n = 0;
  for (const [rx, g] of [[CHILDREN, 2], [LABEL, 2], [TRIGGER, 1]] as const) {
    for (const m of src.matchAll(rx)) {
      const words = m[g]!.replace(/&\w+;/g, ' ').trim().replace(/^\+/, '').trim().split(/\s+/);
      if (words.length > 2) n += 1;
    }
  }
  return n;
}

describe('buttons are one or two words (ratchet)', () => {
  const files = walk(appRoot);
  const found: Record<string, number> = {};
  for (const f of files) {
    const n = countLong(readFileSync(f, 'utf8'));
    if (n > 0) found[relative(appRoot, f).replaceAll('\\', '/')] = n;
  }
  it('scans a real population', () => {
    expect(files.length).toBeGreaterThan(100);
  });
  it('no file gains a long button label, and every listed count is exact', () => {
    expect(found).toEqual(LONG);
  });
  it('hard ceiling (lower it as pages are reworded)', () => {
    expect(Object.values(LONG).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(116);
  });
});
