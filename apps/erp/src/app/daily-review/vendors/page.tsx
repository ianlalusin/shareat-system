import Link from 'next/link';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { CheckedForm } from '@/components/forms';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';
import { ADDED_VENDOR_REVIEW_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, Button, DialogActions, EmptyState, Field, FlashBanner, FormGrid, Input, LinkRow, RowAction, RowLink, Select, Table, Td, Th } from '@/components/ui';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { reviewAddedVendorAction } from './actions';
import { addedVendorsFor, holdsVendorReviewStore, pickRange } from './lib';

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
  if (!(await holdsVendorReviewStore(actor))) return <StoreNotAvailable />;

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

      <form method="GET" action="/daily-review/vendors" className="rounded-lg border border-surface-border bg-surface p-4 text-sm">
        <FormGrid>
          <Field label="From" width="date">
            <Input type="date" name="from" defaultValue={range.from} className="w-full" />
          </Field>
          <Field label="To" width="date">
            <Input type="date" name="to" defaultValue={range.to} className="w-full" />
          </Field>
          <Field label="Show" size="S">
            <Select name="status" defaultValue={status} className="w-full">
              <option value="unreviewed">Not reviewed yet</option>
              <option value="reviewed">Reviewed</option>
              <option value="all">All</option>
            </Select>
          </Field>
        </FormGrid>
        <DialogActions>
          <Button type="submit" variant="primary">
            Show
          </Button>
        </DialogActions>
      </form>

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
                  <Badge tone={r.type === 'supplier' ? 'info' : 'progress'} label={r.type === 'supplier' ? 'Supplier' : 'Customer'} />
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
                        <CheckedForm rules={ADDED_VENDOR_REVIEW_RULES} action={reviewAddedVendorAction} className="flex flex-wrap items-end gap-2" /* form-grid-ok: a one-line note + button inside a table row, not a page form */>
                          <input type="hidden" name="type" value={r.type} />
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="from" value={range.from} />
                          <input type="hidden" name="to" value={range.to} />
                          <input type="hidden" name="status" value={status} />
                          <Field label="Note" rule={ADDED_VENDOR_REVIEW_RULES.note}>
                            <Input {...nativeAttrs(ADDED_VENDOR_REVIEW_RULES.note)} placeholder="Optional" />
                          </Field>
                          <SubmitButton variant="secondary">Mark seen</SubmitButton>
                        </CheckedForm>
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