import { listVoucherBatches, voucherIssueOptions, voucherMonthSummary } from '@shareat/domain';
import type { vouchersRepo } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Button, DataTable, Field, FlashBanner, FormGrid, Input, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../expenses/lib';
import { IssueForm } from './IssueForm';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, lookupRange, monthRange, rangeInstants, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Vouchers - Shareat System' };
export const dynamic = 'force-dynamic';

const REASON = { promo: 'Promo', complaint: 'Complaint' } as const;

/**
 * `/vouchers` (T-729 S3): one-time vouchers for ONE free single menu item, given as a promo or to settle a complaint. The batches and what became of them, a button to issue
 * more, and the month's cost. The food cost of a used voucher is booked to Marketing, not to sales (bible row 554).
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
  const { batchPage, options, summary } = await withActorPrincipal(actor.orgId, actor.personId, async (tx) => ({
    batchPage: await listVoucherBatches(tx, actor, { page: lp.page, ...(lp.q ? { q: lp.q } : {}), ...(fromAt ? { fromAt } : {}), ...(toAt ? { toAt } : {}) }),
    options: await voucherIssueOptions(tx, actor),
    summary: await voucherMonthSummary(tx, actor, month),
  }));

  const batches = batchPage.rows;
  const columns: DataColumn<vouchersRepo.BatchSummary>[] = [
    {
      key: 'name',
      header: 'Batch',
      cell: (b) => (
        <a className={NAV_LINK} href={`/vouchers/${b.id}`}>
          {b.name}
        </a>
      ),
      sortValue: (b) => b.name,
    },
    { key: 'reason', header: 'Why', filter: 'values', cell: (b) => REASON[b.reason], filterValue: (b) => REASON[b.reason] },
    { key: 'item', header: 'Free item', cell: (b) => b.itemName, sortValue: (b) => b.itemName },
    { key: 'issued', header: 'Issued', numeric: true, cell: (b) => String(b.issued), sortValue: (b) => b.issued },
    { key: 'used', header: 'Used', numeric: true, cell: (b) => String(b.used), sortValue: (b) => b.used },
    { key: 'expired', header: 'Expired', numeric: true, cell: (b) => String(b.expired), sortValue: (b) => b.expired },
    { key: 'cancelled', header: 'Cancelled', numeric: true, cell: (b) => String(b.cancelled), sortValue: (b) => b.cancelled },
    { key: 'cost', header: 'Food cost', numeric: true, cell: (b) => peso(b.foodCost), sortValue: (b) => Number(b.foodCost) },
    { key: 'ends', header: 'Last day', cell: (b) => toBusinessDate(new Date(b.expiresAt)), sortValue: (b) => new Date(b.expiresAt).getTime() },
  ];
  const summaryColumns: DataColumn<vouchersRepo.MonthSummaryRow>[] = [
    { key: 'store', header: 'Store', cell: (r) => r.storeName, sortValue: (r) => r.storeName },
    { key: 'reason', header: 'Why', filter: 'values', cell: (r) => REASON[r.reason], filterValue: (r) => REASON[r.reason] },
    { key: 'used', header: 'Vouchers used', numeric: true, cell: (r) => String(r.used), sortValue: (r) => r.used },
    { key: 'cost', header: 'Food cost', numeric: true, cell: (r) => peso(r.foodCost), sortValue: (r) => Number(r.foodCost) },
  ];

  return (
    <Page density="table">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Vouchers</h1>
          <PageDescription>
            One-time codes that give one free menu item, for a promo or to make up for a complaint. Each code works once. The cashier types it on the bill; the item goes through at ₱0 and what it cost to make is booked as marketing.
          </PageDescription>
        </div>
        <IssueForm items={options.items} stores={options.stores} today={today} />
      </div>

      <FlashBanner flash={sp} />

      <FilterRow>
        <ListRangeFields from={lp.from} to={lp.to} q={lp.q} lookupLabel="Batch name" />
      </FilterRow>
      <DataTable label="Voucher batches" columns={columns} rows={batches} rowKey={(b) => b.id} emptyWords={lp.q ? 'No voucher batches match that name.' : lp.from || lp.to ? 'No voucher batches in this date range.' : 'No vouchers issued yet. Use Issue vouchers.'} noun="batches" pagePrefix="vb" />

      <ListPager label="Voucher batches" page={batchPage.page} pageSize={batchPage.pageSize} total={batchPage.total} hrefFor={(p) => listHref('/vouchers', { month: sp.month, q: lp.q, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />

      <section className="space-y-4" data-voucher-month>
        <h2 className="text-lg font-medium">Used in a month</h2>
        <form method="get" className="space-y-4">
          <FormGrid>
            <Field label="Month" width="short">
              <Input name="month" type="month" defaultValue={month} />
            </Field>
          </FormGrid>
          <Button type="submit" variant="secondary" icon={null}>
            Show month
          </Button>
        </form>
        <DataTable label={`Vouchers used in ${month}`} columns={summaryColumns} rows={summary} rowKey={(r) => `${r.reason}:${r.storeId}`} emptyWords="No voucher was used in this month." noun="rows" pagePrefix="vm" />
      </section>
    </Page>
  );
}
