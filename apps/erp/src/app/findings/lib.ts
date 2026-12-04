/**
 * Server-only helpers for `/findings`. T-135's surface — see DEF-084 for why it arrived late.
 *
 * ⭐ **Every figure here is DERIVED on read.** There is no findings table and no stored count:
 * the feed asks the ledger its questions each time the page loads, which is why a finding cannot
 * be "resolved" while it is still true.
 */
import {
  lastCompletedPeriod,
  listFindings,
  logFindingView,
  managerScorecard,
  readinessOf,
} from '@shareat/domain';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { fiscalPeriodsRepo, storesRepo } from '@shareat/db';
import { withOrgPrincipal } from '../expenses/lib';

export { peso } from '../../lib/format';
export { withOrgPrincipal } from '../expenses/lib';

/**
 * The month the periodic-posting detectors ask about.
 *
 * ⚠️ **The last COMPLETED month, not the current one.** Asking "did depreciation run for the month
 * we are still in" would fire on the 1st of every month and be wrong for thirty days — the
 * schedule has not missed anything until the month it was for is over.
 *
 * ⛔ DEF-283: this used to be a second, independent, raw-UTC implementation of the same idea as
 * `@shareat/domain`'s `lastCompletedPeriod`. Two copies of one rule is what produced the defect —
 * re-exported from the sanctioned one instead (bible §8 rule 13: apps depend on packages).
 */
export { lastCompletedPeriod };

/**
 * Twelve months back from the last completed one — enough to close a late period, not a scroll.
 *
 * Derived from `lastCompletedPeriod` by walking the `YYYY-MM` string back one month at a time, so
 * this never re-derives the business month itself and cannot drift from it — the exact trap DEF-283
 * describes: fixing the default without fixing this list opens the page on a month it rejects.
 */
export function selectablePeriods(now = new Date()): string[] {
  const out: string[] = [];
  let period = lastCompletedPeriod(now);
  for (let i = 0; i < 12; i++) {
    out.push(period);
    period = previousPeriod(period);
  }
  return out;
}

