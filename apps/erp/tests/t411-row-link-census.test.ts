/**
 * T-411 S1 — the census. Static: reads `.tsx` source under `apps/erp/src`, no DB, no render.
 * Spec: docs/tasks/411-row-link-sweep.md (§S1 rules 1-4, §Invariants I4-I6, §NO_ROW_TARGET).
 *
 * Every `<table>` / `<Table>` file is classified: either it must use the shared whole-row link
 * (`ROW_LINK`, the 30 sweep files) or it has no row destination (`NO_ROW_TARGET`, 46 files, not
 * touched). A new table lands in neither list and fails rule 1. Starts RED on purpose: the 30
 * `ROW_LINK` files are not yet swept, so rule 2 and rule 4 list them.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, '..', 'src');
const TABLE_RULE_FILE = 'components/ui/Table.tsx';

/** Files whose rows open a record. Paths relative to `apps/erp/src`. */
const ROW_LINK: readonly string[] = [
  'app/checklists/page.tsx',
  'app/settings/online-ordering/ShopSection.tsx', // T-778: a row opens the menu item
  'app/prices/SetupsTab.tsx', // T-701 S3 (was customers/price-lists/page.tsx): a setup row opens the setup
  'app/documents/templates/page.tsx', // table batch 3: a template row opens its editor
  'app/admin/page.tsx', // T-781 WO-13: Needs attention, Stores status, and Tools rows each open their destination via LinkRow/RowLink
  'app/admin/stores/page.tsx',
  'app/commissary/discrepancies/page.tsx', // view order link; the decide forms sit in a second full-width row
  'app/admin/users/page.tsx',
  'app/ap/invoices/[id]/page.tsx',
  'app/ap/page.tsx',
  'app/liabilities/unpaid/page.tsx', // T-431
  'app/ap/vat/page.tsx', // T-408, swept at the 2026-10-16 combined release
  'app/ap/suppliers/[id]/page.tsx',
  'app/ap/suppliers/page.tsx',
  'app/attendance/leave/page.tsx', // own leave requests: Details is the row link, Cancel sits in RowAction
  'app/attendance/page.tsx',
  'app/cash-requests/page.tsx',
  'app/channel-settlements/page.tsx',
  'app/channel-settlements/review/page.tsx', // T-511 S5b, 5 Nov 2026 (BOSS pre-approved): each day row opens its detail
  'app/commissary/catalogue/page.tsx',
  'app/commissary/orders/page.tsx',
  'app/customers/[customerId]/page.tsx',
  'app/customers/page.tsx',
  'app/documents/page.tsx', // T-584: each issued document row opens the document
  'app/expenses/page.tsx',
  'app/fixed-assets/page.tsx',
  'app/inventory/deliveries/[id]/page.tsx',
  'app/inventory/usage/[id]/page.tsx',
  'app/items/page.tsx',
  'app/liabilities/page.tsx',
  'app/loans/page.tsx',
  'app/owners/page.tsx',
  'app/prepaid/page.tsx',
  'app/sales-days/page.tsx',
  'components/reports/PlatformAgingSection.tsx', // T-507: each channel row opens its settlements (LinkRow/RowLink)
  'components/dashboard/LookBands.tsx', // UIUX S3: the Compact look's figure rows open their report (LinkRow/RowLink)
  'app/staff/StaffViews.tsx', // T-568: the roster table, one whole-row link per person
  'app/trade/orders/[id]/page.tsx',
  'app/trade/orders/page.tsx',
  'app/wastage/page.tsx',
  'app/payroll/statutory-payments/month/page.tsx', // T-193 S6: payment rows link to the payment page
  'app/reports/dual-run/page.tsx', // each store-week row opens the week
  'app/reports/expense-items/page.tsx', // T-502 S5: item rows open the bill lines behind them, drill rows open the bill
  'app/daily-review/vendors/page.tsx', // Added customers & suppliers review: each row opens its customer or supplier page (LinkRow/RowLink)
];

