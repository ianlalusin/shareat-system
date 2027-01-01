import { fillTerms, loadVoucherBatch } from '@shareat/domain';
import type { vouchersRepo } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { Page } from '@/components/shell/Page';
import { Badge, Button, ConfirmDestructive, DataTable, FlashBanner, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../../expenses/lib';
import { cancelBatchAction, cancelVoucherAction } from '../actions';
import { batchGives } from '../words';
import { TermsEditor } from './TermsEditor';

export const dynamic = 'force-dynamic';

const REASON = { promo: 'Promo', complaint: 'Complaint' } as const;

function stateOf(c: vouchersRepo.VoucherListRow): { label: string; tone: 'success' | 'closed' | 'info' | 'warning' } {
  if (c.status === 'used') return { label: 'Used', tone: 'success' };
  if (c.status === 'cancelled') return { label: 'Cancelled', tone: 'closed' };
  return c.expired ? { label: 'Expired', tone: 'warning' } : { label: 'Active', tone: 'info' };
}

/** One batch: its codes and what became of each, cancel, print the cards, download the list. T-729 S3. */
export default async function VoucherBatchPage({ params, searchParams }: { params: Promise<{ batchId: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { batchId } = await params;
  const { actor, refusal } = await requirePageAccess('/vouchers');
  if (refusal) return refusal;
  const { batch, codes, storeNames } = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadVoucherBatch(tx, actor, batchId));
  const openCount = codes.filter((c) => c.status === 'active').length;
  const terms = fillTerms(batch.terms, { expiresAt: new Date(batch.expiresAt), minBill: batch.minBill });

  const columns: DataColumn<vouchersRepo.VoucherListRow>[] = [
    { key: 'code', header: 'Code', cell: (c) => <span className="font-mono tabular-nums">{c.code}</span>, sortValue: (c) => c.code },
    {
      key: 'status',
      header: 'Status',
      filter: 'values',
      cell: (c) => <Badge tone={stateOf(c).tone} label={stateOf(c).label} />,
      filterValue: (c) => stateOf(c).label,
    },
    { key: 'store', header: 'Used at', cell: (c) => c.usedStoreName ?? '', sortValue: (c) => c.usedStoreName ?? '' },
    { key: 'when', header: 'Used on', cell: (c) => (c.usedAt ? toBusinessDate(new Date(c.usedAt)) : ''), sortValue: (c) => (c.usedAt ? new Date(c.usedAt).getTime() : 0) },
    { key: 'by', header: 'Cashier', cell: (c) => c.usedByName ?? '', sortValue: (c) => c.usedByName ?? '' },
    {
      key: 'cancel',
      header: '',
      phoneBare: true,
      sortable: false,
      searchable: false,
      cell: (c) =>
        c.status === 'active' ? (
          <form action={cancelVoucherAction}>
            <input type="hidden" name="batchId" value={batch.id} />
            <input type="hidden" name="voucherId" value={c.id} />
            <ConfirmDestructive tier="confirm" label="Cancel" quiet consequence="Cancel this voucher? It can no longer be used." />
          </form>
        ) : null,
    },
  ];

  return (
    <Page density="table" view="detail" sectioned>
      <div>
        <a className={NAV_LINK} href="/vouchers">
          All vouchers
        </a>
        <h1 className="text-2xl font-semibold">{batch.name}</h1>
        <p className="text-sm text-muted">
          {REASON[batch.reason]} · {batchGives(batch)}
          {batch.minBill ? ` · minimum bill ${peso(batch.minBill)}` : ''} · last day {toBusinessDate(new Date(batch.expiresAt))} · {storeNames === null ? 'all stores' : storeNames.join(', ')} · {batch.issued} issued, {batch.used} used,{' '}
          {batch.expired} expired, {batch.cancelled} cancelled · food cost {peso(batch.foodCost)} · taken off {peso(batch.takenOff)}
        </p>
      </div>

      <FlashBanner flash={sp} />

      <section className="space-y-2" data-voucher-terms>
        <div className="flex flex-wrap items-center gap-4">
          <h2 className="text-lg font-medium">Terms</h2>
          <TermsEditor key={batch.terms ?? ''} batchId={batch.id} terms={batch.terms ?? ''} />
        </div>
        {terms ? <p className="whitespace-pre-line text-sm">{terms}</p> : <p className="text-sm text-muted">No terms.</p>}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <a className={NAV_LINK} href={`/vouchers/${batch.id}/print`}>
          Print the cards
        </a>
        <a className={NAV_LINK} href={`/vouchers/${batch.id}/export`}>
          Download the list (CSV)
        </a>
        {openCount > 0 && (
          <form action={cancelBatchAction}>
            <input type="hidden" name="batchId" value={batch.id} />
            <ConfirmDestructive tier="confirm" label="Cancel all unused" shortLabel="Cancel all" showLabel consequence={`Cancel the ${openCount} unused vouchers of this batch? Used ones stay used.`} />
          </form>
        )}
      </div>
      <DataTable label="Codes" columns={columns} rows={codes} rowKey={(c) => c.id} emptyWords="No codes." noun="codes" pagePrefix="vc" />
    </Page>
  );
}
