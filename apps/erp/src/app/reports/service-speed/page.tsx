import { getServiceSpeedReport } from '@shareat/domain';
import { addDays, formatBusinessDayLong, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { reportScope, runReport } from '../lib';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FilterRow } from '@/components/FilterRow';
import { EmptyNote, Input, NumTd, Table, Td, Th } from '@/components/ui';

export const metadata = { title: 'Service Speed — Shareat System' };

export const dynamic = 'force-dynamic';

interface SearchParams {
  from?: string;
  to?: string;
  store?: string;
}

function safeDateRange(rawFrom: string | undefined, rawTo: string | undefined) {
  const today = toBusinessDate();
  const fallbackFrom = addDays(today, -6);
  let to = today;
  let from = fallbackFrom;
  try {
    if (rawTo) to = parseBusinessDate(rawTo);
  } catch {
    to = today;
  }
  try {
    if (rawFrom) from = parseBusinessDate(rawFrom);
  } catch {
    from = fallbackFrom;
  }
  if (from > to) {
    const tmp = from;
    from = to;
    to = tmp;
  }
  return { from, to };
}

function fmtSeconds(value: number | null): string {
  if (value === null) return '—';
  if (value < 60) return `${Math.round(value)}s`;
  const mins = Math.floor(value / 60);
  const secs = Math.round(value % 60);
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

function fmtMinutes(value: number | null): string {
  if (value === null) return '—';
  return `${value.toFixed(1)} min`;
}

function fmtPct(value: number | null): string {
  if (value === null) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export default async function ServiceSpeedPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const scope = await reportScope('/reports/service-speed', 'view_financial_reports', sp.store, { followTopBar: true });
  if ('refusal' in scope) return scope.refusal;

  const { from, to } = safeDateRange(sp.from, sp.to);
  const storeIds = scope.storeId ? [scope.storeId] : scope.stores.map((s) => s.id);
  const storeName = new Map(scope.stores.map((s) => [s.id, s.name]));

  const report = await runReport(scope.actor.orgId, (tx) =>
    getServiceSpeedReport(tx, scope.actor, {
      storeIds,
      fromDate: from,
      toDate: to,
    }),
  );

  const serverRows = Object.entries(report.guest.byServer)
    .map(([personId, stats]) => ({
      personId,
      name: report.personNames[personId] ?? 'Unknown staff',
      ...stats,
    }))
    .sort((a, b) => b.confirmedCount - a.confirmedCount || a.name.localeCompare(b.name));

  const stationRows = Object.entries(report.kitchen.byStation)
    .map(([stationId, stats]) => {
      const meta = report.stationMeta[stationId];
      return {
        stationId,
        name: meta?.name ?? 'Unknown station',
        slaMinutes: meta?.slaMinutes ?? null,
        storeName: meta ? (storeName.get(meta.storeId) ?? 'Store') : '—',
        ...stats,
      };
    })
    .sort((a, b) => b.servedLineCount - a.servedLineCount || a.name.localeCompare(b.name));

  const markedServedRows = Object.entries(report.kitchen.byMarkedServedBy)
    .map(([personId, stats]) => ({
      personId,
      name: report.personNames[personId] ?? 'Unknown staff',
      ...stats,
    }))
    .sort((a, b) => b.servedLineCount - a.servedLineCount || a.name.localeCompare(b.name));

  const showStoreCol = !scope.storeId && scope.stores.length > 1;
  const targetMinutes = Math.round(report.targetSeconds / 60);

  return (
    <Page density="wide">
      <div>
        <h1 className="text-2xl font-semibold">Service Speed</h1>
        <PageDescription>
          Dine-in guest-count confirmation speed and kitchen prep speed relative to each station&apos;s SLA.
        </PageDescription>
      </div>

      <FilterRow action="/reports/service-speed" submitLabel="Apply">
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" name="from" defaultValue={from} />
        </label>
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" name="to" defaultValue={to} />
        </label>
      </FilterRow>

      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        <span className="font-medium text-neutral-800 dark:text-neutral-200">
          {scope.orgName} ({scope.orgCode})
        </span>
        {' · '}
        {formatBusinessDayLong(from)} to {formatBusinessDayLong(to)}
      </p>

      {report.recordBeganAt ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          Service speed timestamps began recording on{' '}
          <span className="font-medium">{formatBusinessDayLong(toBusinessDate(report.recordBeganAt))}</span>. Earlier
          tables and lines are excluded rather than backfilled.
        </div>
      ) : (
        <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900/50 dark:text-neutral-300">
          No service speed timestamps have been recorded yet for the selected store(s). Data will appear once servers
          confirm head counts and kitchen lines are marked served.
        </div>
      )}

      {/* Section 1: Guest-count confirmation */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Guest-count confirmation</h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Time from table open to first server head-count confirmation. Target: {targetMinutes} min ({report.targetSeconds}s).
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">Confirmed tables</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{report.guest.confirmedCount}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">Median confirmation</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtSeconds(report.guest.medianSeconds)}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">Within {targetMinutes} min</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtPct(report.guest.withinTargetPct)}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">Open unconfirmed</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{report.guest.unconfirmedOpenCount}</div>
          </div>
        </div>

        {serverRows.length === 0 ? (
          <EmptyNote>No confirmed dine-in tables in this date range.</EmptyNote>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Server</Th>
                <Th numeric>Confirmed</Th>
                <Th numeric>Median</Th>
                <Th numeric>Within {targetMinutes} min</Th>
              </tr>
            </thead>
            <tbody>
              {serverRows.map((row) => (
                <tr key={row.personId}>
                  <Td>{row.name}</Td>
                  <NumTd>{row.confirmedCount}</NumTd>
                  <Td className="text-right tabular-nums">
                    {row.suppressed ? 'Too few tables' : fmtSeconds(row.medianSeconds)}
                  </Td>
                  <Td className="text-right tabular-nums">
                    {row.suppressed ? 'Too few tables' : fmtPct(row.withinTargetPct)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      {/* Section 2: Kitchen prep speed */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Kitchen prep speed</h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Time from line added to final serve, judged against each station&apos;s own SLA. Payment-cleared lines are excluded.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">Served lines</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{report.kitchen.servedLineCount}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">Median prep</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtMinutes(report.kitchen.medianMinutes)}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">P90 prep</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtMinutes(report.kitchen.p90Minutes)}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">First serve median</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtMinutes(report.kitchen.firstServeMedianMinutes)}</div>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="text-xs font-medium text-neutral-500">On time</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtPct(report.kitchen.onTimePct)}</div>
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-base font-medium">By kitchen station</h3>
          {stationRows.length === 0 ? (
            <EmptyNote>No served kitchen lines in this date range.</EmptyNote>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Station</Th>
                  {showStoreCol && <Th>Store</Th>}
                  <Th numeric>SLA</Th>
                  <Th numeric>Served</Th>
                  <Th numeric>Median</Th>
                  <Th numeric>P90</Th>
                  <Th numeric>First serve</Th>
                  <Th numeric>On time</Th>
                  <Th numeric>Late</Th>
                </tr>
              </thead>
              <tbody>
                {stationRows.map((row) => (
                  <tr key={row.stationId}>
                    <Td>{row.name}</Td>
                    {showStoreCol && <Td>{row.storeName}</Td>}
                    <NumTd>{row.slaMinutes !== null ? `${row.slaMinutes} min` : '—'}</NumTd>
                    <NumTd>{row.servedLineCount}</NumTd>
                    <NumTd>{fmtMinutes(row.medianMinutes)}</NumTd>
                    <NumTd>{fmtMinutes(row.p90Minutes)}</NumTd>
                    <NumTd>{fmtMinutes(row.firstServeMedianMinutes)}</NumTd>
                    <NumTd>{fmtPct(row.onTimePct)}</NumTd>
                    <NumTd>{row.lateCount}</NumTd>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </div>

        <div>
          <h3 className="mb-1 text-base font-medium">Marked served by</h3>
          <p className="mb-2 text-xs text-neutral-500">
            Tracks who tapped Serve on the kitchen screen, not necessarily who cooked the item.
          </p>
          {markedServedRows.length === 0 ? (
            <EmptyNote>No served kitchen lines in this date range.</EmptyNote>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Marked served by</Th>
                  <Th numeric>Served</Th>
                  <Th numeric>Median</Th>
                  <Th numeric>P90</Th>
                  <Th numeric>First serve</Th>
                  <Th numeric>On time</Th>
                  <Th numeric>Late</Th>
                </tr>
              </thead>
              <tbody>
                {markedServedRows.map((row) => (
                  <tr key={row.personId}>
                    <Td>{row.name}</Td>
                    <NumTd>{row.servedLineCount}</NumTd>
                    <NumTd>{fmtMinutes(row.medianMinutes)}</NumTd>
                    <NumTd>{fmtMinutes(row.p90Minutes)}</NumTd>
                    <NumTd>{fmtMinutes(row.firstServeMedianMinutes)}</NumTd>
                    <NumTd>{fmtPct(row.onTimePct)}</NumTd>
                    <NumTd>{row.lateCount}</NumTd>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </div>
      </section>

      <footer className="border-t border-neutral-200 pt-3 text-xs text-neutral-500 dark:border-neutral-800">
        Exclusions — guest confirmation: {report.guest.voidedExcluded} voided, {report.guest.clockSkewExcluded} clock skew.
        Kitchen prep: {report.kitchen.paidClearedExcluded} payment-cleared, {report.kitchen.cancelledExcluded} cancelled,{' '}
        {report.kitchen.clockSkewExcluded} clock skew.
      </footer>
    </Page>
  );
}