/** Tables with no row destination: reports, editing grids, read-only detail lines. Untouched by T-411. */
const NO_ROW_TARGET: readonly string[] = [
  // T-779: a row opens its edit window on the same screen, not a page
  'app/settings/checklists/ChecklistEditor.tsx',
  // T-731: the POS feedback alerts (a row acts with its own Acknowledge button) and the diner feedback report (read-only rows)
  'app/pos/_feedback/FeedbackAlerts.tsx',
  // T-778: a website order acts with its own buttons on the till; there is no order page to open
  'app/pos/_online/Online.tsx',
  'app/settings/customer-app/feedback/page.tsx',
  // table batch 3: leave decisions, cap lines and recurring templates each carry their own forms; no row has one destination
  'app/budgets/page.tsx',
  'app/expenses/recurring/page.tsx',
  // table batch 4: reimbursements owed, leave kinds and opening figures carry a pay form or a Retire/Remove form per row; no row has one destination
  'app/expenses/reimbursements/page.tsx',
  'app/settings/attendance/page.tsx',
  'app/opening-balances/balance-sheet/page.tsx',
  // T-675: the client half of DataTable (the same rows, paged); same rule
  'components/ui/PagedTable.tsx',
  // UX tables batch 2: records whose cells are forms or per-row controls; fix links sit in cells, no row has one destination
  'app/findings/page.tsx',
  'app/menu/requests/page.tsx',
  'app/payroll/separations/page.tsx',
  // UX batch 1a: the charges table (a row per charge, its own Book button); no row has one destination
  'app/channel-settlements/review/DayDetail.tsx',
  // T-647: the wide-screen menu price table; each price is its own button that opens its form, and no row has one destination
  'app/prices/page.tsx',
  'app/prices/BranchTab.tsx',
  // T-635: the slicer pay summary (per slicer, per period) and the rate history: figures, nothing to open
  'app/inventory/production/slicer-pay/page.tsx',
  // T-502 S4: the import preview rows are findings about lines of an uploaded file; there is nothing to open
  'app/items/import/page.tsx',
  // T-511 S4: the days still waiting for a file, per channel: a summary, nothing to open yet (the review screen is slice 5)
  'app/channel-settlements/upload/page.tsx',
  // T-511 S5b, 6 Nov 2026: app/channel-settlements/review/DayDetail.tsx left this list; its orders, charges, loan lines and other lines are lists now (a phone card cut their labels), so it renders no table.
  // Reports (9)
  'components/documents/DocumentDoc.tsx', // T-637: a table INSIDE a document's wording (content the author typed), not a data list: there is no row to open
  'components/reports/ApAgingTable.tsx',
  'components/reports/ArAgingTable.tsx',
  'components/reports/BalanceSheetTable.tsx',
  'components/reports/CashFlowTable.tsx',
  'components/reports/IncomeStatementTable.tsx',
  'components/reports/JournalLinesTable.tsx',
  'components/reports/SalesRollupTable.tsx',
  'components/reports/StoreComparisonTable.tsx',
  'components/reports/TrialBalanceTable.tsx',
  'components/expenses/InvoiceBatchRecord.tsx', // T-502 s12: the batch's tick table is a form (one row per part of the bill), no row destination
  // Editing grids / rows are forms (20)
  'app/trade/orders/[id]/print/page.tsx', // T-433 S2: the printable delivery receipt, a print page with no row destination
  'app/dashboard/tiles.tsx', // T-401 S6 / T-692: the dashboard tiles (usage check scorecard, one row per store; own-week list), no row destination
  'app/admin/access-defaults/grid.tsx',
  'app/admin/pos-tablets/ChargeOptionsSection.tsx', // T-634: the brand's charge list; each row's own Change and Retire controls, no row destination
  'app/admin/pos-tablets/ChargesSection.tsx', // T-634: the store's on/off switch per charge, no row destination
  'app/attendance/lane/page.tsx',
  'app/reports/dual-run/[store]/[week]/page.tsx', // comparison lines, no row destination
  'app/reports/service-speed/page.tsx', // service speed summary tables (by server, station, marked served by), no row destination
  'app/attendance/terminals/page.tsx',
  'app/franchise/access-log/page.tsx', // T-398 S6d: the owner's log, no per-row record page
  'app/franchise/views.tsx', // T-398 S6d: franchisor sales/stock result tables, no per-row record page
  'app/licensees/sales/views.tsx', // T-693: the licensee sales result table (one row per store and day), read-only, no per-row record page
  'app/inventory/counts/[id]/page.tsx',
  'app/inventory/deliveries/inbound/[shipmentId]/page.tsx', // T-398 S5: shipment line items, no per-row record page
  'app/liabilities/[id]/page.tsx',
  'app/loans/[id]/page.tsx',
  'app/money-accounts/CopyV1.tsx',
  'app/money-accounts/page.tsx',
  'app/money-transfers/page.tsx',
  'app/payroll/page.tsx',
  'app/payroll/statutory-payments/page.tsx', // T-193 S5: rows with something outstanding are a LinkRow to the record form
  'app/prepaid/[id]/page.tsx',
  'app/remittance/page.tsx',
  'app/statutory-discounts/page.tsx',
  'app/trade/returns/page.tsx',
  // Read-only detail lines with nowhere to go (16)
  'app/admin/prerequisite-refusals/page.tsx',
  'app/admin/users/[personId]/page.tsx', // store access, sign-in and grant tables: each row's own buttons, no row destination
  'components/stock-count/CountSheet.tsx', // WO-18: a printed sheet, nothing to open
  'app/expenses/[id]/page.tsx',
  'app/findings/scorecard/page.tsx',
  'app/fixed-assets/[id]/page.tsx',
  'app/inventory/production/[id]/page.tsx',
  'app/inventory/production/recipes/[id]/page.tsx', // T-413: read-only ingredient lines, no row destination
  'app/inventory/cookbook/[id]/page.tsx', // T-650 S3: read-only ingredient lines, no row destination
  'app/items/[id]/page.tsx',
  'app/menu/items/[id]/page.tsx',
  'app/owners/[id]/page.tsx',
  'app/payroll/statutory-payments/[id]/page.tsx', // T-193 S5: the payment's own lines, no row destination
  'app/payroll/thirteenth-month/page.tsx',
  'app/sales-days/[id]/page.tsx',
  'app/settings/ai-hub/KnowledgeSection.tsx', // T-752: each document row has its own Edit or Replace and Approve or Retire; no record page to open
  'app/settings/customer-app/BannersSection.tsx', // T-727: each banner row has its own Edit and Delete; no record page to open
  'app/settings/customer-app/TableCodesSection.tsx', // T-727: each live code row has its own End code button; no record page to open
  'app/settings/face-clock/page.tsx', // T-659 S3: a clock-mode switch per store and a read-only weekly trial table; no row opens a record
  'app/settings/pos-link/page.tsx',
  'app/settings/tablets/StoreCard.tsx', // T-766 S1: the tablets table - a POS switch, Edit and Remove per row; no record page to open
  'app/till/page.tsx',
  'app/pos-reservations/page.tsx', // T-628: a read-only list of reservations and held deposits; the POS tablet owns them, there is no detail page
  'app/pos-fixes/DaysNotSent.tsx', // W-01 S1: a closed day's only action is its Resend button
  'app/pos-fixes/SetAside.tsx', // T-792: a set-aside event's only actions are its Try again and Discard buttons
  'app/pos-fixes/WaitingApprovals.tsx', // T-742: a waiting request's only actions are its Approve and Decline buttons
  'app/pos-fixes/WrongPaymentMethod.tsx', // W-01 S1: a found receipt's only action is its Fix button (the POS dialog)
  'app/sales-days/receipts/PosReceiptsTable.tsx', // a row opens the receipt in a dialog (a button stretched with ROW_LINK_STRETCH), not a page; same as pos/receipts/ReceiptTable
  'app/pos/receipts/ReceiptTable.tsx', // T-601: a row opens the receipt in a dialog (a button stretched with ROW_LINK_STRETCH), not a page
  'app/pos/receipts/WalletChecks.tsx', // T-623: each row's only action is its Checked button; there is no payment page to open
  'app/settings/reasons/ReasonListSection.tsx', // T-741 S3: each reason row has its own Edit (an in-place EditableRecord); no record page to open
];

