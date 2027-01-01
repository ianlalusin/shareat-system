/**
 * T-767 S4 (Ian, 20 Dec): "make every page neat by hiding long explanations ... in these icons." A long muted paragraph under a
 * title belongs inside a SignalTip, not on the page.
 *
 * Ratchet, not a ban (same shape as button-labels-short.test.ts): LONG lists each file's CURRENT count of `<p>` elements whose
 * className holds `text-muted` and whose literal text is longer than 80 characters. A file may never gain one, a count that
 * drops must be lowered, a file at 0 must be removed. The list only shrinks.
 *
 * Limits of the scan (static, regex-free of a real parser):
 *   - Only literal JSX text counts. `{expression}` children are dropped, so a paragraph built from a variable or a template
 *     literal is not seen; the text of nested tags (<b>, <Link>) is kept.
 *   - The class must be written on the <p> itself and contain `text-muted` (also `text-muted-foreground`) or `text-neutral-300..600` (WO-36). A class
 *     held in a const, or a muted colour on a wrapping <div>, is not seen.
 *   - `<span>` / `<div>` / `<li>` / `<td>` explanations are not scanned, only `<p>`.
 *   - A paragraph the rules say never hides (a step the person must take, a blocking mismatch, legal or receipt text, a record's
 *     own notes) stays on the page and is listed below with the reason.
 * Skipped surfaces: pos, staff, clock, tablet-setup, sign-in, settings/tablets, dev.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const SKIP = ['pos', 'clock', 'tablet-setup', 'sign-in', 'settings/tablets', 'dev'].map((d) => join(appRoot, ...d.split('/')));

// Swept: every page (S4 batches 1 and 2). What is left is kept on purpose, each with its reason (NEVER HIDES, board 4).
const LONG: Readonly<Record<string, number>> = {
  // Kept (never hides): privacy notice - the person must see their look is logged.
  'franchise/LookForms.tsx': 1,
  // Kept (never hides): must-do step before Send.
  'inbox/[id]/page.tsx': 1,
  // Kept (never hides): privacy notice - the person must see their look is logged.
  'licensees/sales/SalesLookForm.tsx': 1,
  // Kept (never hides): the bundle price needs a price, guests covered and an extra-guest price before Save works - a step the person must take.
  'menu/EditPackageWindow.tsx': 1,
  // Kept (never hides): no kitchen station yet - the person must add one on the Kitchen tab before Add to the menu can work.
  'menu/ItemControls.tsx': 1,
  // Kept (never hides): "Next: load the master data, register the clock terminal, then the point-of-sale link" - the steps the person must take after the company is created.
  'partners/setup/SetupForm.tsx': 1,
  // Kept (never hides): three empty-state lines - no price list for this person at all (183), no menu hours so no add-price form (819), every set of hours already priced (822). Without them the area is blank.
  'prices/page.tsx': 3,
  // Kept (never hides): the go-live pack is printed as a report (print text); a hidden tip would not print.
  'reports/dual-run/pack/page.tsx': 2,
  // WO-36 (31 Dec 2026): the greys the first scan missed (text-neutral-300..600). Today's count per file is the ceiling; each batch lowers it, none may rise.
  'admin/access-defaults/page.tsx': 3,
  'admin/pos-tablets/ChargeOptionsSection.tsx': 1,
  'admin/pos-tablets/ChargesSection.tsx': 1,
  'admin/pos-tablets/DiscountsSection.tsx': 1,
  'admin/pos-tablets/TablesSection.tsx': 1,
  'admin/pos-tablets/TillsSection.tsx': 1,
  'admin/stores/[id]/page.tsx': 1,
  'admin/users/page.tsx': 1,
  'admin/users/[personId]/page.tsx': 5,
  'ap/invoices/[id]/page.tsx': 4,
  'attendance/lane/page.tsx': 2,
  'attendance/leave/page.tsx': 1,
  'attendance/terminals/page.tsx': 2,
  'attendance/[dayId]/page.tsx': 3,
  'budgets/page.tsx': 1,
  'cash-requests/[id]/page.tsx': 5,
  'channel-settlements/page.tsx': 2,
  'channel-settlements/SettlementForm.tsx': 1,
  'commissary/catalogue/page.tsx': 4,
  'commissary/discrepancies/page.tsx': 1,
  'commissary/orders/page.tsx': 4,
  'commissary/orders/[id]/page.tsx': 4,
  'customers/page.tsx': 1,
  'customers/[customerId]/page.tsx': 2,
  'documents/[id]/print/page.tsx': 1,
  'error.tsx': 1,
  'expenses/recurring/page.tsx': 1,
  'expenses/[id]/page.tsx': 4,
  'findings/page.tsx': 2,
  'fixed-assets/[id]/page.tsx': 2,
  'inventory/counts/page.tsx': 1,
  'inventory/counts/[id]/page.tsx': 1,
  'inventory/deliveries/inbound/[shipmentId]/page.tsx': 2,
  'inventory/deliveries/NewDeliveryForm.tsx': 1,
  'inventory/deliveries/[id]/page.tsx': 1,
  'inventory/production/page.tsx': 1,
  'inventory/returns/page.tsx': 1,
  'inventory/usage/page.tsx': 1,
  'inventory/usage/[id]/page.tsx': 1,
  'items/page.tsx': 1,
  'items/[id]/page.tsx': 12,
  'liabilities/[id]/page.tsx': 3,
  'loans/[id]/page.tsx': 4,
  'money-transfers/page.tsx': 1,
  'money-transfers/RecordTransferForm.tsx': 1,
  'not-found.tsx': 1,
  'opening-balances/balance-sheet/page.tsx': 3,
  'owners/[id]/page.tsx': 3,
  'payroll/statutory-payments/new/page.tsx': 1,
  'payroll/statutory-payments/[id]/page.tsx': 1,
  'prepaid/[id]/page.tsx': 1,
  'remittance/page.tsx': 3,
  'reports/service-speed/page.tsx': 2,
  'sales-days/new/page.tsx': 1,
  'sales-days/[id]/page.tsx': 5,
  'settings/attendance/page.tsx': 1,
  'settings/organization/page.tsx': 1,
  'settings/pos-link/page.tsx': 4,
  'settings/sales-channels/page.tsx': 4,
  'settings/wastage-monitor/page.tsx': 1,
  'setup/page.tsx': 2,
  // WO-36 batch 2: `staff` removed from SKIP; remaining lines are consequences, statuses and prerequisites.
  'staff/[employmentId]/credentials/page.tsx': 1,
  'staff/[employmentId]/page.tsx': 3,
  'staff/hire/page.tsx': 2,
  'till/page.tsx': 2,
  'trade/orders/NewOrderForm.tsx': 1,
  'trade/orders/[id]/page.tsx': 1,
  'trade/returns/page.tsx': 1,
  'wastage/page.tsx': 1,
  'wastage/[id]/page.tsx': 2,
};


function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP.includes(p)) continue;
      walk(p, out);
    } else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** Index just past the `>` that closes the opening tag starting at `from`, skipping `{...}` and quoted attribute values. */
