import { can } from '@shareat/auth';
import { posBridgeRepo, salesDaysRepo } from '@shareat/db';
import { loadSchedulerStatus } from '../../components/scheduler-status';
import { salesDayStatus, type StoreStatus } from './status';
import { formatMoney, money } from '@shareat/core/money';
import { addDays, formatBusinessDayLong, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { receiptCheckLine } from './receipt-check';
import { storeListScope } from '@/lib/store-scope';
import { withOrgPrincipal } from '../expenses/lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { Badge, Banner, Input, LinkRow, RowLink, Select, EmptyState, Table, Th, Td, NumTd } from '@/components/ui';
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
  // and up, never staff), and only at the stores they hold. T-771 S3: the store is the top bar's (`?store=` wins for one load); a store the viewer does not hold is refused.
  const scope = await storeListScope('/sales-days', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores } = scope;
  const orgId = actor.orgId;

  // "All stores" for a multi-store person means all of THEIR stores (storeIds below), never the org's.
  const storeId = scope.storeId;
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
  // The New sales day link is for a viewer who can submit at the store shown (or, under all their stores, at any of them).
  const canSubmitHere = storeId ? submitStoreIds.includes(storeId) : submitStoreIds.length > 0;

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

  const importHealth =
    submitStoreIds.length > 0
      ? await loadSchedulerStatus({
          orgId,
          job: 'pos_day_import',
          label: 'Morning POS import',
          cadence: 'daily',
          meanwhile: 'Until it is switched on, press New sales day to enter each day yourself.',
          visibleSubjectIds: submitStoreIds,
        })
      : null;

  // T-802: the status card's lines, for the picked store or all of the viewer's. The import's figures are only for stores the viewer submits at.
  // The oldest day is read across all dates (the list above opens on this month): the last page of the unverified days, newest first, ends on it.
  const storeStatuses = await withOrgPrincipal(orgId, async (tx) => {
    const out: StoreStatus[] = [];
    for (const s of stores.filter((x) => !storeId || x.id === storeId)) {
      const submits = submitStoreIds.includes(s.id);
      const notices = (importHealth?.notices ?? []).filter((n) => submits && n.subjectId === s.id);
      const closed = notices.flatMap((n) => n.dates ?? []).sort();
      const entered = closed.length > 0 ? await salesDaysRepo.datesWithAnyDay(tx, orgId, s.id, closed[0]!, closed[closed.length - 1]!) : new Set<string>();
      const unverifiedDays = await salesDaysRepo.listSalesDaysPage(tx, { orgId, storeId: s.id, unverified: true, page: Number.MAX_SAFE_INTEGER });
      const oldest = unverifiedDays.rows.at(-1);
      out.push({
        id: s.id,
        name: s.name,
        toVerify: submits ? await salesDaysRepo.countUnverifiedFeedDays(tx, orgId, s.id) : 0,
        oldest: oldest ? { id: oldest.id, date: oldest.businessDate } : undefined,
        noSales: [...new Set(closed)].filter((d) => !entered.has(d)),
        // The run's own backlog sentence is not repeated: the live count says it. A run from before dates were saved keeps its sentence.
        notes: notices.filter((n) => !n.dates && !/imported days are waiting for submit and verify\.$/.test(n.reason)).map((n) => n.reason),
      });
    }
    return out;
  });
  const card = salesDayStatus({
    stores: storeStatuses,
    onePicked: Boolean(storeId),
    importLine: importHealth?.line ?? null,
    importShort: importHealth?.short ?? null,
    carry: carry.toString(),
  });

  return (
    <Page density="table">
      <PageHeader title="Sales days" status={card} description={<>
            A day&apos;s selling, per store. <strong>Verifying a day is what counts its revenue.</strong>{' '}
            An unverified day posts nothing.
          </>} actions={
        canSubmitHere ? (
          <a
            href={`/sales-days/new?${carry.toString()}`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
          >
            New sales day
          </a>
        ) : undefined
      } />

      {importHealth?.banner}

      {receiptNote && (
        <Banner tone="warning">{receiptNote}</Banner>
      )}

      <FilterRow action="/sales-days" submitLabel="Apply">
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
      </FilterRow>

      {days.length === 0 ? (
        <EmptyState size="sm" illustration="magnifier" title="No sales days match this filter." />
      ) : (
        <Table className="min-w-[720px]">
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Store</Th>
              <Th numeric>Total</Th>
              <Th numeric>Cash</Th>
              <Th numeric>Online</Th>
              <Th>Source</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <LinkRow key={d.id}>
                <Td className="font-mono">
                  <RowLink href={`/sales-days/${d.id}?${carry.toString()}`}>
                    {formatBusinessDayLong(d.businessDate)}
                  </RowLink>
                </Td>
                <Td>{storeById.get(d.storeId)?.code ?? d.storeId}</Td>
                <NumTd>{formatMoney(money(d.totalSales))}</NumTd>
                <NumTd>{formatMoney(money(d.cashCollected))}</NumTd>
                <NumTd>{formatMoney(money(d.onlineCollected))}</NumTd>
                {/* Provenance: a pulled figure and a typed one are not equally trustworthy. */}
                <Td className="text-xs text-neutral-500 dark:text-neutral-400">
                  {d.source === 'legacy_typed' ? 'Typed' : 'POS'}
                </Td>
                <Td>
                  <Badge status={d.status} />
                </Td>
              </LinkRow>
            ))}
          </tbody>
        </Table>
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
