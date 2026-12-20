import { getCashFlow } from '@shareat/domain';
import { reportScope, runReport } from '../lib';
import { isRealDate } from '../expense-items/range';
import { Banner } from '@/components/ui';
import { toBusinessDate } from '@shareat/core/datetime';
import { EmptyState } from '@/components/reports/EmptyState';
import { ReportBasis } from '@/components/reports/ReportBasis';
import { ReportFilters } from '@/components/reports/ReportFilters';
import { CsvExportLink } from '@/components/reports/CsvExportLink';
import { CashFlowTable, CashFlowReconciliationIndicator } from '@/components/reports/CashFlowTable';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';

export const metadata = { title: 'Cash Flow — Shareat System' };

// See apps/erp/src/app/reports/trial-balance/page.tsx for why this is force-dynamic.
export const dynamic = 'force-dynamic';

function firstOfMonth(businessDate: string): string {
  return `${businessDate.slice(0, 7)}-01`;
}

interface SearchParams {
  store?: string;
  from?: string;
  to?: string;
  yearClose?: string;
}

export default async function CashFlowPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;

  // Same audience as the income statement (T-209c) — view_financial_reports.
  const scope = await reportScope('/reports/cash-flow', 'view_financial_reports', sp.store, { followTopBar: true });
  if ('refusal' in scope) return scope.refusal;
  const orgId = scope.actor.orgId;
  const storeRows = scope.stores;
  const storeId = scope.storeId;
  const currentStore = storeId ? storeRows.find((s) => s.id === storeId) : undefined;

  const today = toBusinessDate();
  const fromDate = sp.from ?? firstOfMonth(today);
  const toDate = sp.to ?? today;
  // Defaults to EXCLUDING the year-close entry — same reasoning as the income statement
  // (packages/domain/src/reports/cash-flow.ts's own top comment).
  const includeYearClose = sp.yearClose === 'include' ? true : sp.yearClose === 'exclude' ? false : false;

  // DEF-566: a typed date the calendar does not have (2026-02-30) is refused in a sentence here, not left to throw into the error page.
  if ([sp.from, sp.to].some((d) => d !== undefined && !isRealDate(d))) {
    return (
      <Page density="wide">
        <h1 className="text-2xl font-semibold">Cash Flow</h1>
        <Banner tone="error">Those dates are not both real calendar dates. Write each as year-month-day, for example 2026-02-28.</Banner>
      </Page>
    );
  }

  const result = await runReport(orgId, (tx) =>
    getCashFlow(tx, { orgId, storeId, fromDate, toDate, includeYearClose }),
  );

  const hasAnyActivity =
    result.operatingLines.length > 0 || result.investingLines.length > 0 || result.financingLines.length > 0 || result.netIncome !== '0.00';

  return (
    <Page density="wide">
      <div>
        <h1 className="text-2xl font-semibold">Cash Flow</h1>
        <PageDescription>
          How cash moved: profit, adjusted for items that did not use cash and for changes in what
          is owed. Checked against the actual change in cash balances.
        </PageDescription>
      </div>

      <ReportFilters
        basePath="/reports/cash-flow"
        orgs={[{ id: orgId, label: `${scope.orgName} (${scope.orgCode})` }]}
        currentOrgId={orgId}
        stores={storeRows.map((s) => ({ id: s.id, label: `${s.name} (${s.code})` }))}
        currentStoreId={storeId}
        fromDate={fromDate}
        toDate={toDate}
        includeYearClose={includeYearClose}
        yearCloseHelp="Excluded by default, the same as the Income Statement."
      />

      <div className="flex items-center justify-between gap-4">
        <ReportBasis
          orgLabel={`${scope.orgName} (${scope.orgCode})`}
          storeLabel={currentStore ? `${currentStore.name} (${currentStore.code})` : 'All stores'}
          fromDate={fromDate}
          toDate={toDate}
          includeYearClose={includeYearClose}
        />
        <CsvExportLink
          href={`/reports/cash-flow/export?${new URLSearchParams({ ...(storeId ? { store: storeId } : {}), from: fromDate, to: toDate, yearClose: includeYearClose ? 'include' : 'exclude' }).toString()}`}
        />
      </div>

      <CashFlowReconciliationIndicator
        reconciles={result.reconciles}
        netChangeInCash={result.netChangeInCash}
        actualCashChange={result.actualCashChange}
      />

      {hasAnyActivity ? (
        <CashFlowTable
          netIncome={result.netIncome}
          operatingLines={result.operatingLines}
          operating={result.operating}
          investingLines={result.investingLines}
          investing={result.investing}
          financingLines={result.financingLines}
          financing={result.financing}
          netChangeInCash={result.netChangeInCash}
        />
      ) : (
        <EmptyState message={`No entries for ${fromDate} to ${toDate}.`} />
      )}
    </Page>
  );
}
