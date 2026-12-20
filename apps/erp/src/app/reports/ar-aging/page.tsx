import { getArAgingReport } from '@shareat/domain';
import { customersRepo } from '@shareat/db';
import { mayReadCustomerBalances, reportScope, runReport } from '../lib';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { EmptyState } from '@/components/reports/EmptyState';
import { AgingFilters } from '@/components/reports/AgingFilters';
import { ArAgingTable, ArAgingReconciliationIndicator, type ArAgingTableRow } from '@/components/reports/ArAgingTable';
import { PlatformAgingSection } from '@/components/reports/PlatformAgingSection';
import { CsvExportLink } from '@/components/reports/CsvExportLink';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';

export const metadata = { title: 'AR Aging — Shareat System' };

// See apps/erp/src/app/reports/trial-balance/page.tsx for why this is force-dynamic.
export const dynamic = 'force-dynamic';

interface SearchParams {
  // ⛔ No `org` — DEF-064. The organisation comes from the session, never the URL.
  store?: string;
  asOf?: string;
}

export default async function ArAgingPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;

  // Same audience as AP aging (T-209b spec) — view_financial_reports, not view_trial_balance.
  const scope = await reportScope('/reports/ar-aging', 'view_financial_reports', sp.store, { followTopBar: true });
  if ('refusal' in scope) return scope.refusal;
  const orgId = scope.actor.orgId;
  const storeRows = scope.stores;
  const storeId = scope.storeId;
  const currentStore = storeId ? storeRows.find((s) => s.id === storeId) : undefined;

  const asOfDate = sp.asOf ?? toBusinessDate();

  // T-435: customer names and balances need record_ar_collection at the store(s) reported on, not just the report capability.
  if (!(await mayReadCustomerBalances(scope))) {
    return (
      <Page density="wide">
        <h1 className="text-2xl font-semibold">AR Aging</h1>
        <p className="mt-4 text-sm">You do not have access to customer balances. They need the record_ar_collection capability at this store.</p>
      </Page>
    );
  }

  const { report, customerNames } = await runReport(orgId, async (tx) => {
    // T-737 S4: name only the customers the report lists, never the whole customer table.
    const report = await getArAgingReport(tx, { orgId, storeId, asOfDate });
    return { report, customerNames: await customersRepo.customerNames(tx, orgId, report.rows.map((r) => r.customerId)) };
  });

  const rows: ArAgingTableRow[] = report.rows.map((r) => ({
    customerId: r.customerId,
    customerName: customerNames.get(r.customerId) ?? r.customerId,
    current: r.current,
    d1to30: r.d1to30,
    d31to60: r.d31to60,
    d61to90: r.d61to90,
    d90plus: r.d90plus,
    total: r.total,
  }));

  return (
    <Page density="wide">
      <div>
        <h1 className="text-2xl font-semibold">AR Aging</h1>
        <PageDescription>
          Every unpaid customer balance, grouped by how overdue it is. The total is checked against
          what the books say customers owe.
        </PageDescription>
      </div>

      <AgingFilters
        basePath="/reports/ar-aging"
        orgs={[{ id: orgId, label: `${scope.orgName} (${scope.orgCode})` }]}
        currentOrgId={orgId}
        stores={storeRows.map((s) => ({ id: s.id, label: `${s.name} (${s.code})` }))}
        currentStoreId={storeId}
        asOfDate={asOfDate}
      />

      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          <span className="font-medium text-neutral-800 dark:text-neutral-200">{scope.orgName} ({scope.orgCode})</span>
          {' · '}
          {currentStore ? `${currentStore.name} (${currentStore.code})` : 'All stores'}
          {' · '}
          as of {formatBusinessDayLong(asOfDate)}
        </p>
        <CsvExportLink
          href={`/reports/ar-aging/export?${new URLSearchParams({ ...(storeId ? { store: storeId } : {}), asOf: asOfDate }).toString()}`}
        />
      </div>

      {/* An empty report claims nothing; a mismatch is still shown, since it is a real fault. */}
      {rows.length > 0 || !report.reconciles ? (
        <ArAgingReconciliationIndicator
          reconciles={report.reconciles}
          agingTotal={report.totals.total}
          controlBalance={report.controlBalance}
        />
      ) : null}

      {rows.length > 0 ? (
        <ArAgingTable rows={rows} totals={report.totals} />
      ) : (
        <EmptyState message={`No open receivables as of ${formatBusinessDayLong(asOfDate)}.`} />
      )}

      <PlatformAgingSection
        rows={report.platform.rows.map((r) => ({
          channelId: r.channelId,
          channelName: r.channelName,
          storeLabel: storeRows.find((s) => s.id === r.storeId)?.name ?? '',
          current: r.current,
          d1to30: r.d1to30,
          d31to60: r.d31to60,
          d61to90: r.d61to90,
          d90plus: r.d90plus,
          total: r.total,
        }))}
        totals={report.platform.totals}
        waitingForVerification={report.platform.waitingForVerification}
        reconciles={report.platform.reconciles}
        controlBalance={report.platform.controlBalance}
      />
    </Page>
  );
}