function tagEnd(src: string, from: number): number {
  let depth = 0;
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === quote && src[i - 1] !== '\\') quote = '';
    } else if (depth === 0 && (c === '"' || c === "'")) quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return i + 1;
  }
  return -1;
}

/** Remove balanced `{...}` JSX expressions. */
function dropExpressions(s: string): string {
  let out = '';
  let depth = 0;
  for (const c of s) {
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += c;
  }
  return out;
}

/** WO-36: a grey is `text-muted*` or a mid `text-neutral-300..600` (the greys that slipped past the first scan). */
const GREY = /text-(muted|neutral-[3-6]00)/;

export function countLongMuted(src: string): number {
  let n = 0;
  for (const m of src.matchAll(/<p(?=[\s>])/g)) {
    const end = tagEnd(src, m.index + 2);
    if (end < 0) continue;
    const open = src.slice(m.index, end);
    if (open.endsWith('/>') || !GREY.test(open)) continue;
    const close = src.indexOf('</p>', end);
    if (close < 0) continue;
    const text = dropExpressions(src.slice(end, close)).replace(/<[^>]*>/g, '').replace(/&\w+;/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length > 80) n += 1;
  }
  return n;
}

describe('no long muted paragraph on a page (ratchet)', () => {
  const files = walk(appRoot);
  const found: Record<string, number> = {};
  for (const f of files) {
    const n = countLongMuted(readFileSync(f, 'utf8'));
    if (n > 0) found[relative(appRoot, f).replaceAll('\\', '/')] = n;
  }
  it('scans a real population', () => {
    expect(files.length).toBeGreaterThan(100);
  });
  it('no file gains a long muted paragraph, and every listed count is exact', () => {
    expect(found).toEqual(LONG);
  });
  it('hard ceiling (lower it as pages are swept)', () => {
    expect(Object.values(LONG).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(154);
  });
  it('the scanner reads literal text only and counts a long muted <p>', () => {
    const long = 'x'.repeat(81);
    expect(countLongMuted(`<p className="text-sm text-muted">${long}</p>`)).toBe(1);
    expect(countLongMuted(`<p className="text-sm text-muted">{${JSON.stringify(long)}}</p>`)).toBe(0);
    expect(countLongMuted(`<p className="text-sm text-ink">${long}</p>`)).toBe(0);
    expect(countLongMuted(`<p className={a > b ? 'text-muted' : ''}>${long} <b>bold</b></p>`)).toBe(1);
    expect(countLongMuted(`<p className="text-muted">${'y'.repeat(80)}</p>`)).toBe(0);
    expect(countLongMuted(`<p className="text-sm text-neutral-600 dark:text-neutral-400">${long}</p>`)).toBe(1);
    expect(countLongMuted(`<p className="text-neutral-900">${long}</p>`)).toBe(0);
  });
});
