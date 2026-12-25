/**
 * T-672 S5 - the Kitchen stations tab. Two parts, same actions as the old /kitchen page:
 *   1. Stations of this store: one compact row each (name, minutes, printing, items cooking there), Edit (rename, minutes, printing, screen order) and Retire
 *      (refused while an item still cooks there), plus "Add station" (createKitchenStationAction / updateKitchenStationAction / retireKitchenStationAction).
 *   2. Routing: every item with a price here and its station. Items with NO station come FIRST as "Needs a station" (they stay off the POS); the rest are grouped by category.
 *      A row's select saves at once; ticking rows and "Move N items to ..." moves many in one go (bulkKitchenAction).
 * On a phone a row is two lines (name + status, then the controls). A station row keeps Edit; Retire is under ⋯ on every width.
 */
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { EditableRecord } from '@/components/forms';
import { Badge, cell, ConfirmDestructive, DialogActions, Field, FormGrid, FormModal, Input, MenuRow, RowActions, RowHead, SignalTip, SwitchField, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import type { TypedView } from '@/lib/keep-typing';
import { CopyFromStoreDialog } from '../copy-from-store/CopyFromStoreDialog';
import type { CopyStoreChoice } from '../copy-from-store/lib';
import { createKitchenStationAction, retireKitchenStationAction, updateKitchenStationAction } from '../admin/stores/kitchen-actions';
import { BatchProvider, RowCheck, SelectCategory } from './ItemControls';
import { MoveBar } from './KitchenControls';
import { KitchenPick } from './PackageControls';
import { stationWords } from './hours-kitchen-helpers';
import type { OnePageData, RoutingRow, StationRow } from './one-page-data';

const STATION_GRID = 'menu-grid-stations md:grid md:items-center md:gap-x-2';
const ROUTE_GRID = 'menu-grid md:grid md:items-center md:gap-x-2';

function RetireStation({ storeId, s }: { storeId: string; s: StationRow }) {
  return (
    <form action={retireKitchenStationAction}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="stationId" value={s.id} />
      <ConfirmDestructive
        tier="retype"
        label="Retire station"
        quiet
        consequence="This station stops taking tickets. Nothing is deleted. It is refused while any item still cooks here."
        expectedName={s.name}
      />
    </form>
  );
}

function EditStation({ storeId, s, typed }: { storeId: string; s: StationRow; typed: TypedView | null }) {
  return (
    <EditableRecord action={updateKitchenStationAction} label={s.name} hidden={{ storeId, stationId: s.id }} typed={typed} extra={<RetireStation storeId={storeId} s={s} />}>
      <FormGrid className="text-sm">
        <Field label="Station name">
          <Input name="name" defaultValue={s.name} className="mt-1 w-full" />
        </Field>
        <Field label="Minutes to cook" hint="How long a ticket may wait before it shows as late.">
          <Input name="slaMinutes" inputMode="numeric" defaultValue={String(s.slaMinutes)} className="mt-1 w-full tabular-nums" />
        </Field>
        <div className="erp-form-field erp-fs-S min-w-0" title="Prints the ticket on paper when the kitchen screen cannot be reached.">
          <SwitchField name="printOnOutage" value="yes" defaultOn={s.printOnOutage} label="Print if the screen is down" />
        </div>
        <Field label="Order on the screen" hint="Smaller numbers come first.">
          <Input name="sortOrder" inputMode="numeric" defaultValue={String(s.sortOrder)} className="mt-1 w-full tabular-nums" />
        </Field>
      </FormGrid>
      <SignalTip kind="help" label="Retiring a station">Retire is refused while any item still cooks at this station. Move those items first.</SignalTip>
    </EditableRecord>
  );
}

function Stations({ data, typedStations }: { data: OnePageData; typedStations: Record<string, TypedView | null> }) {
  const can = data.canKitchen;
  return (
    <section aria-label="Stations" className="space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border pb-1 pt-2">
        <h2 className="text-xs font-semibold uppercase text-muted">Stations · where an item is cooked</h2>
        {can && (
          <FormModal trigger="Add station" triggerIcon={null} triggerVariant="secondary" title="Add a kitchen station" size="md">
            <form action={createKitchenStationAction} className="space-y-4 text-sm">
              <input type="hidden" name="storeId" value={data.storeId} />
              <FormGrid>
                <Field label="Station name">
                  <Input name="name" placeholder="Grill, Drinks, Dessert…" className="mt-1 w-full" />
                </Field>
                <Field label="Minutes to cook" hint="Leave blank for 10.">
                  <Input name="slaMinutes" inputMode="numeric" className="mt-1 w-full tabular-nums" />
                </Field>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Save
                </SubmitButton>
              </DialogActions>
            </form>
          </FormModal>
        )}
      </div>
      {data.stationRows.length === 0 ? (
        <EmptyNote className="py-4">No kitchen station yet. Add one, then choose which items cook there.</EmptyNote>
      ) : (
        <ul className="divide-y divide-surface-border">
          {data.stationRows.map((s) => {
            const controls: RowControl[] = can
              ? [
                  {
                    key: 'edit',
                    node: (
                      <div className={cell(3)}>
                        <EditStation storeId={data.storeId} s={s} typed={typedStations[s.id] ?? null} />
                      </div>
                    ),
                  },
                ]
              : [];
            const more: SheetItem[] = can
              ? [
                  {
                    key: 'retire',
                    node: <RetireStation storeId={data.storeId} s={s} />,
                  },
                ]
              : [];
            return (
              <MenuRow key={s.id} id={`station-${s.id}`} grid={STATION_GRID}>
                <RowHead>
                  <span className={`font-semibold ${cell(1)}`}>{s.name}</span>
                </RowHead>
                <RowActions controls={controls} moreOrder={4} more={{ name: s.name, items: more }}>
                  <span className={`text-xs text-muted ${cell(2)}`}>{stationWords(s)}</span>
                </RowActions>
              </MenuRow>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RouteRow({ data, r }: { data: OnePageData; r: RoutingRow }) {
  const lock = data.canKitchen ? null : 'You can see the kitchen station but not change it.';
  return (
    <MenuRow id={`route-${r.itemId}`} grid={ROUTE_GRID} muted={false}>
      <RowHead>
        <div className={`flex min-w-0 items-center gap-2 ${cell(1)}`}>
          <RowCheck id={r.itemId} name={r.name} disabledBecause={lock} />
          <span className={`min-w-0 truncate font-semibold md:hidden`}>{r.name}</span>
        </div>
        <span className={`shrink-0 ${cell(5)}`}>{r.stationId ? <Badge tone="success" label="Ready" /> : <Badge tone="warning" label="No station" />}</span>
      </RowHead>
      <RowActions>
        <span className={`hidden min-w-0 md:block ${cell(2)}`}>
          <span className="block truncate font-semibold">{r.name}</span>
          <span className="menu-narrow truncate text-xs text-muted">{r.categoryName}</span>
        </span>
        <span data-col="category" className={`hidden truncate text-xs text-muted md:inline ${cell(3)}`}>{r.categoryName}</span>
        <div className={`min-w-0 flex-1 md:flex-none ${cell(4)}`}>
          <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={lock} />
        </div>
      </RowActions>
    </MenuRow>
  );
}

function Group({ title, ids, rows, data, select }: { title: string; ids: string[]; rows: RoutingRow[]; data: OnePageData; select: string | null }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-0">
      <h3 className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border pb-1 pt-4 text-xs font-semibold uppercase text-muted">
        <span>{title}</span>
        {data.canKitchen && select && <SelectCategory ids={ids} category={select} />}
      </h3>
      <ul className="divide-y divide-surface-border">
        {rows.map((r) => (
          <RouteRow key={r.itemId} data={data} r={r} />
        ))}
      </ul>
    </section>
  );
}

/** `rows` are the routing rows the search and chip left showing (items with no station first); `copyStores` is the administrator's copy window, or null. */
export function KitchenTab({
  data,
  rows,
  copyStores,
  typedStations,
}: {
  data: OnePageData;
  rows: RoutingRow[];
  copyStores: CopyStoreChoice[] | null;
  typedStations: Record<string, TypedView | null>;
}) {
  const missing = rows.filter((r) => r.stationId === null);
  const routed = rows.filter((r) => r.stationId !== null);
  const categories = [...new Map(routed.map((r) => [r.categoryId, r.categoryName])).entries()];
  const allMissing = data.routing.filter((r) => r.stationId === null).length;
  return (
    <BatchProvider>
      <div className="menu-list menu-list-kitchen space-y-1">
        {data.canKitchen && copyStores && (
          <div className="flex justify-end pb-1">
            <CopyFromStoreDialog key={data.storeId} kind="kitchen" currentStoreId={data.storeId} stores={copyStores} />
          </div>
        )}
        <Stations data={data} typedStations={typedStations} />
        <section aria-label="Routing" className="space-y-0">
          <div className="border-b border-surface-border pb-1 pt-4">
            <h2 className="flex items-center text-xs font-semibold uppercase text-muted">
              Routing · which station cooks each item
              <SignalTip kind="help" label="Routing">{`All sizes of a dish go to the same station. An item with no station stays off the POS.${allMissing > 0 ? ` ${allMissing} ${allMissing === 1 ? 'item needs' : 'items need'} a station.` : ''}`}</SignalTip>
            </h2>
          </div>
          <div role="row" className={`hidden border-b border-surface-border pb-1 pt-1 text-xs font-semibold text-muted ${ROUTE_GRID}`}>
            <span />
            <span>Item</span>
            <span data-col="category">Category</span>
            <span>Kitchen station</span>
            <span>Status</span>
          </div>
          {data.routing.length === 0 ? (
            <EmptyNote className="py-4">No item has a price at this store yet. Set prices on the other tabs, then come back to choose stations.</EmptyNote>
          ) : data.stations.length === 0 ? (
            <p className="py-4 text-sm text-muted">Add a kitchen station first.</p>
          ) : (
            <>
              <Group title={`Needs a station · ${missing.length}`} ids={missing.map((r) => r.itemId)} rows={missing} data={data} select="items without a station" />
              {categories.map(([id, name]) => {
                const inCat = routed.filter((r) => r.categoryId === id);
                return <Group key={id} title={name} ids={inCat.map((r) => r.itemId)} rows={inCat} data={data} select={name} />;
              })}
              {rows.length === 0 && <EmptyNote className="py-4">No item matches.</EmptyNote>}
            </>
          )}
        </section>
        <MoveBar storeId={data.storeId} rows={data.routing} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen stations but not change them.'} />
      </div>
    </BatchProvider>
  );
}
