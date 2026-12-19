import { reportsRepo } from '@shareat/db';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { money } from '@shareat/core/money';
import { reportScope, runReport } from '../lib';
import { EmptyState } from '@/components/reports/EmptyState';
import { JournalLinesTable, type JournalLineRow } from '@/components/reports/JournalLinesTable';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FilterRow } from '@/components/FilterRow';
import { Input } from '@/components/ui';
import { readQ } from '@/lib/search';
import { ListPager } from '@/components/ListPager';
import { listHref, monthRange, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Journal Lines — Shareat System' };

// See apps/erp/src/app/reports/trial-balance/page.tsx for why this is force-dynamic.
export const dynamic = 'force-dynamic';

interface SearchParams {
  account?: string;
  code?: string;
  name?: string;
  store?: string;
  from?: string;
  to?: string;
  yearClose?: string;
  /** T-737: the page (50 a page) and an exact source-document lookup. */
  page?: string;
  source?: string;
}

/**
 * The drill-down — T-209c. Reached only from an account row on another report (trial balance,
 * income statement, balance sheet) via `AccountDrillLink`, which carries the account's code/name
 * and the linking report's own filter, so this screen needs no second account lookup and its
 * total never disagrees with the line that linked here. Gated by `view_trial_balance` — the
 * strictest existing report capability — because it exposes raw ledger detail for ANY account,
 * regardless of which report's audience linked into it.
 */
export default async function JournalLinesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  // `account` is a row id: a value that is not a UUID is dropped (Postgres would refuse it and the page would 500), which shows the hint below.
  const month = monthRange(toBusinessDate());
  const lp = readListParams(sp, ['account']);
  const accountId = lp.filters.account;

  const scope = await reportScope('/reports/journal-lines', 'view_trial_balance', sp.store, { followTopBar: true });

  if ('refusal' in scope) return scope.refusal;

  // T-589 B3a: the gate runs first, so a refused person is refused on the bare route too, not shown the empty hint.
  if (!accountId) {
    return (
      <Page density="wide">
        <h1 className="text-2xl font-semibold">Journal Lines</h1>
        <EmptyState message="Open this from an account row on another report, so it knows which account to show." />
      </Page>
    );
  }
  const orgId = scope.actor.orgId;
  const storeId = scope.storeId;
  const currentStore = storeId ? scope.stores.find((s) => s.id === storeId) : undefined;
  const includeYearClose = sp.yearClose === 'exclude' ? false : true;

  // T-737 S3: opens on this month when the link carries no dates; 50 lines a page from the database; the totals cover the whole filter.
  const fromDate = lp.from ?? month.from;
  const toDate = lp.to ?? month.to;
  // journal_entries.source_id is text, not a uuid, so it is read here, not through the uuid-only filter keys.
  const sourceId = readQ(sp.source).slice(0, 64) || undefined;
  const { rows, ...totals } = await runReport(orgId, (tx) =>
    reportsRepo.getAccountDrillPage(tx, { orgId, storeId, accountId, fromDate, toDate, includeYearClose, sourceId }, lp.page),
  );

  const lines: JournalLineRow[] = rows.map((r) => ({
    entryId: r.entryId,
    entryDate: r.entryDate,
    sourceType: r.sourceType,
    sourceId: r.sourceId,
    status: r.status,
    memo: r.memo,
    lineMemo: r.lineMemo,
    debit: money(r.debit),
    credit: money(r.credit),
  }));

  const totalDebit = money(totals.debit);
  const totalCredit = money(totals.credit);

  return (
    <Page density="wide">
      <div>
        <h1 className="text-2xl font-semibold">
          Journal Lines{sp.code ? ` — ${sp.code}` : ''} {sp.name ?? ''}
        </h1>
        <PageDescription>
          Every entry posted to this account in the dates below, behind a line on a report.
        </PageDescription>
      </div>

      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        <span className="font-medium text-neutral-800 dark:text-neutral-200">{scope.orgName} ({scope.orgCode})</span>
        {' · '}
        {currentStore ? `${currentStore.name} (${currentStore.code})` : 'All stores'}
        {' · '}
        {formatBusinessDayLong(fromDate)} to {formatBusinessDayLong(toDate)}
        {' · '}
        year-close entry {includeYearClose ? 'included' : 'excluded'}
      </p>

      <FilterRow>
        <input type="hidden" name="account" value={accountId} />
        {sp.code ? <input type="hidden" name="code" value={sp.code} /> : null}
        {sp.name ? <input type="hidden" name="name" value={sp.name} /> : null}
        {sp.store ? <input type="hidden" name="store" value={sp.store} /> : null}
        {sp.yearClose ? <input type="hidden" name="yearClose" value={sp.yearClose} /> : null}
        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" name="from" defaultValue={fromDate} />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" name="to" defaultValue={toDate} />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted">Source document</span>
          <Input type="text" name="source" defaultValue={sourceId ?? ''} maxLength={64} placeholder="Exact source id" autoComplete="off" />
        </label>
      </FilterRow>

      {lines.length > 0 ? (
        <>
          {totals.count > lines.length ? (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Showing {lines.length} of {totals.count} lines on this page. The totals below cover all {totals.count}.
            </p>
          ) : null}
          <JournalLinesTable rows={lines} totalDebit={totalDebit} totalCredit={totalCredit} />
          <ListPager
            label="Journal lines"
            page={totals.page}
            pageSize={totals.pageSize}
            total={totals.count}
            hrefFor={(p) => listHref('/reports/journal-lines', { account: accountId, code: sp.code, name: sp.name, store: sp.store, yearClose: sp.yearClose, from: fromDate, to: toDate, source: sourceId }, p)}
          />
        </>
      ) : (
        <EmptyState message={`No entries on this account for ${formatBusinessDayLong(fromDate)} to ${formatBusinessDayLong(toDate)}.`} />
      )}
    </Page>
  );
}
