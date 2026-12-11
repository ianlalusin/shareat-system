import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-683 — **split pages put the busiest card first** (Ian, 5 Dec 2026: "all split screen pages must
 * load busiest card at top always and card that is most likely to be changed or edited or updated a lot").
 *
 * This cannot judge a ranking. It forces the author to STATE one: any file under `apps/erp/src/app`
 * that lays cards out in columns (`lg:grid-cols-`, `md:grid-cols-2`, `<SplitWorkspace`, `<DetailLayout`)
 * must carry a `busiest-first:` comment naming the first card and why, or `busiest-first: exempt (reason)`.
 */
const repoRoot = join(import.meta.dirname, '..', '..');
const APP_ROOT = join(repoRoot, 'apps/erp/src/app');
const SPLIT = /lg:grid-cols-|md:grid-cols-2|<SplitWorkspace|<DetailLayout/;
const STATED = /busiest-first:/;

export function missingStatement(source: string): boolean {
  return SPLIT.test(source) && !STATED.test(source);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

describe('T-683 busiest card first', () => {
  it('every split-layout file states which card is first (or why it is exempt)', () => {
    const offenders = walk(APP_ROOT).filter((f) => missingStatement(readFileSync(f, 'utf8'))).map((f) => f.slice(repoRoot.length + 1));
    expect(offenders, 'add a `// busiest-first: <first card>, <why>` (or `exempt (reason)`) comment; see docs/RULES.md').toEqual([]);
  });

  it('the detector fires on a split page with no statement (mutant)', () => {
    expect(missingStatement('<div className="grid lg:grid-cols-2">')).toBe(true);
    expect(missingStatement('<DetailLayout summary={x}>')).toBe(true);
    expect(missingStatement('// busiest-first: Record a payment\n<DetailLayout summary={x}>')).toBe(false);
    expect(missingStatement('<div className="flex">')).toBe(false);
  });

  it('the rule is written where authors look', () => {
    for (const f of ['apps/erp/src/components/shell/DetailLayout.tsx', 'apps/erp/src/components/ui/SplitWorkspace.tsx']) {
      expect(readFileSync(join(repoRoot, f), 'utf8'), f).toMatch(/busiest-first/);
    }
    expect(readFileSync(join(repoRoot, 'docs/RULES.md'), 'utf8')).toMatch(/Split pages: busiest/);
  });
});

/** The dashboard (page.tsx, route /) is deliberately NOT listed: Ian 6 Dec: dashboard keeps its original layout (exempt from busiest-first).
 * DOM order = source order in these pages (no `order-*` below lg except ai-hub, whose phone order is deliberate). Busiest card first. */
const ORDER: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['staff/[employmentId]/page.tsx', ['<DeductionAgreementsSection', '<HelpTip label="Government numbers"', '<DocumentsSection']],
  ['attendance/[dayId]/page.tsx', ['<h2 className="text-lg font-semibold">Decisions', '<Evidence detail']],
  ['items/[id]/page.tsx', ['<h2 className="font-medium">Bought and sold as', '<h2 className="font-medium">About this item']],
  ['loans/[id]/page.tsx', ['trigger="Record a payment"', '<h2 className="font-medium">Payments', 'trigger="Draw the money"', 'Expected repayment per day']],
  ['sales-days/[id]/page.tsx', ['<h2 className="font-medium">Submit', '<Panel title="Revenue"']],
  ['settings/ai-hub/page.tsx', ['<Usage view', 'aria-labelledby="providers-h"']],
  ['owners/[id]/page.tsx', ['<h2 className="font-medium">Drawing out', '<h2 className="font-medium">Capital in']],
];

/** The ONLY named exceptions to the order above: file -> the ruling that reverses it. */
const ORDER_EXCEPTIONS: Readonly<Record<string, string>> = {
  'sales-days/[id]/page.tsx': 'Ian 10 Dec, T-697: Verify & post at the bottom so the day is read before posting',
};

describe('T-683 DOM order of reordered pages', () => {
  for (const [file, marks] of ORDER) {
    if (ORDER_EXCEPTIONS[file]) {
      it(`${file}: named exception (${ORDER_EXCEPTIONS[file]}): action card is LAST`, () => {
        const src = readFileSync(join(APP_ROOT, file), 'utf8');
        const at = marks.map((m) => src.indexOf(m));
        expect(at.every((i) => i >= 0)).toBe(true);
        expect([...at].sort((x, y) => y - x)).toEqual(at);
      });
      continue;
    }
    it(`${file}: ${marks.length} cards in busiest-first order`, () => {
      const src = readFileSync(join(APP_ROOT, file), 'utf8');
      const at = marks.map((m) => src.indexOf(m));
      expect(at.every((i) => i >= 0), `marker missing in ${file}: ${JSON.stringify(at)}`).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    });
  }
});