/**
 * A data row whose body contains one of these `href=` values is allowed to be a plain row:
 * the admin/users empty-state row links to `/staff`, which is not a record.
 */
const ALLOWED_PLAIN_LINK_ROWS: Readonly<Record<string, readonly string[]>> = {
  'app/admin/users/page.tsx': ['"/staff"'],
};

/** T-786: files with a `<DataTable` whose rows open a record (they use NameLink or RowLink). */
const DATA_ROW_LINK: readonly string[] = [
  'app/daily-review/page.tsx',
  'app/inventory/cookbook/page.tsx',
  'app/inventory/counts/page.tsx',
  'app/inventory/deliveries/inbound/page.tsx',
  'app/inventory/deliveries/page.tsx',
  'app/inventory/production/page.tsx',
  'app/inventory/production/recipes/page.tsx',
  'app/inventory/usage/page.tsx',
  'app/loyalty/members/MemberSearch.tsx',
  'app/replay/page.tsx',
  'app/salary-advances/page.tsx',
  'app/vouchers/page.tsx',
];

/** T-786: `<DataTable` files whose rows have no page of their own. */
const DATA_NO_ROW_TARGET: Readonly<Record<string, string>> = {
  'app/dev/kit/KitDemo.tsx': 'the kit demo page',
  'app/inventory/deliveries/WaitingList.tsx': 'waiting goods: each row has only its own choices',
  'app/inventory/locations/page.tsx': 'rooms: each row has only its own buttons',
  'app/inventory/low-stock/page.tsx': 'low stock: a figure, no record page',
  'app/inventory/page.tsx': 'stock on hand: figures per item, nothing to open',
  'app/inventory/returns/page.tsx': 'returns: no page per row',
  'app/inventory/transfers/page.tsx': 'transfers: no page per row',
  'app/licensees/page.tsx': 'each row has only its own buttons',
  'app/loyalty/members/[memberId]/page.tsx': "record lines: a member's points history",
  'app/loyalty/page.tsx': 'rewards, stores and rules: edited in place',
  'app/remittance/page.tsx': 'remittance days: no page per row',
  'app/salary-advances/mine/page.tsx': "the viewer's own history, read-only",
  'app/settings/expense-categories/page.tsx': 'categories: edited in place',
  'app/settings/sales-channels/page.tsx': 'channels: edited in place',
  'app/vouchers/[batchId]/page.tsx': 'record lines: the codes of one batch',
};

