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
 *   - The class must be written on the <p> itself and contain `text-muted` (also matches `text-muted-foreground`, ...). A class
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
const SKIP = ['pos', 'staff', 'clock', 'tablet-setup', 'sign-in', 'settings/tablets', 'dev'].map((d) => join(appRoot, ...d.split('/')));

// Swept so far: menu/**. Every other file is still to do in a later S4 batch, except where a line says it is kept for good.
const LONG: Readonly<Record<string, number>> = {
  'admin/pos-tablets/ChargeOptionsSection.tsx': 3,
  'admin/pos-tablets/TablesSection.tsx': 2,
  'channel-settlements/SettlementForm.tsx': 1,
  'commissary/discrepancies/page.tsx': 1,
  'documents/[id]/page.tsx': 3,
  'documents/new/page.tsx': 1,
  'documents/templates/page.tsx': 1,
  'findings/page.tsx': 1,
  'franchise/LookForms.tsx': 1,
  'inbox/[id]/page.tsx': 1,
  'inventory/production/slicer-pay/page.tsx': 2,
  'liabilities/unpaid/page.tsx': 1,
  'licensees/page.tsx': 1,
  'licensees/sales/SalesLookForm.tsx': 1,
  // Kept (never hides): the bundle price needs a price, guests covered and an extra-guest price before Save works - a step the person must take.
  'menu/EditPackageWindow.tsx': 1,
  // Kept (never hides): no kitchen station yet - the person must add one on the Kitchen tab before Add to the menu can work.
  'menu/ItemControls.tsx': 1,
  'partners/setup/SetupForm.tsx': 1,
  'payroll/page.tsx': 2,
  'pos-fixes/WrongPaymentMethod.tsx': 1,
  'prices/BranchTab.tsx': 1,
  'prices/SetupsTab.tsx': 1,
  'prices/page.tsx': 6,
  'reports/dual-run/pack/page.tsx': 2,
  'reports/dual-run/page.tsx': 1,
  'settings/ai-hub/page.tsx': 3,
  'settings/customer-app/BannersSection.tsx': 1,
  'settings/customer-app/StoreSwitchSection.tsx': 1,
  'settings/customer-app/TableCodesSection.tsx': 1,
  'settings/expense-categories/page.tsx': 1,
  'settings/face-clock/page.tsx': 2,
  'settings/reasons/ReasonListSection.tsx': 1,
  'settings/social/ChannelForms.tsx': 3,
  'settings/social/page.tsx': 3,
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

export function countLongMuted(src: string): number {
  let n = 0;
  for (const m of src.matchAll(/<p(?=[\s>])/g)) {
    const end = tagEnd(src, m.index + 2);
    if (end < 0) continue;
    const open = src.slice(m.index, end);
    if (open.endsWith('/>') || !/text-muted/.test(open)) continue;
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
    expect(Object.values(LONG).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(53);
  });
  it('the scanner reads literal text only and counts a long muted <p>', () => {
    const long = 'x'.repeat(81);
    expect(countLongMuted(`<p className="text-sm text-muted">${long}</p>`)).toBe(1);
    expect(countLongMuted(`<p className="text-sm text-muted">{${JSON.stringify(long)}}</p>`)).toBe(0);
    expect(countLongMuted(`<p className="text-sm text-ink">${long}</p>`)).toBe(0);
    expect(countLongMuted(`<p className={a > b ? 'text-muted' : ''}>${long} <b>bold</b></p>`)).toBe(1);
    expect(countLongMuted(`<p className="text-muted">${'y'.repeat(80)}</p>`)).toBe(0);
  });
});
