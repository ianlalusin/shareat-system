import Link from 'next/link';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';
import { Badge, EmptyState, FlashBanner, Input, LinkRow, RowAction, RowLink, Select, Table, Td, Th } from '@/components/ui';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { reviewAddedVendorAction } from './actions';
import { addedVendorsFor, pickRange } from './lib';

export const metadata = { title: 'Added customers and suppliers — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  from?: string;
  to?: string;
  status?: string;
  ok?: string;
  error?: string;
}

export default async function AddedVendorsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/daily-review/vendors');
  if (refusal) return refusal;

  const range = pickRange(sp.from, sp.to);
  const status = sp.status === 'reviewed' || sp.status === 'all' ? sp.status : 'unreviewed';
  const [all, may] = await Promise.all([addedVendorsFor(actor, range), actionsAllowed(actor, ['daily-review/vendors/actions.ts:reviewAddedVendorAction'])]);
  const rows = all.filter((r) => (status === 'all' ? true : status === 'reviewed' ? r.reviewedAt !== null : r.reviewedAt === null));
  const unreviewed = all.filter((r) => r.reviewedAt === null).length;
  const suppliers = all.filter((r) => r.type === 'supplier').length;

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        title="Added customers and suppliers"
        description="Every customer and supplier added in the range. They are active as soon as they are added; look each one over and mark it reviewed. Reviewing changes nothing about the record."
      />
      <FlashBanner flash={sp} />

      <FilterRow submitLabel="Show">
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-sm text-neutral-600 dark:text-neutral-400">From</span>
          <Input type="date" name="from" defaultValue={range.from} aria-label="From date" />
        </label>
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-sm text-neutral-600 dark:text-neutral-400">To</span>
          <Input type="date" name="to" defaultValue={range.to} aria-label="To date" />
        </label>
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-sm text-neutral-600 dark:text-neutral-400">Show</span>
          <Select name="status" defaultValue={status} aria-label="Review status">
            <option value="unreviewed">Not reviewed yet</option>
            <option value="reviewed">Reviewed</option>
            <option value="all">All</option>
          </Select>
        </label>
      </FilterRow>

      <p className="text-sm text-muted">
        {all.length} added · {unreviewed} not reviewed · {suppliers} {suppliers === 1 ? 'supplier' : 'suppliers'} · {all.length - suppliers} {all.length - suppliers === 1 ? 'customer' : 'customers'}
        {' · '}
        <Link href="/daily-review" className={NAV_LINK}>
          Daily review
        </Link>
      </p>

      {rows.length === 0 ? (
        <EmptyState size="sm" illustration="magnifier" title={status === 'unreviewed' ? 'Nothing waiting for review.' : 'Nothing matches.'} />
      ) : (
        <Table dense card={{ title: 'Name', subtitle: 'Added', keys: ['Type'] }}>
          <caption className="sr-only">Added customers and suppliers</caption>
          <thead>
            <tr>
              <Th>Added</Th>
              <Th>Type</Th>
              <Th>Name</Th>
              <Th>Added by</Th>
              <Th>Review</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <LinkRow key={`${r.type}:${r.id}`}>
                <Td className="whitespace-nowrap tabular-nums">{formatBusinessDateTime(r.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</Td>
                <Td>
                  <Badge tone={r.type === 'supplier' ? 'info' : 'neutral'} label={r.type === 'supplier' ? 'Supplier' : 'Customer'} />
                </Td>
                <Td className="min-w-0 break-words">
                  <RowLink href={r.type === 'supplier' ? `/ap/suppliers/${r.id}` : `/customers/${r.id}`}>{r.name}</RowLink>
                  {r.status !== 'active' ? <Badge tone="closed" label="Inactive" className="ml-2" /> : null}
                </Td>
                <Td>
                  {r.addedBy ?? 'Unknown'}
                  {r.addedByRole ? <span className="block text-xs text-muted">{r.addedByRole}{r.storeName ? ` · ${r.storeName}` : ''}</span> : null}
                </Td>
                <Td>
                  {r.reviewedAt ? (
                    <span className="text-xs text-muted">
                      Reviewed by {r.reviewedBy ?? 'someone'}
                      {r.reviewNote ? `: ${r.reviewNote}` : ''}
                    </span>
                  ) : (
                    <RowAction>
                      <ActionGate allowed={may['daily-review/vendors/actions.ts:reviewAddedVendorAction']}>
                        <form action={reviewAddedVendorAction} className="flex flex-wrap items-end gap-2" /* form-grid-ok: a one-line note + button inside a table row, not a page form */>
                          <input type="hidden" name="type" value={r.type} />
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="from" value={range.from} />
                          <input type="hidden" name="to" value={range.to} />
                          <input type="hidden" name="status" value={status} />
                          <Input name="note" aria-label="Note (optional)" placeholder="Note (optional)" maxLength={500} />
                          <SubmitButton variant="secondary">Reviewed</SubmitButton>
                        </form>
                      </ActionGate>
                    </RowAction>
                  )}
                </Td>
              </LinkRow>
            ))}
          </tbody>
        </Table>
      )}
    </Page>
  );
}