/** Matches a file that renders a table (rule 1). `<Table>` with no trailing space is real; the spec's literal `<Table ` misses two files. */
const TABLE_RE = /<table\b|<Table\b/;

/** Things that must sit inside a RowAction when they appear in a linked row (rule 2). */
const CONTROL_RE = /href=|<form\b|<Button\b|<button\b|<input\b|<Input\b/g;

// ---------- helpers ----------

function walkTsx(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      walkTsx(full, out);
    } else if (name.endsWith('.tsx')) {
      out.push(full);
    }
  }
}

const toRel = (abs: string) => relative(srcRoot, abs).split(sep).join('/');

const allTsx: readonly string[] = (() => {
  const out: string[] = [];
  walkTsx(srcRoot, out);
  return out.map(toRel).sort();
})();

const read = (rel: string) => readFileSync(join(srcRoot, ...rel.split('/')), 'utf8');

const lineOf = (src: string, index: number) => src.slice(0, index).split('\n').length;

interface RowSpan {
  readonly tag: 'tr' | 'LinkRow';
  readonly start: number;
  readonly end: number;
  readonly body: string;
}

interface RowScan {
  readonly rows: RowSpan[];
  /** Open tags with no matching close of the same name. Each one is a census failure. */
  readonly unmatched: string[];
}

/**
 * Every `<tr>` / `<LinkRow>` in the source, with its matching close. Depth-counted on the same
 * tag name. A data row is one whose body has a `<td>` / `<Td>` / `<NumTd>`; header-only rows are
 * not data rows. An open tag that never closes (e.g. `<LinkRow>` closed by `</tr>`) goes to
 * `unmatched` instead of being silently dropped from `rows`.
 */
