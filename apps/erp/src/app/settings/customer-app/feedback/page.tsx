import { storeListScope } from '@/lib/store-scope';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { Banner, Checkbox, EmptyState, Input, NumTd, Table, Td, Th, EmptyNote } from '@/components/ui';
import { filterOf, heldCustomerAppStores, loadReport, queryOf, type FeedbackQuery } from './lib';

export const metadata = { title: 'Diner feedback — Shareat System' };
export const dynamic = 'force-dynamic';

const time = (d: Date) => d.toLocaleString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });

/**
 * `/settings/customer-app/feedback` - T-731 ruling 5: what diners said, by date range, store and stars, with the average and the count per star, and a CSV of the same rows.
 * Gate: `manage_customer_app` (route-capability, by the `/settings/customer-app` prefix); `listFeedback` authorizes it again for every store asked about.
 */
export default async function DinerFeedbackPage({ searchParams }: { searchParams: Promise<FeedbackQuery> }) {
  const sp = await searchParams;
  // T-764: the top bar's choice (one store, or "All stores") decides which stores' feedback shows; the route gate is inside `storeListScope`, and a store the viewer does not hold is its refusal.
  const scope = await storeListScope('/settings/customer-app/feedback', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor } = scope;
  const stores = await heldCustomerAppStores(actor);
  const description = 'What diners sent from their phones: the stars, the comment and the name they gave.';
  if (stores.length === 0) {
    return (
      <Page density="table" title="Diner feedback" description={description}>
        <EmptyState illustration="store" title="No stores to show" body="You do not manage the customer app at any store." />
      </Page>
    );
  }
  const f = filterOf({ ...sp, store: scope.all ? 'all' : scope.storeId }, stores, undefined);
  const report = await loadReport(actor, f);
  return (
    <Page density="table" title="Diner feedback" description={description}>
      <FilterRow
        ariaLabel="Filter feedback"
        submitLabel="Show feedback"
        trailing={
          <a href={`/settings/customer-app/feedback/export?${queryOf(f)}`} className="inline-flex min-h-11 items-center text-sm underline">
            Download CSV
          </a>
        }
      >
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">From</span>
          <Input name="from" type="date" defaultValue={f.from} />
        </label>
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">To</span>
          <Input name="to" type="date" defaultValue={f.to} />
        </label>
        <fieldset className="flex flex-wrap items-center gap-x-4">
          <legend className="text-xs font-medium text-muted">Stars</legend>
          {[5, 4, 3, 2, 1].map((n) => (
            <Checkbox key={n} name="stars" value={String(n)} defaultChecked={f.stars.includes(n)} label={`${n} ${n === 1 ? 'star' : 'stars'}`} />
          ))}
        </fieldset>
      </FilterRow>

      <section data-feedback-summary className="flex flex-wrap items-baseline gap-x-4 gap-y-2 border-y border-surface-border py-2 text-sm">
        <h2 className="font-semibold">
          {report.total} {report.total === 1 ? 'feedback' : 'feedbacks'}
          {report.average === null ? '' : `, average ${report.average.toFixed(2)} stars`}
        </h2>
        <dl className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
          {report.byStar.map((b) => (
            <div key={b.rating} className="flex gap-2">
              <dt className="text-muted">{b.rating} {b.rating === 1 ? 'star' : 'stars'}</dt>
              <dd className="tabular-nums font-medium">{b.count}</dd>
            </div>
          ))}
        </dl>
      </section>

      {report.truncated ? <Banner tone="info">Showing the newest {report.rows.length}. Narrow the dates or stars to see the rest.</Banner> : null}
      {report.rows.length === 0 ? (
        <EmptyNote>No feedback matches this filter.</EmptyNote>
      ) : (
        <Table label="Diner feedback" card={{ title: 'Table', subtitle: 'Stars', keys: ['Date', 'Store', 'Name', 'Comment'] }}>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Store</Th>
              <Th>Table</Th>
              <Th numeric>Stars</Th>
              <Th>Comment</Th>
              <Th>Name</Th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.id} data-feedback-row>
                <Td className="tabular-nums">{time(r.createdAt)}</Td>
                <Td>{r.storeName}</Td>
                <Td className="font-medium">{r.tableLabel}</Td>
                <NumTd>{r.rating}</NumTd>
                <Td className="max-w-md whitespace-pre-wrap break-words">{r.suggestion ?? 'No comment'}</Td>
                <Td>{r.name ?? 'No name'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Page>
  );
}
