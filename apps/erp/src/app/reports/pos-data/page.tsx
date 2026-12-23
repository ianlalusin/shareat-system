import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { POS_EXPORT_MAX_DAYS } from '@shareat/domain';
import { reportScope } from '../lib';
import { PickOneStore } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FilterRow } from '@/components/FilterRow';
import { Input } from '@/components/ui';

export const metadata = { title: 'POS data download — Shareat System' };

// See apps/erp/src/app/reports/trial-balance/page.tsx for why this is force-dynamic.
export const dynamic = 'force-dynamic';

/** T-569: the file name people see, in the order the receipt is built. The key is the export route's `table=` value. */
const FILES: { table: string; label: string }[] = [
  { table: 'receipts', label: 'Receipts' },
  { table: 'receipt-lines', label: 'Receipt lines' },
  { table: 'receipt-line-discounts', label: 'Line discounts' },
  { table: 'payments', label: 'Payments' },
  { table: 'day-closes', label: 'Day closes' },
  { table: 'day-close-tenders', label: 'Day close payments' },
  { table: 'table-sessions', label: 'Table sessions' },
  { table: 'device-events', label: 'Device activity' },
];

interface SearchParams {
  store?: string;
  from?: string;
  to?: string;
}

function firstOfMonth(businessDate: string): string {
  return `${businessDate.slice(0, 7)}-01`;
}

export default async function PosDataPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const scope = await reportScope('/reports/pos-data', 'view_financial_reports', sp.store, { followTopBar: true });
  if ('refusal' in scope) return scope.refusal;
  // A download is for ONE store: under "All stores" the page asks for one, it never picks a store for the viewer.
  const storeId = scope.storeId;
  if (!storeId) return <PickOneStore />;
  const today = toBusinessDate();
  const from = sp.from ?? firstOfMonth(today);
  const to = sp.to ?? today;

  return (
    <Page density="wide">
      <div>
        <h1 className="text-2xl font-semibold">POS data download</h1>
        <PageDescription>
          Download every POS record for one store and date range. You get one file per list, and each opens in Excel. Close the day before downloading, so every receipt falls on its own day.
        </PageDescription>
      </div>

      <FilterRow action="/reports/pos-data" submitLabel="Apply">
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" name="from" defaultValue={from} />
        </label>
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" name="to" defaultValue={to} />
        </label>
      </FilterRow>

      {storeId ? (
        <>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {scope.stores.find((s) => s.id === storeId)?.name} · {formatBusinessDayLong(from)} to {formatBusinessDayLong(to)} · at most {POS_EXPORT_MAX_DAYS} days at a time
          </p>
          <ul className="flex flex-wrap gap-4">
            {FILES.map((f) => (
              <li key={f.table}>
                <a
                  href={`/reports/pos-data/export?${new URLSearchParams({ store: storeId, from, to, table: f.table }).toString()}`}
                  className="inline-flex min-h-11 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
                >
                  {f.label}
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">You have no store to download from.</p>
      )}
    </Page>
  );
}