/** One month before a `YYYY-MM` period string, rolling the year back at January. */
function previousPeriod(period: string): string {
  const [yStr, mStr] = period.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * The feed and the close verdict, from ONE call each, in one transaction.
 *
 * ⛔ **The close verdict is filtered from the SAME feed, not recomputed.** The task spec's own rule: the close checker and
 * the findings feed are one machine, or they disagree on the 15th. T-602 S2: `readinessOf(feed)` is the one rule `closeReadiness` also uses, so the detectors run once per load.
 */
export async function findingsFor(orgId: string, period: string, storeIds?: readonly string[]) {
  return withOrgPrincipal(orgId, async (tx) => {
    const feed = await listFindings(tx, orgId, { period });
    if (storeIds) {
      // T-603 (DEF-912): a store-limited viewer sees their stores' findings only. Findings with no store (trial balance, fiscal runway) and the
      // org-wide close readiness are for a viewer who is not store-limited; the counts are re-derived from what is kept.
      const findings = feed.findings.filter((f) => f.storeId != null && storeIds.includes(f.storeId));
      return {
        feed: {
          findings,
          openCount: findings.filter((f) => f.status === 'open').length,
          acknowledgedCount: findings.filter((f) => f.status === 'acknowledged').length,
          hardCount: findings.filter((f) => f.severity === 'hard').length,
        },
        readiness: null,
      };
    }
    return { feed, readiness: readinessOf(feed, await fiscalPeriodsRepo.hasOpenPeriodInMonth(tx, orgId, period)) };
  });
}

/** ⭐ `hard` before `soft` — a list becomes a queue. Within a severity, open before acknowledged. */
export function bySeverityThenStatus<T extends { severity: 'hard' | 'soft'; status: string }>(
  a: T,
  b: T,
): number {
  if (a.severity !== b.severity) return a.severity === 'hard' ? -1 : 1;
  if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
  return 0;
}

/** Human labels. ⚠️ The KIND is still shown beside it — a label can drift, a kind is the key. */
export const KIND_LABEL: Record<string, string> = {
  trialBalanceDoesNotTie: 'Trial balance does not tie',
  dueFromDueToNotReciprocal: 'Due-from and due-to disagree',
  interStorePairOutOfStep: 'Two stores disagree on what one owes the other',
  interStoreLineUnmatched: 'Due-from/due-to lines with no store pair',
  subledgerDoesNotMatchControl: 'Control account has unattributed lines',
  openingBalanceEquityNonZero: 'Opening balance equity is not zero',
  clearingAccountNotAtRest: 'Clearing account not at rest',
  depreciationNotBooked: 'Depreciation not booked',
  amortisationNotBooked: 'Amortisation not booked',
  unremittedCeilingBreached: 'Un-remitted cash over the ceiling',
  remittanceOverdue: 'Remittance overdue',
  serviceChargeFloatAgeing: 'Service-charge float ageing',
  controlAccountNegative: 'Control account below zero',
  tillFloatOffTarget: 'Till float off its target',
  tillCountVarianceOpen: 'Counted variance on a closed shift',
  itemHasNoThreshold: 'Items with no reorder threshold',
  fiscalPeriodRunwayLow: 'Fiscal period coverage running low',
  payoutIntervalTooLong: 'Pay cycle exceeds the sixteen-day ceiling',
  attendanceConfigMissing: 'No pay-cycle policy configured',
  pinSignInFailures: 'Repeated wrong PINs at a terminal',
  pinSignInStopped: 'PIN sign-in stopped at a store',
  saleStockShort: 'Sold more than the stock on hand',
  saleStockFailed: 'Stock could not be lowered for a sale',
  saleStockNeedsSetup: 'Recipe cannot lower stock automatically',
  inter_entity_shipment_gap: 'Shipment: the two companies disagree on what arrived',
  inter_entity_balance_gap: 'Balance with the other company disagrees',
  openingDateContradicted: 'Opening date contradicted by recorded sales',
  assetHeldPastOpening: 'Asset waiting on its store to open',
  expenseCategorySpike: 'Category spending above its usual week',
  expenseFrequencySpike: 'Many more expenses than usual in a category',
  expenseOutlier: 'Single expense far above its usual',
  expenseDuplicate: 'Possible duplicate expense',
  expenseSelfApproved: 'Expense approved by the person who recorded it',
  expenseOverBudget: 'Spending over the budget cap',
};

/** A finding's plain title; an id with no label becomes readable words ("someNewCheck" shows "Some new check"), never the raw id. */
export function findingTitle(kind: string): string {
  const known = KIND_LABEL[kind];
  if (known) return known;
  const words = kind.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "2026-10" as "October 2026" (Manila). Falls back to the raw text when it is not a year-month. */
export function monthLabel(period: string): string {
  if (!/^\d{4}-\d{2}$/.test(period)) return period;
  return formatBusinessDateTime(new Date(`${period}-01T00:00:00+08:00`), { month: 'long', year: 'numeric' });
}

/**
 * ⭐ T-214 — record that someone opened this screen.
 *
 * ⚠️ **A write on a read path, so it is deliberately forgiving.** The view log is accountability;
 * the page is the work. A failure here — a lost connection, a constraint we did not foresee — must
 * never cost somebody the screen they came to use, so it is swallowed and logged rather than thrown.
 * ⛔ That is the one place in this codebase where swallowing an error is correct, and it is correct
 * only because nothing downstream depends on the row existing.
 */
export async function noteFindingView(orgId: string, personId: string): Promise<void> {
  try {
    await withOrgPrincipal(orgId, (tx) => logFindingView(tx, orgId, personId));
  } catch (err) {
    console.error('[findings] view log failed, page continues:', err);
  }
}

/** The scorecard's window. Defaults to the trailing 90 days, in Manila. */
export function scorecardRange(now = new Date()): { from: string; to: string } {
  const manila = new Date(now.getTime() + 8 * 3_600_000);
  const to = manila.toISOString().slice(0, 10);
  const from = new Date(manila.getTime() - 89 * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export async function scorecardFor(orgId: string, range: { from: string; to: string }, storeIds?: readonly string[]) {
  return withOrgPrincipal(orgId, async (tx) => {
    const full = await managerScorecard(tx, orgId, range);
    // T-603 (DEF-912): a store-limited viewer sees only their own stores' rows, never the others' or the organisation-wide one.
    const card = storeIds ? { ...full, stores: full.stores.filter((s) => s.storeId != null && storeIds.includes(s.storeId)) } : full;
    const stores = await storesRepo.listForOrg(tx, orgId);
    return { card, storeName: new Map(stores.map((s) => [s.id, `${s.code} — ${s.name}`])) };
  });
}

// ---------------------------------------------------------------------------------------------
// T-673 S3 - the sale-stock findings: a filter the usage page links to, and where each one is fixed
// ---------------------------------------------------------------------------------------------

/** The findings S1 derives from a sale that could not fully lower stock. Not tied to a month: they show for the last 7 days. */
export const SALE_STOCK_KINDS: readonly string[] = ['saleStockShort', 'saleStockFailed', 'saleStockNeedsSetup'];

/** A repeated query param (`?store=a&store=b`) arrives as an array: the first value wins. */
export function firstParam(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** `?only=saleStock` keeps just those; `?store=` keeps one store's findings. Anything else is ignored (an unknown value never hides findings). */
export function filterFindings<T extends { kind: string; storeId: string | null }>(rows: readonly T[], f: { store?: string | undefined; only?: string | undefined }): T[] {
  return rows.filter((r) => (f.only !== 'saleStock' || SALE_STOCK_KINDS.includes(r.kind)) && (!f.store || r.storeId === f.store));
}

/** The page that fixes a finding, for the kinds that have one. A short sale is fixed by receiving the delivery or counting; a recipe by correcting its unit. */
export function findingFixLinks(kind: string, storeId: string | null): { label: string; href: string }[] {
  const at = storeId ? `?store=${storeId}` : '';
  if (kind === 'saleStockShort') return [{ label: 'Receive a delivery', href: `/inventory/deliveries${at}` }, { label: 'Count the stock', href: `/inventory/counts${at}` }];
  if (kind === 'saleStockFailed') return [{ label: 'Count the stock', href: `/inventory/counts${at}` }];
  if (kind === 'saleStockNeedsSetup') return [{ label: 'Open the recipes', href: '/inventory/cookbook' }];
  return [];
}
