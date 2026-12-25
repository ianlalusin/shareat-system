import Link from 'next/link';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { itemsRepo, schema } from '@shareat/db';
import {
  dispatchTransferAction,
  receiveTransferAction,
  voidTransferAction,
} from './actions';
import { NewTransferForm } from './NewTransferForm';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, ConfirmDestructive, DataTable, FlashBanner, FormModal, RowActions, Tabs } from '@/components/ui';
import { LinkRowBar, pickTab } from '../ui';
import { CheckedForm } from '@/components/forms';
import { waitingView } from '@shareat/domain';
import { INVENTORY_TRANSFER_VOID_RULES } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Stock transfers — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
}

export default async function TransfersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/transfers', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Stock transfers</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [{ locations, items, open, hiddenItems }, may] = await Promise.all([
    withOrgPrincipal(actor.orgId, async (tx) => {
    const locs = await tx
      .select({ id: schema.stockLocations.id, name: schema.stockLocations.name, code: schema.stockLocations.code, purpose: schema.stockLocations.purpose })
      .from(schema.stockLocations)
      .where(and(eq(schema.stockLocations.storeId, storeId), eq(schema.stockLocations.status, 'active')))
      .orderBy(asc(schema.stockLocations.name));

    // T-383 S2b: a retired item with stock at THIS store stays movable until it runs out, labelled as such.
    const its = (await itemsRepo.listUsableItems(tx, actor.orgId, storeId)).map((i) => ({
      id: i.id,
      code: i.code,
      name: i.status === 'inactive' ? `${i.name} (retired)` : i.name,
      baseUnit: i.baseUnit,
    }));

    const openTransfers = await tx
      .select({
        id: schema.stockTransfers.id,
        status: schema.stockTransfers.status,
        mode: schema.stockTransfers.mode,
        fromLocationId: schema.stockTransfers.fromLocationId,
        toLocationId: schema.stockTransfers.toLocationId,
        dispatchedAt: schema.stockTransfers.dispatchedAt,
      })
      .from(schema.stockTransfers)
      .where(and(eq(schema.stockTransfers.storeId, storeId), inArray(schema.stockTransfers.status, ['draft', 'in_transit'])))
      .orderBy(desc(schema.stockTransfers.createdAt));

    const linesByTransfer = new Map<string, { itemId: string; quantity: string }[]>();
    if (openTransfers.length) {
      const lines = await tx
        .select({ transferId: schema.stockTransferLines.transferId, itemId: schema.stockTransferLines.itemId, quantity: schema.stockTransferLines.quantity })
        .from(schema.stockTransferLines)
        .where(inArray(schema.stockTransferLines.transferId, openTransfers.map((t) => t.id)));
      for (const l of lines) {
        const list = linesByTransfer.get(l.transferId) ?? [];
        list.push({ itemId: l.itemId, quantity: l.quantity });
        linesByTransfer.set(l.transferId, list);
      }
    }

    return {
      hiddenItems: (await waitingView(tx, actor, storeId)).hiddenItems,
      locations: locs,
      items: its,
      open: openTransfers.map((t) => ({ ...t, lines: linesByTransfer.get(t.id) ?? [] })),
    };
  }),
    actionsAllowed(actor, ['inventory/transfers/actions.ts:createTransferAction', 'inventory/transfers/actions.ts:voidTransferAction'], storeId),
  ]);
  const canTransfer = may['inventory/transfers/actions.ts:createTransferAction'];
  const canVoidTransfer = may['inventory/transfers/actions.ts:voidTransferAction'];

  const locName = new Map(locations.map((l) => [l.id, l.name]));
  const itemName = new Map(items.map((i) => [i.id, `${i.name} (${i.baseUnit})`]));
  const tab = pickTab(sp.tab, ['all', 'draft', 'in_transit'] as const, 'all');
  const shown = tab === 'all' ? open : open.filter((t) => t.status === tab);
  const receiving = new Set(locations.filter((l) => l.purpose === 'receiving').map((l) => l.id));
  const routeOf = (t: (typeof open)[number]) => `${locName.get(t.fromLocationId) ?? '?'} to ${locName.get(t.toLocationId) ?? '?'}`;

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Stock transfers"
        description={<>
          Move stock from one room to another within one store. Only the quantity moves; the cost stays the same.
        </>}
        actions={
          locations.length >= 2 && canTransfer ? (

            <FormModal trigger="+ New transfer" title="New transfer" size="lg">
              <NewTransferForm
                storeId={storeId}
                tab={tab}
                locations={locations.map((l) => ({ id: l.id, label: l.name }))}
                fromLocations={locations.filter((l) => l.purpose !== 'receiving').map((l) => ({ id: l.id, label: l.name }))}
                items={items}
              />
            </FormModal>
          ) : undefined
        }
      />
      <LinkRowBar>
        <Link data-screen-return href="/inventory" className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>
      <FlashBanner flash={sp} />


      {locations.length < 2 && (
        <p className="text-sm text-warning-ink">
          This store needs at least two active rooms before you can transfer stock. Add one under Rooms.
        </p>
      )}

      <h2 className="text-lg font-medium">In flight</h2>
      <Tabs
        basePath="/inventory/transfers"
        params={{ store: storeId }}
        label="Transfer status"
        current={tab}
        attentionWords="on the way"
        items={[
          { key: 'all', label: 'All', count: open.length },
          { key: 'draft', label: 'Draft', count: open.filter((t) => t.status === 'draft').length },
          { key: 'in_transit', label: 'In transit', count: open.filter((t) => t.status === 'in_transit').length, attention: open.filter((t) => t.status === 'in_transit').length },
        ]}
      />
      <DataTable
        label="Transfers in flight"
        rows={shown}
        rowKey={(t) => t.id}
        emptyWords="Nothing draft or dispatched right now."
        columns={[
          { key: 'route', header: 'Route', cell: (t) => <span className="font-medium">{routeOf(t)}</span> },
          { key: 'status', header: 'Status', phoneRight: true, cell: (t) => <Badge status={t.status} /> },
          {
            key: 'lines',
            header: 'Lines',
            cell: (t) => (
              <span className="text-muted max-md:truncate">
                {t.lines.map((l, i) => (
                  <span key={i}>
                    {i > 0 ? ' · ' : ''}
                    {itemName.get(l.itemId) ?? l.itemId} <span className="tabular-nums">{hiddenItems.has(l.itemId) && receiving.has(t.fromLocationId) ? 'Waiting' : l.quantity}</span>
                  </span>
                ))}
              </span>
            ),
          },
          {
            key: 'action',
            header: 'Action',
            phoneBare: true,
            cell: (t) => (
              <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                <RowActions
                  more={{
                    name: routeOf(t),
                    items: canVoidTransfer ? [
                      {
                        key: 'void',
                        node: (
                          <CheckedForm rules={INVENTORY_TRANSFER_VOID_RULES} action={voidTransferAction} className="flex flex-col gap-2">
                            <input type="hidden" name="transferId" value={t.id} />
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="tab" value={tab} />
                            <ConfirmDestructive
                              tier="admin-pin"
                              label="Void transfer"
                              reason={{ rule: INVENTORY_TRANSFER_VOID_RULES.reason, label: 'Void reason' }}
                              consequence="Reverses this stock transfer. An administrator must approve with their own PIN."
                            />
                          </CheckedForm>
                        ),
                      },
                    ] : [],
                  }}
                  controls={[
                    {
                      key: 'step',
                      node:
                        canTransfer && t.status === 'draft' ? (
                          <form action={dispatchTransferAction}>
                            <input type="hidden" name="transferId" value={t.id} />
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="tab" value={tab} />
                            <SubmitButton variant="secondary" icon={null}>
                              Dispatch
                            </SubmitButton>
                          </form>
                        ) : canTransfer && t.status === 'in_transit' ? (
                          <form action={receiveTransferAction}>
                            <input type="hidden" name="transferId" value={t.id} />
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="tab" value={tab} />
                            <SubmitButton variant="secondary">
                              Receive
                            </SubmitButton>
                          </form>
                        ) : null,
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
      />
    </Page>
  );
}
