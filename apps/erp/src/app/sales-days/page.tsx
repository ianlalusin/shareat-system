import { can } from '@shareat/auth';
import { posBridgeRepo, salesDaysRepo } from '@shareat/db';
import { SchedulerStatus } from '../../components/scheduler-status';
import { formatMoney, money } from '@shareat/core/money';
import { addDays, formatBusinessDayLong, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { receiptCheckLine } from './receipt-check';
import { reportScope } from '../reports/lib';
import { withOrgPrincipal } from '../expenses/lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, Banner, Button, Input, LinkRow, RowLink, Select } from '@/components/ui';
import { ListPager } from '@/components/ListPager';
import { listHref, monthRange, openWorkRange, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Sales days — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  status?: string;
  /** T-737: the page (50 a page) and the date range (default: this month). */
  page?: string;
  from?: string;
  to?: string;
}

export default async function SalesDaysPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;

  // ⭐ The org comes from the SESSION, not the URL. A person cannot browse another org's sales
  // days by editing a query string, and RLS refuses them underneath even if they try.
  // DEF-809: the list shows every day's totals, cash and online money, so it is for people who may submit a sales day (managers
  // and up, never staff), and only at the stores they hold. `reportScope` refuses otherwise and drops a forged ?store=.
  const scope = await reportScope('/sales-days', 'submit_sales_day', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores } = scope;
  const orgId = actor.orgId;

  // "All stores" for a multi-store person means all of THEIR stores (storeIds below), never the org's.
  const storeId = sp.store && stores.some((s) => s.id === sp.store) ? sp.store : undefined;
  const viewerStoreIds = stores.map((s) => s.id);
  const status =
    sp.status === 'open' || sp.status === 'submitted' || sp.status === 'verified' || sp.status === 'voided'
      ? sp.status
      : undefined;

  // T-507: the "Waiting for verification" filter is open + submitted, the days that have recognised nothing yet.
  const unverified = sp.status === 'unverified';

  // T-737 S3: paged in SQL, 50 a page. Opens on this month. A status filter ("waiting for verification", ...) is looking for work, so it ignores the
  // default month (the form pre-fills it, so a range that is still exactly the month counts as untouched); a range the person typed is kept.
  const month = monthRange(toBusinessDate());
  const lp = readListParams(sp, [], month);
  const statusFiltered = Boolean(status) || unverified;
  const { from, to } = openWorkRange(lp, month, statusFiltered);
  const paged = await withOrgPrincipal(orgId, (tx) =>
    salesDaysRepo.listSalesDaysPage(tx, { orgId, storeId, storeIds: viewerStoreIds, status, unverified, from, to, page: lp.page }),
  );
  const days = paged.rows;
  // T-396 S2: the morning POS import's health, only for a person who may submit a sales day, and each line only at the
  // stores they may submit for.
  const submitStoreIds = await withOrgPrincipal(orgId, async (tx) => {
    const ok: string[] = [];
    for (const s of stores) if (await can(tx, actor, 'submit_sales_day', { storeId: s.id })) ok.push(s.id);
    return ok;
  });
  const storeById = new Map(stores.map((s) => [s.id, s]));

  // T-472 S3: the nightly receipt bridge's one-line note, only for stores this person may submit for, last 14 days.
  const mismatches = await withOrgPrincipal(orgId, (tx) =>
    posBridgeRepo.recentMismatches(tx, orgId, addDays(parseBusinessDate(toBusinessDate()), -14)),
  );
  const receiptNote = receiptCheckLine(
    mismatches.filter((m) => submitStoreIds.includes(m.storeId) && (!storeId || m.storeId === storeId)),
    (id) => storeById.get(id)?.name ?? 'A store',
  );

  const carry = new URLSearchParams();
  if (storeId) carry.set('store', storeId);

  // ⭐ The create-block, surfaced BEFORE the user tries. Unrecognised revenue is the thing the
  // rule exists to prevent, so the screen should say which day is holding everything up rather
  // than waiting for a refusal on the next form.
  // T-737: read across all dates (the list above opens on this month): the last page of the unverified days, newest first, ends on the oldest.
  const unverifiedDays = await withOrgPrincipal(orgId, (tx) =>
    salesDaysRepo.listSalesDaysPage(tx, { orgId, storeId, storeIds: viewerStoreIds, unverified: true, page: Number.MAX_SAFE_INTEGER }),
  );
  const oldestUnverified = unverifiedDays.rows.at(-1);

  return (
    <Page density="table">
      <PageHeader title="Sales days" description={<>
            A day&apos;s selling, per store. <strong>Verifying a day is what counts its revenue.</strong>{' '}
            An unverified day posts nothing.
          </>} actions={
        <a
          href={`/sales-days/new?${carry.toString()}`}
          className="inline-flex min-h-11 shrink-0 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
        >
          New sales day
        </a>
      } />

      {submitStoreIds.length > 0 && (
        <SchedulerStatus
          orgId={orgId}
          job="pos_day_import"
          label="Morning POS import"
          cadence="daily"
          meanwhile="Until it is switched on, press New sales day to enter each day yourself."
          visibleSubjectIds={submitStoreIds}
        />
      )}

      {receiptNote && (
        <Banner tone="warning">{receiptNote}</Banner>
      )}

      {oldestUnverified && (
        <Banner tone="warning">
          <strong className="font-medium">{formatBusinessDayLong(oldestUnverified.businessDate)}</strong> is still{' '}
          {oldestUnverified.status} and its revenue is not counted yet.{' '}
          <a href={`/sales-days/${oldestUnverified.id}?${carry.toString()}`} className="underline hover:no-underline">
            Verify it
          </a>
          . A newer day cannot be created for that store until it is done (admins excepted).
        </Banner>
      )}

      <form
        method="GET"
        action="/sales-days"
        className="flex flex-wrap items-end gap-4 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900"
      >
        <Picker
          name="store"
          label="Store"
          value={storeId ?? ''}
          options={[{ v: '', t: 'All stores' }, ...stores.map((s) => ({ v: s.id, t: `${s.name} (${s.code})` }))]}
        />
        <Picker
          name="status"
          label="Status"
          value={unverified ? 'unverified' : (status ?? '')}
          options={[
            { v: '', t: 'All' },
            { v: 'unverified', t: 'Waiting for verification' },
            { v: 'open', t: 'Open' },
            { v: 'submitted', t: 'Submitted' },
            { v: 'verified', t: 'Verified' },
            { v: 'voided', t: 'Voided' },
          ]}
        />
        <Picker name="from" label="From" value={from ?? ''} options={[]} date />
        <Picker name="to" label="To" value={to ?? ''} options={[]} date />
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </form>

      {days.length === 0 ? (
        <div className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
          No sales days match this filter.
        </div>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 font-medium">Store</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 text-right font-medium">Cash</th>
                <th className="px-4 py-2 text-right font-medium">Online</th>
                <th className="px-4 py-2 font-medium">Source</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <LinkRow key={d.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                  <td className="px-4 py-2 font-mono">
                    <RowLink href={`/sales-days/${d.id}?${carry.toString()}`}>
                      {formatBusinessDayLong(d.businessDate)}
                    </RowLink>
                  </td>
                  <td className="px-4 py-2">{storeById.get(d.storeId)?.code ?? d.storeId}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMoney(money(d.totalSales))}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMoney(money(d.cashCollected))}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMoney(money(d.onlineCollected))}</td>
                  {/* Provenance: a pulled figure and a typed one are not equally trustworthy. */}
                  <td className="px-4 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                    {d.source === 'legacy_typed' ? 'Typed' : 'POS'}
                  </td>
                  <td className="px-4 py-2">
                    <Badge status={d.status} />
                  </td>
                </LinkRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ListPager
        label="Sales days"
        page={paged.page}
        pageSize={paged.pageSize}
        total={paged.total}
        hrefFor={(p) => listHref('/sales-days', { store: storeId, status: unverified ? 'unverified' : status, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])}
      />

      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        Today is {formatBusinessDayLong(toBusinessDate())}.
      </p>
    </Page>
  );
}

function Picker({
  name,
  label,
  value,
  options,
  date,
}: {
  name: string;
  label: string;
  value: string;
  options: { v: string; t: string }[];
  /** A date box instead of a list. */
  date?: boolean;
}) {
  if (date) {
    return (
      <label className="flex flex-col gap-2">
        <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</span>
        <Input type="date" name={name} defaultValue={value} />
      </label>
    );
  }
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</span>
      <Select name={name} defaultValue={value}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.t}
          </option>
        ))}
      </Select>
    </label>
  );
}
