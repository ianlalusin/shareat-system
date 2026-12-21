import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-771 S4 - the create/record forms lose their own store select; the store is the top bar's (bible row 599).
 * A source census, same style as t771-s3-no-store-filters. Each FORM file below must
 *   1. render no store chooser: no `<StorePicker`, no `<Select|select>` whose tag names a store field, no `<option>` list built from `stores.map(`;
 *   2. carry the store in a hidden input named `storeId` (or `store`, where the action reads that name) - a hidden carry is not a selector;
 * and each PAGE that draws one of the forms must read its store through the top-bar helpers (storePageScope / storeListScope / viewingStoreFor /
 * viewingStoreId), never `stores[0]`. On the routes in ALL_STORES_ROUTES the form's Add button says "Pick one store in the top bar to add." with All stores.
 *
 * Red today (and why): every form below still renders `<Select ...storeId>` over `stores.map(` (ap, cash-requests, prepaid, loans, liabilities, owners,
 * money-accounts, fixed-assets/new, balance-sheet cutover figure, statutory-discounts, documents/new, staff/hire, menu/requests, payroll/rates,
 * NewOrderForm, inbound shipment, ChannelForms); ap, cash-requests, fixed-assets/new, balance-sheet, documents/new, staff/hire, menu/requests,
 * payroll/rates, inbound/[shipmentId] pages read no top-bar helper (requirePageAccess + listStores / stores[0] / ?store=); no page carries the all-stores sentence.
 * Already green: the top-bar-helper checks on prepaid, loans, liabilities, owners, money-accounts, statutory-discounts, settings/social, trade/orders pages;
 * statutory-discounts / balance-sheet / documents/new already hold a hidden store input of some other purpose, so their "carries a hidden store" check can be green early.
 *
 * Two-store judgement (NOT in this census as "must lose the select"):
 *  - vouchers/IssueForm.tsx: its `storeId` checkboxes choose the SET of stores a voucher is honoured at (with an "All stores" option) - a second kind of
 *    store, not the working store. Left alone; pinned below so a change is deliberate.
 *  - recipe-form and channel-settlements DayDetail (paying store): S5. tablet-setup and settings/pos-link: out of scope.
 * Every other item-1 form picks the store the record belongs to = the working store, so it is in the census. If the builder finds one that really is a
 * second store, move it to TWO_STORE below WITH a comment saying why.
 */
