import Link from 'next/link';
import { WASTAGE_REASONS, WASTAGE_REASON_LABEL, wastageReasonLabel } from '@shareat/domain';
import { addDays, formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { storePageScope } from '../../../lib/store-scope';
import { saveUsageDraftAction } from './actions';
import { canOpenFindings, saleStockNotice, usageQueueData, usageScreenData, withOrgPrincipal } from './lib';
import { can } from '@shareat/auth';
import { ActionGate } from '@/components/ActionGate';
import { NewUsageForm } from './NewUsageForm';
import { ACTION_LINK, NAV_LINK } from '@/components/action-link';
import { Page, PageHeader } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { withFlash } from '@/lib/flash';
import { Badge, Banner, DataTable, EmptyState, FlashBanner, FormModal, Input, Tabs } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink, pickTab } from '../ui';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, monthRange, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Usage & wastage — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  date?: string;
  from?: string;
  to?: string;
  page?: string;
  error?: string;
  ok?: string;
}

const KIND_LABEL: Record<string, string> = { usage: 'Usage', wastage: 'Wastage', adjustment: 'Adjustment', opening: 'Opening' };

/** A stored `numeric` for display: no trailing zeros ('10.000' -> '10', '10.500' -> '10.5'). */
function plainQty(q: string): string {
  return q.includes('.') ? q.replace(/0+$/, '').replace(/\.$/, '') : q;
}

/** '0.1000' -> '10%', '0.0250' -> '2.5%'. Exact (decimal string arithmetic, no floats). */
function pctOf(tolerance: string): string {
  const [whole = '0', frac = ''] = tolerance.split('.');
  const padded = frac.padEnd(4, '0');
  const pct = BigInt(whole) * 100n + BigInt(padded.slice(0, 2));
  const rest = padded.slice(2).replace(/0+$/, '');
  return `${pct}${rest ? `.${rest}` : ''}%`;
}