/** Same-length copy of `src` with JS/JSX comments blanked (newlines kept), so a `<tr>` in a comment is not a tag. */
function maskComments(src: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  return src
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|\s)\/\/[^\n]*/g, (whole) => whole.slice(0, whole.indexOf('//')) + blank(whole.slice(whole.indexOf('//'))));
}

/** Where the opening tag starting at `from` ends, and whether it is self-closing (`<tr ... />`). */
function openingTagEnd(src: string, from: number): { end: number; selfClosing: boolean } {
  let braces = 0;
  let quote: string | null = null;
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (braces === 0 && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '>' && braces === 0) return { end: i + 1, selfClosing: src[i - 1] === '/' };
  }
  return { end: src.length, selfClosing: false };
}

/**
 * Every `<tr>` / `<LinkRow>` in the source, with its matching close. Depth-counted on the same
 * tag name. A data row is one whose body has a `<td>` / `<Td>` / `<NumTd>`; header-only rows are
 * not data rows. Comments and self-closing tags (`<tr ... />`) are not rows. An open tag that never
 * closes (e.g. `<LinkRow>` closed by `</tr>`) goes to `unmatched` instead of being silently dropped.
 */
function scanRows(raw: string): RowScan {
  const src = maskComments(raw);
  const rows: RowSpan[] = [];
  const unmatched: string[] = [];
  const open = /<(tr|LinkRow)(?=[\s>/])/g;
  let m: RegExpExecArray | null;
  while ((m = open.exec(src)) !== null) {
    const tag = m[1] as 'tr' | 'LinkRow';
    if (openingTagEnd(src, m.index).selfClosing) continue;
    const tokenRe = new RegExp(`<${tag}(?=[\\s>/])|</${tag}\\s*>`, 'g');
    tokenRe.lastIndex = m.index + m[0].length;
    let depth = 1;
    let closed = false;
    let t: RegExpExecArray | null;
    while ((t = tokenRe.exec(src)) !== null) {
      if (t[0].startsWith('</')) {
        depth -= 1;
      } else {
        if (openingTagEnd(src, t.index).selfClosing) continue;
        depth += 1;
      }
      if (depth === 0) {
        const end = t.index + t[0].length;
        rows.push({ tag, start: m.index, end, body: src.slice(m.index, end) });
        closed = true;
        break;
      }
    }
    if (!closed) unmatched.push(`line ${lineOf(src, m.index)}: <${tag}> has no matching </${tag}>`);
  }
  return { rows, unmatched };
}

function rowsIn(src: string): RowSpan[] {
  return scanRows(src).rows;
}

const isDataRow = (body: string) => /<(td|Td|NumTd)[\s>]/.test(body);

/** Half-open [start, end) spans of every `<RowAction ...> … </RowAction>` in a row body. */
function rowActionSpans(body: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const open = /<RowAction(?=[\s>/])/g;
  let m: RegExpExecArray | null;
  while ((m = open.exec(body)) !== null) {
    const close = body.indexOf('</RowAction>', m.index);
    if (close === -1) continue;
    spans.push([m.index, close + '</RowAction>'.length]);
  }
  return spans;
}

/** The span of the one `<RowLink ...>` opening tag in a row body, or null. */
function rowLinkOpenTag(body: string): [number, number] | null {
  const i = body.indexOf('<RowLink');
  if (i === -1) return null;
  const gt = body.indexOf('>', i);
  return [i, gt === -1 ? body.length : gt + 1];
}

/** Rule 2 violations for one ROW_LINK file; empty array = swept. */
function rowLinkViolations(rel: string): string[] {
  const src = read(rel);
  const problems: string[] = [];
  if (!/import\s*\{[^}]*\bRowLink\b[^}]*\}\s*from\s*['"][^'"]+['"]/.test(src)) {
    problems.push('does not import RowLink');
  }
  const allowed = ALLOWED_PLAIN_LINK_ROWS[rel] ?? [];
  for (const row of rowsIn(src)) {
    if (!isDataRow(row.body) || !row.body.includes('href=')) continue;
    if (allowed.some((a) => row.body.includes(`href=${a}`))) continue;
    const where = `line ${lineOf(src, row.start)}`;
    if (row.tag !== 'LinkRow') {
      problems.push(`${where}: linked <tr> is not <LinkRow>`);
      continue;
    }
    const linkCount = row.body.split('<RowLink').length - 1;
    if (linkCount !== 1) {
      problems.push(`${where}: linked row has ${linkCount} <RowLink> (need exactly 1)`);
    }
    const actions = rowActionSpans(row.body);
    const link = rowLinkOpenTag(row.body);
    for (const c of row.body.matchAll(CONTROL_RE)) {
      const at = c.index ?? 0;
      const inAction = actions.some(([s, e]) => at >= s && at < e);
      const isMainHref = link !== null && at >= link[0] && at < link[1];
      if (!inAction && !isMainHref) {
        problems.push(`${where}: ${c[0]} outside <RowAction>`);
      }
    }
  }
  return problems;
}

