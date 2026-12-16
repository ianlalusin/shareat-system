import { requirePageAccess } from '@/lib/page-access';
import { viewingStoreId } from '@/lib/viewing-store';
import { Page } from '@/components/shell/Page';
import { Banner, Button, Checkbox, EmptyState, Field, FormGrid, Input, NumTd, Select, Table, Td, Th } from '@/components/ui';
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
  const { actor, refusal } = await requirePageAccess('/settings/customer-app/feedback');
  if (refusal) return refusal;
  const stores = await heldCustomerAppStores(actor);
  const description = 'What diners sent from their phones: the stars, the comment and the name they gave.';
  if (stores.length === 0) {
    return (
      <Page density="table" title="Diner feedback" description={description}>
        <EmptyState illustration="magnifier" title="No stores to show" body="You do not manage the customer app at any store." />
      </Page>
    );
  }
  const viewing = await viewingStoreId(undefined, stores);
  const f = filterOf(sp, stores, viewing);
  const report = await loadReport(actor, f);
  return (
    <Page density="table" title="Diner feedback" description={description}>
      <form method="get" className="space-y-4 rounded-lg border border-surface-border p-4" aria-label="Filter feedback">
        <FormGrid>
          <Field size="M" label="Store">
            <Select name="store" defaultValue={f.store} className="w-full" aria-label="Store">
              <option value="all">All my stores</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field size="S" label="From">
            <Input name="from" type="date" defaultValue={f.from} />
          </Field>
          <Field size="S" label="To">
            <Input name="to" type="date" defaultValue={f.to} />
          </Field>
        </FormGrid>
        <fieldset className="flex flex-wrap items-center gap-x-4">
          <legend className="text-sm text-muted">Stars</legend>
          {[5, 4, 3, 2, 1].map((n) => (
            <Checkbox key={n} name="stars" value={String(n)} defaultChecked={f.stars.includes(n)} label={`${n} ${n === 1 ? 'star' : 'stars'}`} />
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit">Show feedback</Button>
          <a href={`/settings/customer-app/feedback/export?${queryOf(f)}`} className="inline-flex min-h-11 items-center underline">
            Download CSV
          </a>
        </div>
      </form>

      <section data-feedback-summary className="space-y-2 rounded-lg border border-surface-border p-4">
        <h2 className="font-medium">
          {report.total} {report.total === 1 ? 'feedback' : 'feedbacks'}
          {report.average === null ? '' : `, average ${report.average.toFixed(2)} stars`}
        </h2>
        <dl className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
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
        <p className="text-sm text-muted">No feedback matches this filter.</p>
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
