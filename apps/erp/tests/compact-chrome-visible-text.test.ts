/**
 * Compact table chrome: banner prose that must stay on the face of the page (legal disclosure, blocking rules,
 * what to do next) lives in the Banner's children, never only in its hover `detail` tip. Source-position check:
 * strip every `detail=...` attribute from the Banner that holds the sentence, then the sentence must still be there.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../src/app');
const norm = (s: string) => s.replace(/&apos;/g, "'").replace(/\{' '\}/g, ' ').replace(/\s+/g, ' ');
const DETAIL = /detail=(?:"[^"]*"|\{`[^`]*`\})/g;

/** Every sentence must sit in the visible children of one <Banner>, outside its detail attribute. */
function visible(page: string, ...sentences: string[]) {
  const src = readFileSync(resolve(app, page, 'page.tsx'), 'utf8');
  const banners = (src.match(/<Banner[\s>][\s\S]*?<\/Banner>/g) ?? []).map((b) => norm(b.replace(DETAIL, '')));
  for (const s of sentences) {
    expect(banners.some((b) => b.includes(s)), `${page}: "${s}" is not in visible Banner children`).toBe(true);
  }
}

describe('must-see banner text stays visible', () => {
  it('findings/scorecard: age caveat and the empty-clock sentence', () => {
    visible(
      'findings/scorecard',
      'Findings older than that are shown as starting then; their true age cannot be recovered.',
      'This page is empty because the clock has not started, not because everything is fine.',
    );
  });
  it('statutory-discounts: cannot be reconstructed, and nothing is posted / no VAT (bible row 75)', () => {
    visible(
      'statutory-discounts',
      'so a sale that was not written down here cannot be reconstructed.',
      'The system does not work out VAT. Amounts are recorded as the till calculated them, and nothing on this page is posted to the books.',
    );
  });
  it('expenses/recurring: names that cannot draft, and the fix', () => {
    visible('expenses/recurring', "unsetSupplier.map((t) => t.name).join(', ')", 'Edit each one and choose a supplier.');
  });
  it('commissary/discrepancies: the whole unblock instruction', () => {
    visible(
      'commissary/discrepancies',
      'Deciding what happened lifts the block. Choosing Audit only does not — it records that somebody looked and chose to wait, which is a decision to wait, not a resolution.',
    );
  });
  // T-802: the list's yellow banner became the store's line in the status card; the block is still said on the day itself.
  it('sales-days: the newer-day block', () => {
    visible('sales-days/[id]', 'no newer day can be created for this store meanwhile.');
    expect(readFileSync(resolve(app, 'sales-days/page.tsx'), 'utf8')).not.toContain('revenue is not counted yet');
  });
  it('prepaid: "Show only these" keeps the 44px tap target', () => {
    const src = readFileSync(resolve(app, 'prepaid/page.tsx'), 'utf8');
    expect(src).toMatch(/inline-flex min-h-11 items-center font-semibold underline/);
    expect(src).not.toMatch(/inline-flex min-h-6 items-center font-semibold underline/);
  });
  it('the check itself bites: a sentence only in detail is not visible', () => {
    const fake = '<Banner tone="x" detail="Only here.">Lead.</Banner>';
    expect(norm(fake.replace(DETAIL, '')).includes('Only here.')).toBe(false);
  });
});
