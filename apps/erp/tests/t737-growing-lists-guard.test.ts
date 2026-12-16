/**
 * T-737 S0 - the growing-lists guard (spec: docs/tasks/737-server-side-list-search.md, standing rule).
 *
 * A list over a table that grows with business activity pages in the database. This scans every app/**\/page.tsx for a call to a repo/domain
 * list function over such a table that passes no page / limit / date-range argument (so it loads the whole table), and compares the
 * result with OFFENDERS: a shrink-only allowlist, each entry with a one-line reason. A NEW offender fails, and so does an entry that no
 * longer offends (delete it). Pattern of page-header-shared.test.ts. T-737 S4 empties this list batch by batch.
 *
 * To cover a new growing list: add its function name to GROWING below. To clear an offender: move the page onto the shared server-paged list
 * (readListParams + ListPager + a repo function returning Paged<Row>), then delete its line here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');

/** Calls that read a growing table (sales, receipts, journal, expenses, invoices, payments, transfers, trade orders, customers, suppliers, persons, items, stock movements, punches, audit log, deliveries, commissary orders, wastage). `only`: a path prefix the call is counted in (the name is shared with short lists elsewhere). */
const GROWING: readonly { call: string; table: string; only?: string }[] = [
  { call: 'deliveryRegister', table: 'deliveries' },
  { call: 'discrepancyList', table: 'commissary orders' },
  { call: 'countsRegister', table: 'stock counts' },
  { call: 'usageScreenData', table: 'stock movements' },
  { call: 'listIssuedDocuments', table: 'issued documents' },
  { call: 'listRegister', table: 'cash requests', only: 'cash-requests/' },
  { call: 'listCharges', table: 'customer invoices' },
  { call: 'listCollections', table: 'customer payments' },
  { call: 'listCustomers', table: 'customers' },
  { call: 'listSuppliers', table: 'suppliers' },
  { call: 'listUsers', table: 'persons' },
  { call: 'listRecent', table: 'wastage' },
  { call: 'listOpen', table: 'wastage' },
  { call: 'listInbox', table: 'customer messages' },
  { call: 'listVoucherBatches', table: 'vouchers' },
];

/** A page/limit/range argument: any of these words (or a trailing number, a limit) in the call. */
const BOUNDED = /\b(page|limit|offset|pageSize|from|to|range|lp)\b|,\s*\d+\s*$/;

/** `path::call` -> why this page still loads the whole table. Only ever shrinks. */
const OFFENDERS: Readonly<Record<string, string>> = {
  'wastage/page.tsx::listOpen': 'BOUNDED: unsettled wastage orders of ONE store; a wastage order is settled at the latest by the 15-day backstop (order_wastages_backstop_idx), so the list holds at most about 15 days of one store\'s wastage orders (tens of rows) and must all show, never hidden behind a range or page',
};

function pagesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? pagesUnder(p) : e.name === 'page.tsx' ? [p] : [];
  });
}

/** The text between the parentheses of the call that opens at `open` (the index of its `(`). */
function argsAt(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

function scan(): { files: number; found: Set<string> } {
  const files = pagesUnder(appRoot);
  const found = new Set<string>();
  for (const f of files) {
    const rel = relative(appRoot, f).split(sep).join('/');
    const src = readFileSync(f, 'utf8');
    for (const g of GROWING) {
      if (g.only && !rel.startsWith(g.only)) continue;
      const re = new RegExp(`\\b${g.call}\\(`, 'g');
      for (let m = re.exec(src); m; m = re.exec(src)) {
        if (src.slice(Math.max(0, m.index - 9), m.index).includes('function ')) continue; // a local declaration, not a call
        if (!BOUNDED.test(argsAt(src, m.index + g.call.length).trim())) found.add(`${rel}::${g.call}`);
      }
    }
  }
  return { files: files.length, found };
}

describe('T-737 growing lists page in the database', () => {
  const { files, found } = scan();

  it('scanned the app (a broken path would pass silently)', () => {
    expect(files).toBeGreaterThan(100);
  });

  it('no NEW page loads a growing table without a page/limit/range argument', () => {
    const fresh = [...found].filter((k) => !(k in OFFENDERS)).sort();
    expect(fresh, 'page the list in the database (readListParams + ListPager), or - never for a growing table - add it to OFFENDERS').toEqual([]);
  });

  it('every OFFENDERS entry still offends (delete the ones that were fixed)', () => {
    const stale = Object.keys(OFFENDERS).filter((k) => !found.has(k)).sort();
    expect(stale).toEqual([]);
  });

  it('every OFFENDERS entry has a one-line reason', () => {
    for (const [k, why] of Object.entries(OFFENDERS)) expect(why.trim().length, k).toBeGreaterThan(10);
  });
});

/**
 * C2/C3: `readListParams` turns a blank date into undefined, so a pager / tab link must write it back as `lp.from ?? ''` or an all-time range falls back to
 * the month on page 2. Two bad forms: `from: lp.from` (no `?? ''`) and the conditional spread `...(lp.from ? { from: lp.from } : {})` (blank is dropped) -
 * inside `listHref(`, a `keep = {` object or a `params={{` (Tabs). The spread is fine when it builds a repo argument, so it is only caught in those three places.
 */
const BAD_PAGER_LINK = [
  /(?:listHref\([^)]*|keep = \{[^}]*)\b(?:from|to): lp\.(?:from|to)\b(?!\s*\?\?)/,
  /(?:listHref\(|keep = \{|params=\{\{)[^}]*\.\.\.\(lp\.(?:from|to) \? \{/,
];
const badPagerLink = (src: string): boolean => BAD_PAGER_LINK.some((re) => re.test(src));

describe('T-737 pager links keep an all-time range', () => {
  it("no pager or tab link drops a blank from / to", () => {
    const bad = pagesUnder(appRoot).filter((f) => badPagerLink(readFileSync(f, 'utf8'))).map((f) => relative(appRoot, f).split(sep).join('/'));
    expect(bad).toEqual([]);
  });

  it('the guard fails on the reverted forms and passes on the fixed ones', () => {
    expect(badPagerLink("listHref('/x', { from: lp.from, to: lp.to }, p, ['from'])")).toBe(true);
    expect(badPagerLink("<Tabs params={{ store: storeId, ...(lp.from ? { from: lp.from } : {}), ...(lp.to ? { to: lp.to } : {}) }} />")).toBe(true);
    expect(badPagerLink("const keep = { store: s, ...(lp.to ? { to: lp.to } : {}) };")).toBe(true);
    expect(badPagerLink("listHref('/x', { from: lp.from ?? '', to: lp.to ?? '' }, p, ['from'])")).toBe(false);
    expect(badPagerLink("<Tabs params={{ store: storeId, from: lp.from ?? '', to: lp.to ?? '' }} />")).toBe(false);
    expect(badPagerLink("repo({ page: 1, ...(lp.from ? { from: lp.from } : {}) })")).toBe(false);
  });
});
