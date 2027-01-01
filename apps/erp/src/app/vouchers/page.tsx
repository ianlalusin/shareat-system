import { listVoucherBatches, listVoucherTermsTemplates, voucherIssueOptions, voucherMonthSummary } from '@shareat/domain';
import type { vouchersRepo } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { DataTable, FlashBanner, Input, SignalTip, type DataColumn } from '@/components/ui';
import { withActorPrincipal } from '../expenses/lib';
import { IssueForm } from './IssueForm';
import { TemplatesWindow } from './TemplatesWindow';
import { batchGives } from './words';
import { NameLink } from '../inventory/ui';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, lookupRange, monthRange, rangeInstants, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Vouchers - Shareat System' };
export const dynamic = 'force-dynamic';

const REASON = { promo: 'Promo', complaint: 'Complaint' } as const;

/**
 * `/vouchers` (T-729 S3, T-801): one-time vouchers for free items, a percent off or pesos off, given as a promo or to settle a complaint. The batches and what became of them,
 * buttons to issue more and to keep the terms templates, and the month. A free item's food cost is booked to Marketing; what a money voucher takes off is a discount.
 */
export default async function VouchersPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; month?: string; from?: string; to?: string; q?: string; page?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/vouchers');
  if (refusal) return refusal;
  const today = toBusinessDate();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? '') ? (sp.month as string) : today.slice(0, 7);

  // T-737 S4: batches open on this month (the day they were issued), 50 a page, found by name from any month when the box is used.
  const listMonth = monthRange(today);
  const lp = readListParams(sp, [], listMonth);
  const range = lookupRange(lp, listMonth);
  const { fromAt, toAt } = rangeInstants(range);
  const { batchPage, options, summary, templates } = await withActorPrincipal(actor.orgId, actor.personId, async (tx) => ({
    batchPage: await listVoucherBatches(tx, actor, { page: lp.page, ...(lp.q ? { q: lp.q } : {}), ...(fromAt ? { fromAt } : {}), ...(toAt ? { toAt } : {}) }),
    options: await voucherIssueOptions(tx, actor),
    summary: await voucherMonthSummary(tx, actor, month),
    templates: await listVoucherTermsTemplates(tx, actor),
  }));

  const batches = batchPage.rows;
  const columns: DataColumn<vouchersRepo.BatchSummary>[] = [
    {
      key: 'name',
      header: 'Batch',
      cell: (b) => (
        <span className="block md:min-w-24">
          <NameLink href={`/vouchers/${b.id}`}>{b.name}</NameLink>
        </span>
      ),
      sortValue: (b) => b.name,
    },
    { key: 'reason', header: 'Why', filter: 'values', cell: (b) => REASON[b.reason], filterValue: (b) => REASON[b.reason] },
    { key: 'gives', header: 'Gives', cell: (b) => <span className="block md:min-w-28">{batchGives(b)}</span>, sortValue: (b) => batchGives(b) },
    // Used and issued share one column so "Gives" and the batch name have room.
    { key: 'used', header: 'Used', numeric: true, cell: (b) => <span className="whitespace-nowrap">{`${b.used} of ${b.issued}`}</span>, sortValue: (b) => b.used },
    { key: 'expired', header: 'Expired', numeric: true, cell: (b) => String(b.expired), sortValue: (b) => b.expired },
    { key: 'cancelled', header: 'Cancelled', numeric: true, cell: (b) => String(b.cancelled), sortValue: (b) => b.cancelled },
    { key: 'cost', header: 'Food cost', numeric: true, cell: (b) => peso(b.foodCost), sortValue: (b) => Number(b.foodCost) },
    { key: 'off', header: 'Taken off', numeric: true, cell: (b) => peso(b.takenOff), sortValue: (b) => Number(b.takenOff) },
    { key: 'ends', header: 'Last day', cell: (b) => <span className="whitespace-nowrap">{toBusinessDate(new Date(b.expiresAt))}</span>, sortValue: (b) => new Date(b.expiresAt).getTime() },
  ];
  const summaryColumns: DataColumn<vouchersRepo.MonthSummaryRow>[] = [
    { key: 'store', header: 'Store', cell: (r) => r.storeName, sortValue: (r) => r.storeName },
    { key: 'reason', header: 'Why', filter: 'values', cell: (r) => REASON[r.reason], filterValue: (r) => REASON[r.reason] },
    { key: 'used', header: 'Vouchers used', numeric: true, cell: (r) => String(r.used), sortValue: (r) => r.used },
    { key: 'cost', header: 'Food cost', numeric: true, cell: (r) => peso(r.foodCost), sortValue: (r) => Number(r.foodCost) },
    { key: 'off', header: 'Taken off', numeric: true, cell: (r) => peso(r.takenOff), sortValue: (r) => Number(r.takenOff) },
  ];

  return (
    <Page density="table">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center">
            <h1 className="text-2xl font-semibold">Vouchers</h1>
            <SignalTip kind="note" label="Vouchers">Each code works once. The cashier types it on the bill. A free item goes through at ₱0 and what it cost to make is booked as marketing; a percent or peso voucher shows as a discount.</SignalTip>
          </div>
          <PageDescription>
            One-time codes for free items, a percent off or pesos off, for a promo or to make up for a complaint.
          </PageDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TemplatesWindow templates={templates} />
          <IssueForm items={options.items} stores={options.stores} templates={templates} today={today} />
        </div>
      </div>

      <FlashBanner flash={sp} />

      <FilterRow>
        <ListRangeFields from={lp.from} to={lp.to} q={lp.q} lookupLabel="Batch name" />
      </FilterRow>
      <DataTable label="Voucher batches" columns={columns} rows={batches} rowKey={(b) => b.id} emptyWords={lp.q ? 'No voucher batches match that name.' : lp.from || lp.to ? 'No voucher batches in this date range.' : 'No vouchers issued yet. Use Issue.'} noun="batches" pagePrefix="vb" />

      <ListPager label="Voucher batches" page={batchPage.page} pageSize={batchPage.pageSize} total={batchPage.total} hrefFor={(p) => listHref('/vouchers', { month: sp.month, q: lp.q, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />

      <section className="space-y-4" data-voucher-month>
        <h2 className="text-lg font-medium">Used in a month</h2>
        <FilterRow submitLabel="Show month">
          <label className="flex flex-col gap-2 text-sm">
            <span className="text-xs font-medium text-muted">Month</span>
            <Input name="month" type="month" defaultValue={month} />
          </label>
        </FilterRow>
        <DataTable label={`Vouchers used in ${month}`} columns={summaryColumns} rows={summary} rowKey={(r) => `${r.reason}:${r.storeId}`} emptyWords="No voucher was used in this month." noun="rows" pagePrefix="vm" />
      </section>
    </Page>
  );
}
