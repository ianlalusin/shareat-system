/**
 * T-348 S2 (DEF-474) — the sweep: 102 title descriptions in 92 files, `<p className="[mt-1
 * ][max-w-2xl |max-w-3xl ]text-sm text-neutral-600 dark:text-neutral-400">` -> `<PageDescription>`.
 * SW1/SW2 are ratchets over the whole `app/` tree — once every site is swept they must find
 * nothing, ever again, on this shape. SW3-SW5 pin the concrete migration; SW6 pins what must NOT
 * move (task doc §S2 item 5 / Appendix A/B).
 *
 * Census re-run at S2 start (Appendix B method, own copy below — the planner's `scratchpad/
 * census.py` was session scratch, never committed): 139 pairs, 102 class A in 92 files, 47 capped
 * — identical to Appendix A/B's 2026-09-28 figures. Diffed the 92-file SET against Appendix A:
 * zero added, zero removed. Several individual `:line` numbers in Appendix A have drifted (e.g.
 * `ap/invoices/[id]/page.tsx` 72->86, `channel-settlements/page.tsx` 61->142) from unrelated
 * commits landing lines above the pair since 2026-09-28 (T-350/T-358 etc.) — SW1/SW2/SW4 below
 * scan by shape, not by the stale line number, so that drift does not need chasing site by site.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..', 'src', 'app');

// The 6 class-E files (own layout / pre-session / error) — allowlisted out of the sweep entirely,
// task doc Census table row E.
const CLASS_E = new Set([
  'sign-in/page.tsx',
  'setup/page.tsx',
  'clock/page.tsx',
  'error.tsx',
  'global-error.tsx',
  'not-found.tsx',
]);

interface Pair {
  file: string;
  pLine: number;
  className: string;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next') continue;
    const p = resolve(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (entry.endsWith('.tsx')) out.push(p);
  }
  return out;
}

function classNameOf(raw: string): string {
  let m = /className\s*=\s*"([^"]*)"/.exec(raw);
  if (m) return m[1]!;
  m = /className\s*=\s*\{`([\s\S]*?)`\}/.exec(raw);
  if (m) return m[1]!;
  return '';
}

// Appendix B's method, verbatim: for every `<h1`, scan the next 7 lines; the first whose trimmed
// text starts with `<p` (stopping at another `<h1`) forms the pair.
function findPairs(): Pair[] {
  const pairs: Pair[] = [];
  for (const file of walk(appRoot)) {
    const rel = file.slice(appRoot.length + 1).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const h1Line = lines[i];
      if (h1Line === undefined || !h1Line.includes('<h1')) continue;
      for (let j = i + 1; j <= i + 7 && j < lines.length; j++) {
        const pLine = lines[j];
        if (pLine === undefined) break;
        if (pLine.includes('<h1')) break;
        if (pLine.trim().startsWith('<p')) {
          let raw = pLine;
          let k = j;
          while (!raw.includes('>') && k < j + 5 && k + 1 < lines.length) {
            k++;
            const next = lines[k];
            if (next === undefined) break;
            raw += `\n${next}`;
          }
          pairs.push({ file: rel, pLine: j + 1, className: classNameOf(raw) });
          break;
        }
      }
    }
  }
  return pairs;
}

const pairs = findPairs();
const nonE = pairs.filter((p) => !CLASS_E.has(p.file));

// Same h1-then-next-7-lines scan as findPairs(), but reports which TAG paired with the <h1> —
// `<p` or `<PageDescription` — instead of only recognising `<p`. SW3 needs the PAIR itself (the
// element immediately after THIS file's <h1> is a <PageDescription>), not "a <PageDescription>
// appears somewhere later in the file", which a stray, unrelated usage could satisfy.
function tagPairedWithH1(filePath: string): string | undefined {
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const h1Line = lines[i];
    if (h1Line === undefined || !h1Line.includes('<h1')) continue;
    for (let j = i + 1; j <= i + 7 && j < lines.length; j++) {
      const line = lines[j];
      if (line === undefined) break;
      if (line.includes('<h1')) break;
      const trimmed = line.trim();
      if (trimmed.startsWith('<PageDescription')) return 'PageDescription';
      if (trimmed.startsWith('<p')) return 'p';
    }
  }
  return undefined;
}

// Class A (title description) predicate, Appendix B's own definition — needed because several
// class-B/C/D files ALSO carry their own class-A site under a second, earlier `<h1>` (an early
// return for "no store selected", e.g. `inventory/deliveries/page.tsx:42/57`): SW6 must compare
// only the B/C/D shape, or the still-unswept class-A sibling contaminates the multiset today.
function isClassA(p: Pair): boolean {
  if ((p.file === 'admin/stores/page.tsx' && p.pLine === 37) || (p.file === 'admin/users/page.tsx' && p.pLine === 28)) {
    return true;
  }
  const cls = p.className.replace(/\s+/g, ' ').trim();
  if (!cls.includes('text-neutral-600')) return false;
  if (cls.startsWith('mt-4 ') || cls.startsWith('mt-2 ')) return false;
  return true;
}

describe('T-348 S2 — the sweep ratchet (SW1/SW2)', () => {
  it('SW1: no <p> within 7 lines of an <h1> still carries the pre-sweep text-sm text-neutral-600 shape', () => {
    const violations = nonE.filter((p) => {
      const cls = p.className.replace(/\s+/g, ' ').trim();
      return cls.includes('text-sm text-neutral-600') && !cls.startsWith('mt-4 ') && !cls.startsWith('mt-2 ');
    });
    expect(violations.map((p) => `${p.file}:${p.pLine}`)).toEqual([]);
  });

  it('SW2: no <p> within 7 lines of an <h1> caps at max-w-2xl or max-w-3xl', () => {
    const violations = nonE.filter((p) => /max-w-2xl|max-w-3xl/.test(p.className));
    expect(violations.map((p) => `${p.file}:${p.pLine}`)).toEqual([]);
  });
});

describe('T-348 S2 / T-652 — a page on <PageHeader actions> carries its prose through the header (SW3)', () => {
  it('SW3: no page that renders <PageHeader ... actions=> also hand-writes an <h1> with a <PageDescription> pair', () => {
    // T-540: admin/users and T-652: admin/stores (and the 35 swept pages) moved onto the shared header; the prose renders through PageHeader's own PageDescription.
    const onHeader = walk(appRoot).filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /<PageHeader[\s\S]*?actions=/.test(src);
    });
    expect(onHeader.length).toBeGreaterThan(30); // the sweep is real: this is not an empty loop
    for (const f of onHeader) {
      const tag = tagPairedWithH1(f);
      expect(tag, `${f}: a page on PageHeader must not also hand-write an <h1> + <PageDescription> pair`).not.toBe('PageDescription');
    }
  });
});

describe('T-348 S2 — the population lands exactly, nothing dropped or doubled (SW4)', () => {
  it('SW4: exactly 34 <PageDescription> call sites exist under app/', () => {
    let count = 0;
    for (const file of walk(appRoot)) {
      const content = readFileSync(file, 'utf8');
      count += (content.match(/<PageDescription[\s>]/g) ?? []).length;
    }
    // 105 -> 106, T-375 S1: the new /settings/pos-link page carries its <PageDescription> (SW1/SW2 stay green). T-401 S4: +4 (menu screens). 110 -> 111, T-401 S5 / combined release: +1. 111 -> 112, T-408: /ap/vat carries its <PageDescription>. 112 -> 116, release 2026-10-16: +4 new pages each carrying one (recipes list/new/[id] from T-413, /settings/usage-tolerance from T-401 S6); measured by walking app/.
    // 116 -> 117, T-431: /liabilities/unpaid carries its <PageDescription>; measured by walking app/.
    // 117 -> 118, T-436: the new /attendance/leave page carries its <PageDescription>.
    // 118 -> 119, T-190: /payroll/rates carries its <PageDescription>; measured by walking app/.
    // 119 -> 120, T-464: /settings/pos-tablet carries its <PageDescription>.
    // 120 -> 122, T-398 S5e: the two inbound shipment pages (S5d) each carry a <PageDescription> (verified in both files).
    // 122 -> 125, T-398 S6d: the three franchise pages each carry a <PageDescription>.
    // 125 -> 126, T-193 S6: the month detail page carries a <PageDescription>. Merge of main + T-193: re-measured.
    // 129 -> 130, T-502 S4: /items/import
    // 129 -> 130, T-505: /admin/pos-tablets carries its <PageDescription>.
    // merged with main after #121, re-measured
    // merge with main, re-measured: 131 -> 132 (SW4).
    // 132 -> 133, T-508 S2b: /kitchen carries its <PageDescription>.
    // 133 -> 134, T-510 S3: /menu/hours carries its <PageDescription>.
    // 134 -> 135, T-512 (T-511 S5c): /settings/business-rules carries its <PageDescription>; re-measured after rebase on main (T-523 0238 present), 7 Nov 2026, BOSS approved.
    // 135 -> 128, T-540 (DeepSeek work order): seven pages moved onto <Page title description>, which renders the prose
    // through PageHeader, so seven call sites left app/; 7 Nov 2026, BOSS approved.
    // 128 -> 126, T-550 (row 452): the retired /inventory/pos-map and /inventory/pos-usage pages each carried one <PageDescription>; measured by walking app/.
    // 126 -> 127, T-569: /reports/pos-data carries its <PageDescription>; measured by walking app/.
    // 126 -> 127, T-568 S1: the Inventory landing's description moved to the shared <PageDescription> component; measured by walking app/.
    // 128 -> 129, T-533 S3: /admin/stores/[id]/pos-preflight carries its <PageDescription>; measured by walking app/.
    // 129 -> 132, T-584: Documents, Issue a document, Document templates; measured by walking app/.
    // 132 -> 131, T-589 B6: /expenses now uses PageHeader, whose own <PageDescription> lives in Page.tsx; re-measured.
    // 131 -> 122, T-586: seven settings pages (organization, expense-categories, pos-link, pos-tablet, usage-tolerance, wastage-monitor x2 branches, attendance x2 branches) moved onto <Page crumb title description>, which renders the prose through PageHeader, so nine call sites left app/; measured by walking app/.
    // 122 -> 120, T-592: /settings/sales-channels moved onto <Page crumb title description> (and its no-stores branch onto EmptyState), so its two call sites left app/; measured by walking app/.
    // 120 -> 119, T-599: a redrawn long page moved its prose onto the page header; measured by walking app/.
    // 119 -> 120, T-628: /pos-reservations carries its <PageDescription>; measured by walking app/.
    // 120 -> 119, T-637: /documents/templates moved onto <Page title description actions> (its call site left app/), and the new editor screen passes its prose to the same header, so the net change is -1; measured by walking app/.
    // 119 -> 84, T-652: the top-row sweep moved 35 header descriptions onto <PageHeader title description actions> (sticky header), whose own <PageDescription> lives in Page.tsx; measured by walking app/.
    // 84 -> 85, T-651 (merged): /menu/arrange carries its <PageDescription>; measured by walking app/.
    // 85 -> 88, T-650 S3: the Cookbook's three pages (list, new, [id]) each carry a <PageDescription>; measured by walking app/.
    // 85 -> 86 -> 85, T-653: /menu/flavours first carried its own <PageDescription>, then moved onto <PageHeader title description actions> (sticky header), so the net change is 0; measured by walking app/.
    // 88 -> 85, T-650 audit: the Cookbook's three pages moved into <PageHeader description>, like production/recipes; measured by walking app/.
    // 85 -> 86, T-669 S2: /menu/refill-rules carries its <PageDescription>; measured by walking app/.
    // 86 -> 84, T-672 S5: /menu/hours and /kitchen became redirects to tabs of /menu, so their two <PageDescription> call sites left app/; measured by walking app/.
    // 84 -> 82, T-674 batch 1: /settings and /settings/business-rules moved into <PageHeader description> (Page title/description); measured by walking app/.
    // 84 -> 83, T-674 b2: /inventory/counts moved its description into <PageHeader description>; measured by walking app/.
    // T-675: /remittance moved into <Page title description>; 81 -> 80 after merging main (measured).
    // T-678: /salary-advances and /salary-advances/mine each have a <PageDescription>; 80 -> 82.
    // T-693 / T-694: /licensees, /licensees/sales and /partners/setup each have a <PageDescription>; 82 -> 85.
    // T-725: /replay has a <PageDescription>; 85 -> 86.
    // 87 -> 86, Ian 16 Dec: /expenses/recurring moved onto <Page title description> (shared header); measured by walking app/.
    // T-734 S2: the three loyalty pages use <Page title description> (no <PageDescription>), so the count is unchanged.
    // 84 -> 80: channel-settlements, customers, money-accounts and money-transfers moved onto <Page title description actions> (shared sticky header).
    // 81 -> 34, T-802: a page's explanation moved behind the circle (<PageTitle note> or PageHeader); <PageDescription> is left for record data. Measured by walking app/.
    expect(count).toBe(34); // T-785: 80 -> 81 (the two-choice screen of /expenses/new); 86 -> 84, T-701 S3: /customers/price-lists and /customers/price-lists/[id] became redirects to the Price setups tab, so their two <PageDescription> call sites left app/. 86 -> 86 -> 87, T-729 S3: /vouchers carries its <PageDescription>
  });
});

describe('T-348 S2 — the 9 linked descriptions keep their link target (SW5)', () => {
  // Recorded pre-sweep (task doc Census table: "9 — budgets, customers, expenses/new,
  // money-accounts, money-transfers, payroll/separations, settings/attendance,
  // settings/organization, settings/sales-channels"). Two of these files carry a second,
  // unlinked, early-return "No store is set up yet." site (Appendix A's two-line entries) — the
  // href below is the OTHER site, the one with real content.
  const LINKED_SITES: Record<string, string> = {
    'budgets/page.tsx': '/expenses/new',
    'expenses/new/page.tsx': '/ap',
    'payroll/separations/page.tsx': '/payroll',
    // T-586: settings/attendance and settings/organization now pass their description to <Page description={...}> (PageHeader renders it), so no <PageDescription> block remains in the page; their /payroll and /admin/stores links are covered by SW5b below. T-592: settings/sales-channels did the same (its /admin/stores link is in SW5b too).
    // customers, money-accounts and money-transfers moved onto <Page title description actions>; their links are covered by SW5b below.
  };

  it('SW5: each of the 9 pre-sweep hrefs is still present, now inside the note of a <PageTitle> (T-802)', () => {
    const report: string[] = [];
    for (const [rel, href] of Object.entries(LINKED_SITES)) {
      const content = readFileSync(resolve(appRoot, rel), 'utf8');
      const blocks = content.match(/<PageTitle[\s\S]*?<\/PageTitle>/g) ?? [];
      const hit = blocks.some((b) => b.includes(`"${href}"`));
      if (!hit) report.push(`${rel}: no <PageTitle> block contains href="${href}"`);
    }
    expect(report).toEqual([]);
  });
});

describe('T-586 — SW5b: migrated linked descriptions keep their link target', () => {
  it('SW5b: attendance, organization, sales-channels, customers, money-accounts and money-transfers still link from the description prop of <Page>', () => {
    for (const [rel, href] of [
      ['settings/attendance/page.tsx', '/payroll'],
      ['settings/organization/page.tsx', '/admin/stores'],
      ['settings/sales-channels/page.tsx', '/admin/stores'],
      ['customers/page.tsx', '/prices?tab=setups'],
      ['money-accounts/page.tsx', '/money-transfers'],
      ['money-transfers/page.tsx', '/money-accounts'],
    ] as const) {
      const content = readFileSync(resolve(appRoot, rel), 'utf8');
      // The description JSX sits between its `description={` / `DESCRIPTION = (` opener and the next top-level prop or function.
      const at = content.includes('const DESCRIPTION = (') ? content.indexOf('const DESCRIPTION = (') : content.indexOf('description={');
      expect(at, `${rel}: no description prop found`).toBeGreaterThan(-1);
      expect(content.slice(at, at + 900), rel).toContain(`"${href}"`);
    }
  });
});

describe('T-348 S2 — SW6: class B/C/D sites keep their exact class strings (must not move)', () => {
  // Captured at S2 start, this same census re-run — the 24 empty-state (class B), 4
  // record-metadata (class C) and 3 not-a-description (class D) sites the task doc's Census table
  // names, none of them in scope for this sweep. Keyed by file (multiset per file — two files
  // each carry two of these sites) rather than by line, for the same reason SW1/SW2/SW4 scan by
  // shape: an unrelated commit inserting a line above one of these sites must not make this
  // guard drift-blind.
  const BASELINE_BY_FILE: Record<string, string[]> = {
    'admin/access-defaults/page.tsx': ['mt-4 text-sm text-neutral-600 dark:text-neutral-400'],
    'attendance/lane/page.tsx': ['mt-2 text-sm text-neutral-600 dark:text-neutral-400'],
    'attendance/terminals/page.tsx': ['mt-4 text-sm text-neutral-600 dark:text-neutral-400'],
    'commissary/discrepancies/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'commissary/orders/page.tsx': ['mt-4 text-sm text-neutral-600'],
    // T-390 S5 added a second class B empty state here (a store with no stock room).
    'opening-balances/stock-count/page.tsx': ['mt-2 text-sm text-neutral-600 dark:text-neutral-400', 'mt-2 text-sm text-neutral-600 dark:text-neutral-400'],
    'inventory/counts/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/deliveries/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/locations/page.tsx': ['mt-4 text-sm text-neutral-600', 'mt-4 text-sm text-neutral-600'],
    'inventory/low-stock/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/production/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/returns/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/transfers/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'inventory/usage/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'staff/hire/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'staff/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'trade/orders/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'trade/returns/page.tsx': ['mt-4 text-sm text-neutral-600'],
    'wastage/page.tsx': ['mt-4 text-sm text-neutral-600'],
    // class C — record-metadata subtitle, neutral-500; class D's amber callout also lives on
    // admin/stores/[id]/page.tsx, a second site in the same file.
    'admin/stores/[id]/page.tsx': [
      'text-sm text-neutral-500 dark:text-neutral-400',
      'rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300',
    ],
    'admin/users/[personId]/page.tsx': ['text-sm text-neutral-500 dark:text-neutral-400'],
    'items/[id]/page.tsx': ['text-sm text-neutral-500 dark:text-neutral-400'],
    // T-590 A1: this page's grey meta line is no longer a <p> next to the <h1> (it holds the Edit positions button), so it has no class C site now.
    // class D — not a description at all
    'ap/suppliers/[id]/page.tsx': ['text-xs text-neutral-500 dark:text-neutral-400'],
    "customers/[customerId]/page.tsx": ["text-xs ${TREATMENT_TONE[customer.treatment] ?? ''}"],
  };

  it('every listed class B/C/D site (24 + 4 + 3 = 31) still carries byte-identical classes', () => {
    const report: string[] = [];
    for (const [file, expectedClasses] of Object.entries(BASELINE_BY_FILE)) {
      const actual = pairs
        .filter((p) => p.file === file && !isClassA(p))
        .map((p) => p.className.replace(/\s+/g, ' ').trim());
      const remaining = [...expectedClasses];
      for (const cls of actual) {
        const idx = remaining.indexOf(cls);
        if (idx === -1) report.push(`NEW/CHANGED class at ${file}: "${cls}"`);
        else remaining.splice(idx, 1);
      }
      for (const cls of remaining) report.push(`MISSING expected class at ${file}: "${cls}"`);
    }
    expect(report.sort()).toEqual([]);
  });
});