const SRC = join(__dirname, '../../src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

/** Form file -> where the form's hidden store carry has to be (the same file). */
const FORMS = [
  'app/ap/page.tsx',
  'app/cash-requests/page.tsx',
  'app/prepaid/page.tsx',
  'app/loans/page.tsx',
  'app/liabilities/page.tsx',
  'app/owners/page.tsx',
  'app/money-accounts/page.tsx',
  'app/fixed-assets/new/page.tsx',
  'app/opening-balances/balance-sheet/page.tsx',
  'app/statutory-discounts/page.tsx',
  'app/documents/new/page.tsx',
  'app/staff/hire/page.tsx',
  'app/menu/requests/page.tsx',
  'app/payroll/rates/page.tsx',
  'app/trade/orders/NewOrderForm.tsx',
  'app/inventory/deliveries/inbound/[shipmentId]/page.tsx',
  'app/settings/social/ChannelForms.tsx',
];
/** Pages that draw a form above and must read the store from the top bar. (NewOrderForm / ChannelForms are drawn by these two.) */
const PAGES = [
  ...FORMS.filter((f) => f.endsWith('/page.tsx')),
  'app/trade/orders/page.tsx',
  'app/settings/social/page.tsx',
];
/** Routes in ALL_STORES_ROUTES whose Add form has to disable itself on "All stores". Text may sit in the page or in the form component. */
const ALL_STORES_FORMS: [string, string[]][] = [
  ['/loans', ['app/loans/page.tsx']],
  ['/liabilities', ['app/liabilities/page.tsx']],
  ['/owners', ['app/owners/page.tsx']],
  ['/prepaid', ['app/prepaid/page.tsx']],
  ['/money-accounts', ['app/money-accounts/page.tsx']],
  ['/statutory-discounts', ['app/statutory-discounts/page.tsx']],
  ['/settings/social', ['app/settings/social/page.tsx', 'app/settings/social/ChannelForms.tsx']],
];

const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Every way a form file can draw a store chooser. */
function storeChoosers(raw: string): string[] {
  const text = stripComments(raw);
  const found: string[] = [];
  for (const m of text.matchAll(/<\s*StorePicker\b/g)) found.push(`StorePicker@${m.index}`);
  for (const m of text.matchAll(/<(?:Select|select)\b[^>]*?(?:\.storeId\)|name=(?:"|\{?['"])(?:store|storeId)(?:"|['"]\}?))/g)) found.push(`select-of-store@${m.index}`);
  for (const m of text.matchAll(/stores\.map\(\s*\(?\s*\w+\s*\)?\s*=>\s*\(?\s*<option\b/g)) found.push(`stores.map(<option>)@${m.index}`);
  return found;
}
/** A hidden `<input>` named storeId / store. */
function hiddenStoreInputs(raw: string): string[] {
  const text = stripComments(raw);
  const out: string[] = [];
  for (const m of text.matchAll(/<input\b[^>]*?>/g)) {
    const tag = m[0];
    if (/type=["']hidden["']/.test(tag) && /name=(?:"|\{?['"])(storeId|store)(?:"|['"]\}?)/.test(tag)) out.push(tag);
  }
  return out;
}
const TOP_BAR = /storeListScope|storePageScope|viewingStoreFor|viewingStoreId/;

describe('T-771 S4: the create/record forms render no store chooser', () => {
  for (const f of FORMS) {
    it(`${f} has no store select / picker / store <option> list`, () => {
      expect(storeChoosers(read(f))).toEqual([]);
    });
  }
});

describe('T-771 S4: the create/record forms carry the top-bar store in a hidden field', () => {
  for (const f of FORMS) {
    it(`${f} carries a hidden storeId`, () => {
      expect(hiddenStoreInputs(read(f)).length, 'an <input type="hidden" name="storeId" value={...}> inside the form').toBeGreaterThan(0);
    });
  }
});

describe('T-771 S4: the pages read the store from the top bar, never stores[0]', () => {
  for (const f of PAGES) {
    it(`${f} reads storePageScope / storeListScope / viewingStoreFor and has no stores[0] default`, () => {
      const text = stripComments(read(f));
      expect(TOP_BAR.test(text), 'storePageScope / storeListScope / viewingStoreFor / viewingStoreId').toBe(true);
      expect(text).not.toMatch(/\bstores\[0\]/);
    });
  }
});

describe('T-771 S4: on an All-stores route the Add button is disabled with the tip', () => {
  for (const [route, files] of ALL_STORES_FORMS) {
    it(`${route} says "Pick one store in the top bar to add."`, () => {
      expect(files.map(read).join('\n')).toContain('Pick one store in the top bar to add.');
    });
  }
});

describe('T-771 S4: on an All-stores route the submit really is disabled when there is no store', () => {
  for (const [route, files] of ALL_STORES_FORMS) {
    it(`${route}: the submit button has disabled={!storeId}`, () => {
      expect(stripComments(files.map(read).join('\n'))).toMatch(/<SubmitButton\b[^>]*\bdisabled=\{!storeId\}/);
    });
  }
});

describe('T-771 S4: the money forms name the store they file at ("For: <store>")', () => {
  for (const f of ['app/ap/page.tsx', 'app/cash-requests/page.tsx', 'app/fixed-assets/new/page.tsx', 'app/opening-balances/balance-sheet/page.tsx', 'app/payroll/rates/page.tsx', 'app/menu/requests/page.tsx']) {
    it(`${f} shows a For: line with the store's name`, () => {
      expect(stripComments(read(f))).toMatch(/For: <strong>\{[^}]*\.name\}<\/strong>/);
    });
  }
});

describe('T-771 S4: the two-store / out-of-scope forms are left alone', () => {
  it('vouchers/IssueForm.tsx keeps its store-set checkboxes (which stores honour the voucher - not the working store)', () => {
    const t = read('app/vouchers/IssueForm.tsx');
    expect(t).toMatch(/<Checkbox[^>]*name="storeId"/);
  });
});
