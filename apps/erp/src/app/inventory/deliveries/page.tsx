import Link from 'next/link';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, lookupRange, monthRange, readListParams } from '@/lib/list-params';
import { storePageScope } from '../../../lib/store-scope';
import { peso } from '../../../lib/format';
import { billFormData, deliveryFormData, deliveryRegister } from './lib';
import { NewDeliveryForm } from './NewDeliveryForm';
import { createDeliveryAction } from './actions';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, DataTable, EmptyState, FlashBanner, FormModal, Tabs } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink, pickTab } from '../ui';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Deliveries — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  q?: string;
  from?: string;
  to?: string;
  page?: string;
  ok?: string;
  error?: string;
  warning?: string;
}

const KIND_LABEL: Record<string, string> = { supplier: 'Supplier', purchase: 'Cash purchase', commissary: 'Commissary', inter_entity: 'From another company' };

export default async function DeliveriesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/deliveries', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Deliveries</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  // T-737 S4: this month by default; a reference number typed is found in any month; 50 a page from the database.
  const month = monthRange(toBusinessDate());
  const lp = readListParams(sp, [], month);
  const range = lookupRange(lp, month);
  const tab = pickTab(sp.tab, ['all', 'draft', 'received', 'void'] as const, 'all');
  const [formData, found, may] = await Promise.all([
    deliveryFormData(actor.orgId, storeId),
    deliveryRegister(actor.orgId, storeId, {
      page: lp.page,
      q: lp.q,
      ...(range.from ? { from: range.from } : {}),
      ...(range.to ? { to: range.to } : {}),
      ...(tab === 'all' ? {} : { status: tab }),
    }),
    actionsAllowed(actor, ['inventory/deliveries/actions.ts:createDeliveryAction'], storeId),
  ]);
  const billChoices = may['inventory/deliveries/actions.ts:createDeliveryAction'] ? await billFormData(actor, storeId) : null;
  const shown = found.rows;
  const counts = found.statusCounts;
  const drafts = counts.draft;
  const everything = counts.draft + counts.received + counts.void;
  const keep = { store: storeId, tab: tab === 'all' ? undefined : tab, q: lp.q, from: lp.from ?? '', to: lp.to ?? '' };

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Deliveries"
        description={<>
            Record goods once: they go into Receiving with their bill and payment.
          </>}
        actions={
          /* T-448: the new-delivery form opens from a button. */
          may['inventory/deliveries/actions.ts:createDeliveryAction'] ? (

            <FormModal trigger="+ New delivery" title="New delivery" size="lg">
              <NewDeliveryForm
                action={createDeliveryAction}
                storeId={storeId}
                tab={tab}
                suppliers={formData.suppliers}
                items={formData.items}
                usual={formData.usual}
                hasReceivingRoom={formData.hasReceivingRoom}
                billChoices={billChoices!}
                requestId={crypto.randomUUID()}
                today={toBusinessDate()}
              />
            </FormModal>
          ) : undefined
        }
      />
      <LinkRowBar>
        <Link href="/inventory/deliveries/inbound" className={NAV_LINK}>
          Shipments to receive
        </Link>
        <Link data-screen-return href={`/inventory?store=${storeId}`} className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      <Tabs
        basePath="/inventory/deliveries"
        params={{ store: storeId, ...(lp.q ? { q: lp.q } : {}), from: lp.from ?? '', to: lp.to ?? '' }}
        label="Delivery status"
        current={tab}
        attentionWords="waiting to be received"
        items={[
          { key: 'all', label: 'All', count: everything },
          { key: 'draft', label: 'Draft', count: drafts, attention: drafts },
          { key: 'received', label: 'Received', count: counts.received },
          { key: 'void', label: 'Void', count: counts.void },
        ]}
      />

      <FilterRow>
        <input type="hidden" name="store" value={storeId} />
        {tab === 'all' ? null : <input type="hidden" name="tab" value={tab} />}
        <ListRangeFields from={range.from} to={range.to} q={lp.q} lookupLabel="Reference number" lookupPlaceholder="DR-1042" />
      </FilterRow>

      {everything === 0 ? (
        <EmptyState
          illustration="truck"
          title="No deliveries in this range"
          body="Widen the dates (or clear them to see every month), or use New delivery to record goods bought."
        />
      ) : (
        <DataTable
          label="Deliveries"
          rows={shown}
          rowKey={(d) => d.id}
          emptyWords="No deliveries in this tab."
          columns={[
            { key: 'date', header: 'Date', cell: (d) => <NameLink href={`/inventory/deliveries/${d.id}`}>{formatBusinessDayLong(d.deliveredOn)}</NameLink> },
            { key: 'status', header: 'Status', phoneRight: true, cell: (d) => <Badge status={d.status} /> },
            { key: 'kind', header: 'Kind', cell: (d) => KIND_LABEL[d.kind] ?? d.kind },
            { key: 'supplier', header: 'Supplier', cell: (d) => <span className="text-muted">{d.supplierName ?? '—'}</span> },
            { key: 'ref', header: 'Reference', cell: (d) => <span className="text-muted">{d.referenceNo ?? '—'}</span> },
            { key: 'lines', header: 'Lines', numeric: true, cell: (d) => d.lineCount },
            { key: 'total', header: 'Total', numeric: true, cell: (d) => <span className="font-mono">{peso(d.total)}</span> },
            { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (d) => <OpenLink href={`/inventory/deliveries/${d.id}`} label="Open" name={formatBusinessDayLong(d.deliveredOn)} /> },
          ]}
        />
      )}
      <ListPager label="Deliveries" page={found.page} pageSize={found.pageSize} total={found.total} hrefFor={(p) => listHref('/inventory/deliveries', keep, p, ['from', 'to'])} />
    </Page>
  );
}