/** Table files (rule 1 scope): every `.tsx` under src that renders a table, minus Table.tsx itself. */
const tableFiles = allTsx.filter((rel) => rel !== TABLE_RULE_FILE && TABLE_RE.test(read(rel)));

// ---------- census ----------

describe('T-411 census — every table file is classified', () => {
  it('rule 1: table files == ROW_LINK ∪ NO_ROW_TARGET; the lists are disjoint and every path exists', () => {
    const classified = new Set([...ROW_LINK, ...NO_ROW_TARGET]);
    const unclassified = tableFiles.filter((f) => !classified.has(f));
    const stale = [...classified].filter((f) => !tableFiles.includes(f)).sort();
    const overlap = ROW_LINK.filter((f) => NO_ROW_TARGET.includes(f));
    const missing = [...classified].filter((f) => !existsSync(join(srcRoot, ...f.split('/')))).sort();

    expect(unclassified, 'table files in src not listed in ROW_LINK or NO_ROW_TARGET').toEqual([]);
    expect(stale, 'listed paths that no longer render a table').toEqual([]);
    expect(overlap, 'paths listed in both ROW_LINK and NO_ROW_TARGET').toEqual([]);
    expect(missing, 'listed paths that do not exist').toEqual([]);
    expect(tableFiles.length).toBe(ROW_LINK.length + NO_ROW_TARGET.length);
  });

  it('rule 2: every ROW_LINK file imports RowLink; every linked data row is <LinkRow> with one <RowLink> and controls in <RowAction>', () => {
    const unswept = ROW_LINK.flatMap((rel) => {
      const problems = rowLinkViolations(rel);
      return problems.length === 0 ? [] : [`${rel} :: ${problems.join(' | ')}`];
    });
    expect(unswept, `ROW_LINK files not yet swept (${unswept.length} of ${ROW_LINK.length})`).toEqual([]);
  });

  it('rule 3: no NO_ROW_TARGET file has a data row containing href= (a new link forces reclassification)', () => {
    const linked = NO_ROW_TARGET.flatMap((rel) => {
      const src = read(rel);
      return rowsIn(src)
        .filter((r) => isDataRow(r.body) && r.body.includes('href='))
        .map((r) => `${rel} :: line ${lineOf(src, r.start)}`);
    });
    expect(linked, 'NO_ROW_TARGET files with a linked data row').toEqual([]);
  });

  it('rule 4: the hand-rolled stretch string after:inset-0 appears only in components/ui/Table.tsx', () => {
    const hits = allTsx.filter((rel) => rel !== TABLE_RULE_FILE && read(rel).includes('after:inset-0'));
    expect(hits, 'files still hand-rolling the stretch (use RowLink)').toEqual([]);
  });

  it('rule 5: every <tr> / <LinkRow> open tag has a matching close (an unmatched open is a failure, not a skipped row)', () => {
    const unmatched = allTsx.flatMap((rel) => scanRows(read(rel)).unmatched.map((u) => `${rel} :: ${u}`));
    expect(unmatched, 'row open tags with no matching close').toEqual([]);
  });
});

