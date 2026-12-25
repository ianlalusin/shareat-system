import Link from 'next/link';
import { LOCATION_ROLES } from '@shareat/db/schema';
import { storePageScope } from '../../../lib/store-scope';
import {
  createLocationAction,
  deactivateLocationAction,
  reactivateLocationAction,
  setDefaultAction,
  setupRoomsAction,
  updateLocationAction,
} from './actions';
import { locationsPageData } from './lib';
import { RoomPresets } from './RoomPresets';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { INVENTORY_LOCATION_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, ConfirmDestructive, DataTable, DialogActions, Field, FlashBanner, FormGrid, FormModal, HelpTip, Input, RowActions, Select, SwitchField, Tabs, statusLabel } from '@/components/ui';
import { LinkRowBar, pickTab } from '../ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { LOCATION_EDIT } from './typed-forms';
import { NAV_LINK } from '@/components/action-link';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Stock locations — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  error?: string;
  ok?: string;
}

const STOCK_MODEL_EXPLANATION: Record<'single_room' | 'multi_room', string> = {
  single_room:
    'This store keeps stock in one room (a store or kiosk). It may hold exactly one active room besides Receiving.',
  multi_room:
    'This store manages several rooms (a commissary) — it may hold as many active rooms as it needs.',
};

export default async function StockLocationsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/locations', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Stock locations</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [data, may] = await Promise.all([
    locationsPageData(actor.orgId, storeId),
    actionsAllowed(actor, ['inventory/locations/actions.ts:createLocationAction'], storeId),
  ]);
  const canManageLocations = may['inventory/locations/actions.ts:createLocationAction'];
  if (!data) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Stock locations</h1>
        <p className="mt-4 text-sm text-neutral-600">That store could not be found.</p>
      </Page>
    );
  }
  const { stockModel, locations, types, itemCounts } = data;
  const tab = pickTab(sp.tab, ['all', 'active', 'inactive'] as const, 'all');
  const activeRooms = locations.filter((l) => l.status === 'active');
  const inactiveRooms = locations.filter((l) => l.status !== 'active');
  const shown = tab === 'active' ? activeRooms : tab === 'inactive' ? inactiveRooms : locations;

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Stock locations"
        description={<>
            The rooms where this store keeps stock, such as Stockroom, Kitchen and Receiving.
          </>}
        actions={
          /* T-448: the add-room form opens from a button. */
          locations.length > 0 && canManageLocations ? (

            <FormModal trigger="+ Add room" title="Add a room" size="md">
              <CheckedForm rules={INVENTORY_LOCATION_RULES} action={createLocationAction} className="space-y-4">
                <input type="hidden" name="storeId" value={storeId} />
                <input type="hidden" name="tab" value={tab} />
                <FormGrid layout="fields">
                  <Field label="Code" width="code" rule={INVENTORY_LOCATION_RULES.code}>
                    <Input {...nativeAttrs(INVENTORY_LOCATION_RULES.code)} />
                  </Field>
                  <Field label="Name" width="name" rule={INVENTORY_LOCATION_RULES.name}>
                    <Input {...nativeAttrs(INVENTORY_LOCATION_RULES.name)} />
                  </Field>
                  <Field label="Type" width="name" rule={INVENTORY_LOCATION_RULES.typeId}>
                    <Select {...nativeAttrs(INVENTORY_LOCATION_RULES.typeId)} defaultValue="">
                      <option value="" disabled>
                        Select a type
                      </option>
                      {types.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Role" width="name">
                    <Select name="role" defaultValue="storage">
                      {LOCATION_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {statusLabel(r)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </FormGrid>
                <div className="flex flex-wrap gap-4">
                  <SwitchField name="isReceiving" label="This is the Receiving room" />
                  <SwitchField name="isDefault" label="Make it the default" />
                </div>
                <DialogActions>
                  <SubmitButton variant="primary">
                    Save
                  </SubmitButton>
                </DialogActions>
              </CheckedForm>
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


      <section className="rounded-[20px] border border-surface-border bg-surface px-4 py-4">
        <p className="text-sm">
          <span className="font-medium">How this store organises stock: </span>
          {stockModel === 'single_room' ? 'One room' : 'Multiple rooms'}.{' '}
          {STOCK_MODEL_EXPLANATION[stockModel]}
        </p>
      </section>

      <RoomPresets />

      {locations.length === 0 ? (
        <section className="rounded-lg border border-warning bg-warning-soft p-4">
          <p className="text-sm text-warning-ink">
            This store has no rooms yet — nothing can be received, used, or counted until it does.
          </p>
          <ActionGate allowed={canManageLocations}>
            <form action={setupRoomsAction} className="mt-4">
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="tab" value={tab} />
              <SubmitButton variant="primary">
                Create rooms
              </SubmitButton>
            </form>
          </ActionGate>
        </section>
      ) : (
        <>
          <h2 className="text-lg font-medium">Rooms</h2>
          <Tabs
            basePath="/inventory/locations"
            params={{ store: storeId }}
            label="Room status"
            current={tab}
            items={[
              { key: 'all', label: 'All', count: locations.length },
              { key: 'active', label: 'Active', count: activeRooms.length },
              { key: 'inactive', label: 'Inactive', count: inactiveRooms.length },
            ]}
          />
          <DataTable
            label="Rooms"
            rows={shown}
            rowKey={(loc) => loc.id}
            emptyWords="No rooms in this tab."
            columns={[
              {
                key: 'room',
                header: 'Room',
                cell: (loc) => (
                  <div className={`min-w-0 ${loc.status !== 'active' ? 'opacity-60' : ''}`}>
                    <span className="font-medium">{loc.name}</span>
                    <span className="ml-2 font-mono text-xs text-muted">{loc.code}</span>
                  </div>
                ),
              },
              {
                key: 'badges',
                header: 'Status',
                phoneRight: true,
                cell: (loc) => (
                  <span className="inline-flex flex-nowrap justify-end gap-1 whitespace-nowrap">
                    {loc.isDefault ? <Badge tone="info" label="Default" /> : null}
                    {loc.purpose === 'receiving' ? <Badge tone="progress" label="Receiving" /> : null}
                    {loc.status !== 'active' ? <Badge tone="closed" label="Inactive" /> : <Badge tone="success" label="Active" />}
                  </span>
                ),
              },
              { key: 'type', header: 'Type', cell: (loc) => <span className="whitespace-nowrap text-muted">{loc.typeName} · {statusLabel(loc.role)}</span> },
              {
                key: 'stock',
                header: 'Stock',
                cell: (loc) => {
                  const n = itemCounts[loc.id] ?? 0;
                  if (loc.status !== 'active') return <span className="text-sm text-muted">Inactive — holds nothing new.</span>;
                  if (n === 0)
                    return (
                      <span className="text-sm text-muted">
                        <strong className="font-medium text-ink">Nothing stored here yet</strong>
                        <span className="block truncate text-xs md:inline md:text-sm"> Stock lands here through a delivery, a transfer or a count.</span>{' '}
                        <Link href={`/inventory/deliveries?store=${storeId}`} className="inline-flex min-h-11 items-center underline underline-offset-4">
                          Record a delivery
                        </Link>
                      </span>
                    );
                  return (
                    <Link href={`/inventory?store=${storeId}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
                      {n === 1 ? '1 item in stock' : `${n} items in stock`}
                    </Link>
                  );
                },
              },
              {
                key: 'actions',
                header: 'Actions',
                phoneBare: true,
                cell: (loc) => (
                  <ActionGate allowed={canManageLocations}>
                  <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                    <RowActions
                      controls={[
                        {
                          key: 'edit',
                          node: (
                            <EditableRecord
                              action={updateLocationAction}
                              label={loc.name}
                              quiet
                              hidden={{ storeId, id: loc.id, tab }}
                              typed={typedFor(sp, LOCATION_EDIT, loc.id, actor.personId)}
                            >
                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                <Input name="name" aria-label="Name" defaultValue={loc.name} className="col-span-2 sm:col-span-1" />
                                <Select name="typeId" aria-label="Type" defaultValue={loc.typeId}>
                                  {types.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name}
                                    </option>
                                  ))}
                                </Select>
                                {loc.purpose === 'receiving' ? (
                                  <span className="self-center text-xs text-neutral-500">Storage (fixed)</span>
                                ) : (
                                  <Select name="role" aria-label="Role" defaultValue={loc.role}>
                                    {LOCATION_ROLES.map((r) => (
                                      <option key={r} value={r}>
                                        {statusLabel(r)}
                                      </option>
                                    ))}
                                  </Select>
                                )}
                              </div>
                            </EditableRecord>
                          ),
                        },
                        ...(loc.status !== 'active'
                          ? [
                              {
                                key: 'reactivate',
                                node: (
                                  <form action={reactivateLocationAction}>
                                    <input type="hidden" name="storeId" value={storeId} />
                                    <input type="hidden" name="tab" value={tab} />
                                    <input type="hidden" name="id" value={loc.id} />
                                    <SubmitButton variant="secondary" icon={null} className="text-xs">
                                      Reactivate
                                    </SubmitButton>
                                  </form>
                                ),
                              },
                            ]
                          : []),
                      ]}
                      more={{
                        name: loc.name,
                        items: [
                          ...(loc.status === 'active' && !loc.isDefault && loc.purpose !== 'receiving'
                            ? [
                                {
                                  key: 'default',
                                  node: (
                                    <form action={setDefaultAction}>
                                      <input type="hidden" name="storeId" value={storeId} />
                                      <input type="hidden" name="tab" value={tab} />
                                      <input type="hidden" name="id" value={loc.id} />
                                      <SubmitButton variant="secondary" icon={null} className="text-xs">
                                        Make default
                                      </SubmitButton>
                                    </form>
                                  ),
                                },
                              ]
                            : []),
                          loc.status === 'active' && loc.isDefault
                            ? {
                                key: 'retire',
                                // The default room cannot be retired (the service refuses it —
                                // review 2026-09-03); say so instead of offering a button that fails.
                                node: <HelpTip label="Default room">Default room: pick another default to retire this room.</HelpTip>,
                              }
                            : loc.status === 'active'
                              ? {
                                  key: 'retire',
                                  node: (
                                    <form action={deactivateLocationAction}>
                                      <input type="hidden" name="storeId" value={storeId} />
                                      <input type="hidden" name="tab" value={tab} />
                                      <input type="hidden" name="id" value={loc.id} />
                                      <ConfirmDestructive tier="retype" label="Deactivate room" consequence="Deactivates this room." expectedName={loc.name} />
                                    </form>
                                  ),
                                }
                              : null,
                        ].filter((i): i is NonNullable<typeof i> => i !== null),
                      }}
                    />
                  </div>
                  </ActionGate>
                ),
              },
            ]}
          />
        </>
      )}
    </Page>
  );
}