export default async function UsagePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/usage', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Usage &amp; wastage</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  // T-737 S4: the register opens on this month (posted and void by the day used; drafts always show), 50 a page.
  const tab = pickTab(sp.tab, ['all', 'draft', 'posted', 'void'] as const, 'all');
  const lp = readListParams(sp, [], monthRange(toBusinessDate()));
  const [{ locations, departments, items, records }, { canRecordUsage, canRecordWastage }] = await Promise.all([
    usageScreenData(actor.orgId, storeId, {
      page: lp.page,
      ...(tab === 'all' ? {} : { status: tab }),
      ...(lp.from ? { from: lp.from } : {}),
      ...(lp.to ? { to: lp.to } : {}),
    }),
    withOrgPrincipal(actor.orgId, async (tx) => {
      const [usage, wastage] = await Promise.all([
        can(tx, actor, 'record_stock_movement', { storeId }),
        can(tx, actor, 'record_wastage', { storeId }),
      ]);
      return { canRecordUsage: usage, canRecordWastage: wastage };
    }),
  ]);
  // The band table is for one business date: the one asked for, else yesterday (the day a manager is expected to have posted).
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : addDays(toBusinessDate(), -1);
  const queue = canRecordUsage ? await usageQueueData(actor.orgId, actor, storeId, date) : null;
  // T-673 S1: a store that counts each sale live takes stock off at the sale; say so, so nobody waits for a daily figure.
  const perSale = await saleStockNotice(actor, storeId);
  const findingsOpen = perSale && (await canOpenFindings(actor, storeId));

  const shownRecords = records.rows;
  const draftCount = records.counts.draft;
  const dateParam: Record<string, string> = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? { date: sp.date } : {};

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Usage &amp; wastage"
        description={<>
            A floor worker records what was consumed or spoiled; a manager posts it. Posting is the
            only step that moves stock and hits the books.
          </>}
        actions={
          /* T-448: the new-record form opens from a button. */
          locations.length > 0 && (canRecordUsage || canRecordWastage) ? (

            <FormModal trigger="+ New record" title="New record" size="lg">
              <NewUsageForm
                action={saveUsageDraftAction}
                storeId={storeId}
                tab={tab}
                checkDate={sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : ''}
                locations={locations}
                departments={departments}
                items={items}
                reasons={WASTAGE_REASONS.map((value) => ({ value, label: WASTAGE_REASON_LABEL[value] }))}
                today={toBusinessDate()}
                canRecordUsage={canRecordUsage}
                canRecordWastage={canRecordWastage}
              />
            </FormModal>
          ) : undefined
        }
      />
      <LinkRowBar>
        <Link data-screen-return href={`/inventory?store=${storeId}`} className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>
      {perSale && (
        <Banner
          tone="info"
          detail="Paid à la carte and add-on items take their stock off the moment they are paid, so there is nothing to pull at the end of the day and nothing to wait for. This applies to stores that sell on the new POS, when the Lower stock at each sale setting is On."
        >
          This store lowers stock at each sale.
          {findingsOpen ? (
            <>
              {' '}
              <Link href={`/findings?store=${storeId}&only=saleStock`} className={NAV_LINK}>
                See sales that sold more than the stock
              </Link>
            </>
          ) : null}
        </Banner>
      )}

      <FlashBanner flash={sp} />

      {locations.length === 0 ? (
        <Banner tone="warning">
          This store has no active operating room yet — a usage can only be recorded from one. Add
          one under{' '}
          <Link href={`/inventory/locations?store=${storeId}`} className={NAV_LINK}>
            Locations
          </Link>
          .
        </Banner>
      ) : null}

      {queue && (
        <>
          <FilterRow>
            <input type="hidden" name="store" value={storeId} />
            <input type="hidden" name="tab" value={tab} />
            <label className="text-sm">
              <span className="block text-neutral-600 dark:text-neutral-400">Check date</span>
              <Input type="date" name="date" defaultValue={date} />
            </label>
          </FilterRow>

          {/* T-401 S6: the check. Per item the POS plan covers on that day: what the plan expects, what staff recorded, inside or outside the band. */}
          <section className="space-y-2">
        <h2 className="text-lg font-medium">Usage check for {formatBusinessDayLong(date)}</h2>
        <DataTable
          label="Usage check"
          rows={queue.variances}
          rowKey={(v) => v.itemId}
          emptyWords="Nothing to check for this date: no POS plan covers an item that day."
          columns={[
            { key: 'item', sortable: false, header: 'Item', cell: (v) => v.itemName },
            { key: 'expected', sortable: false, header: 'Expected', numeric: true, cell: (v) => plainQty(v.expected) },
            { key: 'recorded', sortable: false, header: 'Recorded', numeric: true, cell: (v) => plainQty(v.actual) },
            { key: 'cooked', sortable: false, header: 'Used in cooking', numeric: true, cell: (v) => (v.cooked && plainQty(v.cooked) !== '0' ? plainQty(v.cooked) : '') },
            {
              key: 'check',
              sortable: false,
              header: 'Check',
              phoneRight: true,
              cell: (v) => (
                <span className={v.withinBand ? 'text-success' : 'text-danger'}>
                  {v.withinBand ? `Within ${pctOf(v.tolerance)}` : `Outside ${pctOf(v.tolerance)}`}
                  {!v.withinBand && plainQty(v.actual) === '0' ? ' (nothing recorded yet)' : ''}
                </span>
              ),
            },
          ]}
        />
      </section>

      {/* T-419: display only. Cooking from a recipe took these out of stock when it was posted; they are not recorded or posted from here. */}
      <section className="space-y-2">
        <h2 className="text-lg font-medium">Used in cooking on {formatBusinessDayLong(date)}</h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Taken from stock when the cooking was posted. Drafts have not taken anything yet.
        </p>
        <DataTable
          label="Used in cooking"
          rows={queue.cooked}
          rowKey={(c) => `${c.recordId}-${c.itemId}-${queue.cooked.indexOf(c)}`}
          emptyWords="No cooking from a recipe was recorded for this date."
          columns={[
            { key: 'item', sortable: false, header: 'Item', cell: (c) => c.itemName },
            { key: 'status', sortable: false, header: 'Status', phoneRight: true, cell: (c) => (c.isDraft ? <span className="text-xs text-warning-ink">Draft — not posted yet</span> : 'Posted') },
            { key: 'qty', sortable: false, header: 'Quantity', numeric: true, cell: (c) => <span className={c.isDraft ? 'text-muted' : ''}>{plainQty(c.quantity)} {c.unit}</span> },
            { key: 'from', sortable: false, header: 'From', cell: (c) => <NameLink href={`/inventory/production/${c.recordId}`}>Recipe: {c.recipeName}</NameLink> },
          ]}
        />
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-medium">Drafts waiting for a manager</h2>
        <DataTable
          label="Usage drafts"
          rows={queue.drafts}
          rowKey={(d) => d.id}
          emptyWords="No usage drafts are waiting."
          columns={[
            { key: 'date', sortable: false, header: 'Date', cell: (d) => <NameLink href={`/inventory/usage/${d.id}`}>{formatBusinessDayLong(d.usedOn)}</NameLink> },
            {
              key: 'status',
              header: 'Status',
              phoneRight: true,
              cell: (d) => (
                <>
                  <Badge status={d.status} />
                  {d.pullVoided && (
                    <span className="ml-2 text-xs text-warning-ink">The POS usage import was voided. Check this draft against what was really used.</span>
                  )}
                </>
              ),
            },
            { key: 'room', header: 'Room', cell: (d) => d.locationName },
            { key: 'by', header: 'Written by', cell: (d) => d.createdByName },
            { key: 'lines', header: 'Lines', cell: (d) => <span className="text-muted max-md:truncate">{d.lines.map((l) => `${l.itemName} ${plainQty(l.quantity)} ${l.unit}`).join('; ')}</span> },
            { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (d) => <OpenLink href={`/inventory/usage/${d.id}`} label="Open" name={formatBusinessDayLong(d.usedOn)} /> },
          ]}
        />
      </section>
        </>
      )}

      <section className="space-y-2">
        <h2 className="text-lg font-medium">Records</h2>
        <Tabs
          basePath="/inventory/usage"
          params={{ store: storeId, ...dateParam, from: lp.from ?? '', to: lp.to ?? '' }}
          label="Record status"
          current={tab}
          attentionWords="waiting for a manager"
          items={[
            { key: 'all', label: 'All', count: records.counts.all },
            { key: 'draft', label: 'Draft', count: draftCount, attention: draftCount },
            { key: 'posted', label: 'Posted', count: records.counts.posted },
            { key: 'void', label: 'Void', count: records.counts.void },
          ]}
        />
        <FilterRow>
          <input type="hidden" name="store" value={storeId} />
          {tab === 'all' ? null : <input type="hidden" name="tab" value={tab} />}
          {sp.date ? <input type="hidden" name="date" value={sp.date} /> : null}
          <ListRangeFields from={lp.from} to={lp.to} q="" />
        </FilterRow>
        {records.total === 0 ? (
          <EmptyState
            illustration="kitchen"
            title="Nothing recorded in this range"
            body="A draft records what was consumed or spoiled. Posting is the step that moves stock."
          />
        ) : (
          <DataTable
            label="Usage records"
            rows={shownRecords}
            rowKey={(r) => r.id}
            emptyWords="No records in this tab."
            columns={[
              { key: 'date', header: 'Date', cell: (r) => <NameLink href={`/inventory/usage/${r.id}`}>{formatBusinessDayLong(r.usedOn)}</NameLink> },
              { key: 'status', header: 'Status', phoneRight: true, cell: (r) => <Badge status={r.status} /> },
              { key: 'kind', header: 'Kind', cell: (r) => KIND_LABEL[r.kind] ?? r.kind },
              { key: 'room', header: 'Room', cell: (r) => r.locationName },
              { key: 'reason', header: 'Reason', cell: (r) => <span className="text-muted">{r.reasonCode ? wastageReasonLabel(r.reasonCode) : '—'}</span> },
              { key: 'lines', header: 'Lines', numeric: true, cell: (r) => r.lineCount },
              { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (r) => <OpenLink href={`/inventory/usage/${r.id}`} label="Open" name={formatBusinessDayLong(r.usedOn)} /> },
            ]}
          />
        )}
        <ListPager label="Usage records" page={records.page} pageSize={records.pageSize} total={records.total} hrefFor={(p) => listHref('/inventory/usage', { store: storeId, tab: tab === 'all' ? undefined : tab, date: sp.date, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />
      </section>
    </Page>
  );
}
