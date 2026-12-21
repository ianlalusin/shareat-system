import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-771 S5 - the 3 pill choosers follow the top bar; the 6 two-store forms keep ONLY the other-store field.
 * Source census, same style as t771-s4-no-form-store-select.
 *
 * Judgements (per page, from the code):
 *  - ap/suppliers/[id] and customers/[customerId]: a "Which store's payables/receivables?" row of `?store=` links picks the ONE store whose open items are settled.
 *    That is the working store -> the row goes; the page reads viewingStoreFor / storePageScope. (Both pages already pass `?store=` as an override; that stays, via the helper.)
 *  - admin/users/[personId]/permissions.tsx: a StorePicker picks the ONE store the permission list is judged at (not a side-by-side table) -> the picker goes; the
 *    page's `permissionStoreId` comes from the top-bar helper instead of `sp.store ?? first in-scope store ?? stores[0]`.
 *  - CopyFromStoreDialog: the working store is the TARGET (hidden currentStoreId); the "Copy from" select lists the OTHER stores only. (Its "Copy to" ticks stay.)
 *  - menu/refill-rules, admin/access-defaults: already `others.map` / `otherStores.map`; pinned so they stay (GREEN today).
 *  - commissary/catalogue: the `commissary` select over every store goes (the commissary is the top-bar store); the first-link form's commissary select goes and its
 *    branch select lists the other stores; the `branch` filter select lists LINKED branches only (a different, already-narrow list) and stays.
 *  - recipe-form: "Made at" is a SET of stores a recipe covers -> a checkbox set is the one chooser; the working store need not be excluded (GREEN today, pinned).
 *  - channel-settlements/review DayDetail: `payingStoreId` is the one chooser; it must not list the working store (the top-bar store). Filter may sit in DayDetail or lib.ts.
 *
 * Red today: the 3 pill pages (rows/picker present; no helper in permissions page; suppliers/customers read sp.store + storeOptions[0]); CopyFromStoreDialog (source lists
 * every store); commissary/catalogue (stores.map selects, no helper, `commissary` param); DayDetail (o.stores.map unfiltered).
 */
const SRC = join(__dirname, '../../src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const code = (rel: string) => stripComments(read(rel));
const TOP_BAR = /storeListScope|storePageScope|viewingStoreFor|viewingStoreId/;

const PILL_PAGES = ['app/ap/suppliers/[id]/page.tsx', 'app/customers/[customerId]/page.tsx', 'app/admin/users/[personId]/page.tsx'];
const PILL_FILES = [...PILL_PAGES, 'app/admin/users/[personId]/permissions.tsx'];

describe('T-771 S5: the pill choosers draw no store pill / tab row', () => {
  for (const f of PILL_FILES) {
    it(`${f}: no StorePicker and no row of ?store= links`, () => {
      const t = code(f);
      expect(t).not.toMatch(/<\s*StorePicker\b/);
      expect(t).not.toMatch(/\?store=\$\{/);
      expect(t).not.toMatch(/Which store(&rsquo;|')s (payables|receivables)\?/);
    });
  }
  it('suppliers / customers pages no longer fall back to storeOptions[0] for the store', () => {
    for (const f of PILL_PAGES.slice(0, 2)) expect(code(f), f).not.toMatch(/storeOptions\[0\]/);
  });
});

describe('T-771 S5: the pill pages read the store from the top bar', () => {
  for (const f of PILL_PAGES) {
    it(`${f} reads a scope helper and never stores[0]`, () => {
      const t = code(f);
      expect(TOP_BAR.test(t), 'storePageScope / storeListScope / viewingStoreFor / viewingStoreId').toBe(true);
      expect(t).not.toMatch(/\bstores\[0\]/);
    });
  }
});

describe('T-771 S5: two-store forms keep only the other-store field', () => {
  it('CopyFromStoreDialog: the "Copy from" select lists the other stores, never the working store', () => {
    const t = code('app/copy-from-store/CopyFromStoreDialog.tsx');
    const sel = /<Select\b[^>]*name="sourceStoreId"[\s\S]*?<\/Select>/.exec(t)?.[0] ?? '';
    expect(sel, 'a sourceStoreId select').not.toBe('');
    expect(sel).not.toMatch(/\bstores\.map\(/);
    expect(sel).toMatch(/currentStoreId|others\b|otherStores\b/);
    expect(t).toMatch(/name="storeId" value=\{currentStoreId\}/);
  });
  it('menu/refill-rules: one store select (sourceStoreId) over the other stores', () => {
    const t = code('app/menu/refill-rules/page.tsx');
    expect([...t.matchAll(/<Select\b/g)].length).toBe(1);
    expect(t).toMatch(/others\s*=\s*stores\.filter\(\(?s\)?\s*=>\s*s\.id\s*!==\s*store\.id\)/);
    expect(t).toMatch(/others\.map\(/);
    expect(TOP_BAR.test(t)).toBe(true);
  });
  it('admin/access-defaults: the source-store select lists otherStores only; the working store is hidden storeId', () => {
    const t = code('app/admin/access-defaults/page.tsx');
    expect(t).toMatch(/otherStores\.map\(/);
    expect(t).toMatch(/name="storeId" value=\{storeId\}/);
    expect(TOP_BAR.test(t)).toBe(true);
  });
  it('commissary/catalogue: no `commissary` select; the working store is the top-bar store; the link branch chooser lists the others; the first-link form is the no-commissary-at-all case only', () => {
    const t = code('app/commissary/catalogue/page.tsx');
    expect(t).not.toMatch(/<Select[^>]*name="commissary"/);
    for (const m of t.matchAll(/<Select[^>]*COMMISSARY_LINK_RULES\.branchStoreId[\s\S]*?<\/Select>/g)) {
      expect(m[0]).toMatch(/otherStores\.map\(/);
      expect(m[0]).not.toMatch(/allStores\.map\(/);
    }
    // DEF-220: a non-commissary store is refused while the org has a commissary; the first-link form (every store) sits behind that refusal only.
    expect(t).toMatch(/!isCommissary && orgHasCommissary/);
    expect(t.indexOf('!isCommissary && orgHasCommissary')).toBeLessThan(t.indexOf('COMMISSARY_FIRST_LINK_RULES.commissaryStoreId'));
    expect(TOP_BAR.test(t), 'storePageScope / viewingStoreFor ...').toBe(true);
    expect(t).not.toMatch(/stores\[0\]/);
  });
  it('CopyFromStoreDialog call sites key the dialog by the working store, so its state resets when the top bar changes', () => {
    const sites = ['app/prices/page.tsx', 'app/menu/HoursTab.tsx', 'app/menu/KitchenTab.tsx', 'app/admin/pos-tablets/DiscountsSection.tsx'];
    for (const rel of sites) expect(code(rel), rel).toMatch(/<CopyFromStoreDialog\s+key=\{(?:store\.id|data\.storeId)\}/);
  });
  it('recipe-form: exactly one store chooser (the "Made at" set)', () => {
    const t = code('app/inventory/production/recipes/recipe-form.tsx');
    expect([...t.matchAll(/name="storeId"/g)].length).toBe(1);
    expect(t).not.toMatch(/<\s*StorePicker/);
    expect(t).not.toMatch(/<Select[^>]*name="store/);
  });
  it('channel-settlements DayDetail: one chooser (payingStoreId); the domain already excludes the day’s own store, so there is no page filter', () => {
    const t = code('app/channel-settlements/review/DayDetail.tsx');
    expect([...t.matchAll(/<Select[^>]*name="(?:payingStoreId|store\w*)"/g)].length).toBe(1);
  });
});