describe('T-786 census — every DataTable file is classified', () => {
  const found = allTsx.filter((rel) => /<DataTable\b/.test(maskComments(read(rel))));
  it('DataTable files == DATA_ROW_LINK ∪ DATA_NO_ROW_TARGET, disjoint [kills: a new list nobody classified]', () => {
    const listed = [...DATA_ROW_LINK, ...Object.keys(DATA_NO_ROW_TARGET)];
    expect(found.filter((f) => !listed.includes(f))).toEqual([]);
    expect(listed.filter((f) => !found.includes(f))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });
  it('a DATA_ROW_LINK file links its row with NameLink or RowLink, never only a plain <a>; a no-target file has neither', () => {
    expect(DATA_ROW_LINK.filter((f) => !/<(NameLink|RowLink)\b/.test(maskComments(read(f))))).toEqual([]);
    expect(Object.keys(DATA_NO_ROW_TARGET).filter((f) => /<(NameLink|RowLink)\b/.test(maskComments(read(f))))).toEqual([]);
  });
});

/** T-788: menu lists (`<MenuRow` or a `data-menu-row` <li>) whose rows open a record. */
const MENU_ROW_LINK: readonly string[] = [
  'app/menu/ItemsTab.tsx',
  'app/menu/RefillsTab.tsx',
  'app/menu/stores/[storeId]/page.tsx',
];

/** T-788: menu lists whose rows have no page of their own. */
const MENU_NO_ROW_TARGET: Readonly<Record<string, string>> = {
  'app/dev/kit/KitDemo.tsx': 'the kit demo page',
  'app/menu/CategoriesTab.tsx': 'a category row holds many item links; each name is its own target',
  'app/menu/FlavourOrderList.tsx': 'a flavour is edited in its row',
  'app/menu/HoursTab.tsx': 'a menu hour is edited in its row',
  'app/menu/KitchenTab.tsx': 'stations and routes are edited in their rows',
  'app/menu/PackageOrderList.tsx': 'drag wrapper rendering data-menu-row items for PackagesTab (which holds RowNameLink)',
};

const STRETCHED_RE = /<RowNameLink(?![A-Za-z])|data-row-link=""[^>]*\$\{ROW_LINK_STRETCH\}/;

describe('T-788 census — every menu list is classified', () => {
  const found = allTsx.filter((rel) => rel !== 'components/ui/MenuRow.tsx' && /<MenuRow(?![A-Za-z])|data-menu-row/.test(maskComments(read(rel))));
  it('menu list files == MENU_ROW_LINK ∪ MENU_NO_ROW_TARGET, disjoint [kills: a new list nobody classified]', () => {
    const listed = [...MENU_ROW_LINK, ...Object.keys(MENU_NO_ROW_TARGET)];
    expect(found.filter((f) => !listed.includes(f))).toEqual([]);
    expect(listed.filter((f) => !found.includes(f))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });
  it('a MENU_ROW_LINK file has a stretched row link; a no-target file has none', () => {
    expect(MENU_ROW_LINK.filter((f) => !STRETCHED_RE.test(maskComments(read(f))))).toEqual([]);
    expect(Object.keys(MENU_NO_ROW_TARGET).filter((f) => STRETCHED_RE.test(maskComments(read(f))))).toEqual([]);
  });
});

describe('T-411 census — self-check for the row scanner (rule 5)', () => {
  it('a mismatched </tr> closing a <LinkRow> is reported as unmatched, not silently skipped', () => {
    const bad = '<table><LinkRow className="x"><td>a</td></tr></table>';
    const scan = scanRows(bad);
    expect(scan.rows).toEqual([]);
    expect(scan.unmatched).toEqual(['line 1: <LinkRow> has no matching </LinkRow>']);
  });

  it('a self-closing <tr ... /> and a <tr> inside a comment are neither rows nor unmatched', () => {
    const src = '<table>{/* a <tr> in prose */}<tr className={x} {...rest} /></table>';
    const scan = scanRows(src);
    expect(scan.rows).toEqual([]);
    expect(scan.unmatched).toEqual([]);
  });

  it('a well-formed <LinkRow> is one data row and reports nothing unmatched (control)', () => {
    const good = '<table><LinkRow className="x"><td>a</td></LinkRow></table>';
    const scan = scanRows(good);
    expect(scan.unmatched).toEqual([]);
    expect(scan.rows.map((r) => r.tag)).toEqual(['LinkRow']);
    expect(isDataRow(scan.rows[0]!.body)).toBe(true);
  });
});
