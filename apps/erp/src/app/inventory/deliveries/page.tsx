import Link from 'next/link';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { storePageScope } from '../../../lib/store-scope';
import { peso } from '../../../lib/format';
import { deliveryFormData, deliveryRegister } from './lib';
import { NewDeliveryForm } from './NewDeliveryForm';
import { createDeliveryAction } from './actions';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, DataTable, EmptyState, FlashBanner, FormModal, Tabs } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink, StoreBar, pickTab } from '../ui';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Deliveries — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  ok?: string;
  error?: string;
  warning?: string;
}

const KIND_LABEL: Record<string, string> = { supplier: 'Supplier', purchase: 'Cash purchase', commissary: 'Commissary', inter_entity: 'From another company' };

export default async function DeliveriesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/deliveries', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Deliveries</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [formData, deliveries] = await Promise.all([
    deliveryFormData(actor.orgId, storeId),
    deliveryRegister(actor.orgId, storeId),
  ]);

  const tab = pickTab(sp.tab, ['all', 'draft', 'received', 'void'] as const, 'all');
  const drafts = deliveries.filter((d) => d.status === 'draft').length;
  const shown = tab === 'all' ? deliveries : deliveries.filter((d) => d.status === tab);

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Deliveries"
        description={<>
            Record what is coming, then receive what actually arrived. Receiving is how stock enters the store.
          </>}
        actions={
          /* T-448: the new-delivery form opens from a button. */
          <FormModal trigger="+ New delivery" title="New delivery" size="lg">
            <NewDeliveryForm
              action={createDeliveryAction}
              storeId={storeId}
              tab={tab}
              suppliers={formData.suppliers}
              items={formData.items}
              locations={formData.locations}
              today={toBusinessDate()}
            />
          </FormModal>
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

      <StoreBar stores={stores} storeId={storeId} basePath="/inventory/deliveries" params={{ tab }} />
      <Tabs
        basePath="/inventory/deliveries"
        params={{ store: storeId }}
        label="Delivery status"
        current={tab}
        attentionWords="waiting to be received"
        items={[
          { key: 'all', label: 'All', count: deliveries.length },
          { key: 'draft', label: 'Draft', count: drafts, attention: drafts },
          { key: 'received', label: 'Received', count: deliveries.filter((d) => d.status === 'received').length },
          { key: 'void', label: 'Void', count: deliveries.filter((d) => d.status === 'void').length },
        ]}
      />

      {deliveries.length === 0 ? (
        <EmptyState
          illustration="truck"
          title="Nothing recorded yet"
          body="Use New delivery to record goods that are on the way."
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
    </Page>
  );
}
