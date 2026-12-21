import Link from 'next/link';
import { dualRunOverview } from '@shareat/domain';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { reportScope, runReport } from '../lib';
import { EmptyState } from '@/components/reports/EmptyState';
import { Page } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { Button, FlashBanner, LinkRow, RowLink, Select, Table, Td, Th, SignalTip } from '@/components/ui';
import { FAMILY_LABEL, VerdictBadge } from './ui';

export const metadata = { title: 'Dual run — Shareat System' };
export const dynamic = 'force-dynamic';

const FAMILIES = ['policy', 'timing', 'encoder', 'defect', 'scope', 'open'] as const;

interface SearchParams {
  store?: string;
}

/**
 * T-392 S5 - one row per store-week (the current compare report), newest week first. Reading needs
 * `view_financial_reports`; recording a disposition is on the week page and is for administrators only.
 */
export default async function DualRunOverviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await reportScope('/reports/dual-run', 'view_financial_reports', sp.store, { followTopBar: true });
  if ('refusal' in scope) return scope.refusal;
  const storeIds = scope.storeId ? [scope.storeId] : scope.stores.map((s) => s.id);
  const rows = await runReport(scope.actor.orgId, (tx) => dualRunOverview(tx, scope.actor, { storeIds }));

  return (
    <Page density="wide">
      <div>
        <h1 className="flex items-center text-2xl font-semibold">Dual run
          <SignalTip kind="help" label="Dual run">The old system against the new one, one row per store and week. Open a week to see each line, its difference and why.</SignalTip>
        </h1>
      </div>

      <FlashBanner flash={sp} />

      <form method="GET" action="/reports/dual-run" className="flex flex-wrap items-end gap-4 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Store</span>
          <Select name="store" defaultValue={scope.storeId ?? ''}>
            {scope.coversWholeOrg ? <option value="">All stores</option> : null}
            {scope.stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </Select>
        </label>
        <Button type="submit" variant="primary">
          Apply
        </Button>
        {scope.coversWholeOrg ? (
          <Link href="/reports/dual-run/pack" className="inline-flex min-h-11 items-center text-sm underline font-medium">
            Go-live check
          </Link>
        ) : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState message="No compare report yet for this selection." />
      ) : (
        <Table label="Dual run reports">
          <thead>
            <tr>
              <Th>Store and week</Th>
              <Th>Compared</Th>
              <Th>Versions</Th>
              <Th>Lines that differ</Th>
              <Th>Verdict</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const differing = FAMILIES.filter((f) => (r.families[f] ?? 0) > 0);
              return (
                <LinkRow key={r.reportId}>
                  <Td>
                    <RowLink href={`/reports/dual-run/${encodeURIComponent(r.storeCode)}/${r.weekStart}`} className="font-semibold">
                      {r.storeName} · week of {formatBusinessDayLong(r.weekStart)}
                    </RowLink>
                  </Td>
                  <Td className="text-muted">
                    to {formatBusinessDayLong(r.through)} · {r.comparedDays} compared day{r.comparedDays === 1 ? '' : 's'}
                  </Td>
                  <Td className="text-muted">{r.versionCount > 1 ? `${r.versionCount} versions` : ''}</Td>
                  <Td className="text-muted">{differing.length === 0 ? 'none' : differing.map((f) => `${FAMILY_LABEL[f]} ${r.families[f]}`).join(' · ')}</Td>
                  <Td>
                    <VerdictBadge verdict={r.verdict} />
                  </Td>
                </LinkRow>
              );
            })}
          </tbody>
        </Table>
      )}
    </Page>
  );
}
