/**
 * T-672 S5 - the Hours tab: this store's menu hours (dayparts) as compact rows - name, from-to, days, items priced in the slot, status - with Add and Edit windows
 * (the same fields and the same actions as the old /menu/hours page: createDaypartAction / updateDaypartAction / retireDaypartAction). The domain gates every write
 * (`manage_store_settings` at the store); the controls are hidden for anyone else, with a sentence. On a phone a row is two lines: Edit, then ⋯ (Retire).
 */
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, cell, DialogActions, FormModal, MenuRow, RowActions, RowHead, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { CopyFromStoreDialog } from '../copy-from-store/CopyFromStoreDialog';
import type { CopyStoreChoice } from '../copy-from-store/lib';
import { createDaypartAction, updateDaypartAction } from '../admin/stores/actions';
import { DaypartFields, RetireDaypart } from './DaypartsSection';
import { daysText, windowText } from './daypart-text';
import { pricedWords } from './hours-kitchen-helpers';
import type { HourRow, OnePageData } from './one-page-data';

const GRID = 'md:grid md:grid-cols-[minmax(7rem,1.2fr)_9.5rem_minmax(8rem,1.4fr)_9rem_6.5rem_4.5rem_8.5rem] md:items-center md:gap-x-2';

function Hidden({ storeId }: { storeId: string }) {
  return (
    <>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="from" value="menu" />
    </>
  );
}

function EditHours({ storeId, d }: { storeId: string; d: HourRow }) {
  return (
    <FormModal trigger="Edit" triggerIcon={null} triggerVariant="secondary" triggerLabel={`Edit ${d.name} hours`} title={`Edit ${d.name}`} size="md">
      <form action={updateDaypartAction} className="space-y-4">
        <Hidden storeId={storeId} />
        <input type="hidden" name="daypartId" value={d.id} />
        <DaypartFields d={{ ...d, status: 'active' }} />
        <DialogActions>
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
        </DialogActions>
      </form>
    </FormModal>
  );
}

function RetireHours({ storeId, d }: { storeId: string; d: HourRow }) {
  return <RetireDaypart storeId={storeId} daypartId={d.id} name={d.name} from="menu" />;
}

export function HoursTab({ data, copyStores }: { data: OnePageData; copyStores: CopyStoreChoice[] | null }) {
  const can = data.canKitchen;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <p className="text-xs text-muted">{`The hours a price can follow at ${data.storeName}, like Lunch from 8:00 AM to 5:00 PM. A price tied to hours is only on sale in them.`}</p>
        <div className="flex flex-wrap items-center gap-2">
          {can && copyStores && <CopyFromStoreDialog kind="hours" currentStoreId={data.storeId} stores={copyStores} />}
          {can && (
            <FormModal trigger="Add hours" triggerIcon={null} triggerVariant="secondary" title="Add menu hours" size="md">
              <form action={createDaypartAction} className="space-y-4">
                <Hidden storeId={data.storeId} />
                <DaypartFields />
                <DialogActions>
                  <SubmitButton variant="primary">
                    Save
                  </SubmitButton>
                </DialogActions>
              </form>
            </FormModal>
          )}
        </div>
      </div>
      <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
        <span>Hours</span>
        <span>From – to</span>
        <span>Days</span>
        <span>Priced in this slot</span>
        <span>Status</span>
        <span />
      </div>
      {data.hourRows.length === 0 ? (
        <EmptyNote className="py-4">No hours yet. Every price here applies all day.</EmptyNote>
      ) : (
        <ul className="divide-y divide-surface-border">
          {data.hourRows.map((d) => {
            const controls: RowControl[] = can
              ? [
                  {
                    key: 'edit',
                    node: (
                      <div className={cell(6)}>
                        <EditHours storeId={data.storeId} d={d} />
                      </div>
                    ),
                  },
                  {
                    key: 'retire',
                    node: (
                      <div className="max-md:hidden md:order-7">
                        <RetireHours storeId={data.storeId} d={d} />
                      </div>
                    ),
                  },
                ]
              : [];
            const more: SheetItem[] = can
              ? [
                  {
                    key: 'retire',
                    node: <RetireHours storeId={data.storeId} d={d} />,
                  },
                ]
              : [];
            return (
              <MenuRow key={d.id} id={`row-${d.id}`} grid={GRID}>
                <RowHead>
                  <div className={`min-w-0 ${cell(1)}`}>
                    <span className="font-semibold">{d.name}</span>
                    <p className="truncate text-xs text-muted md:hidden">{`${windowText(d.start, d.end)} · ${daysText(d.days)}`}</p>
                  </div>
                  <span className={`shrink-0 ${cell(5)}`}>{d.pricedItems > 0 ? <Badge tone="success" label="In use" /> : <Badge tone="closed" label="Not used" />}</span>
                </RowHead>
                <RowActions controls={controls} phoneMax={1} more={{ name: d.name, items: more }}>
                  <span className={`hidden tabular-nums md:inline ${cell(2)}`}>{windowText(d.start, d.end)}</span>
                  <span className={`hidden text-xs md:inline ${cell(3)}`}>{daysText(d.days)}</span>
                  <span className={`hidden text-xs tabular-nums md:inline ${cell(4)}`}>{pricedWords(d.pricedItems)}</span>
                </RowActions>
              </MenuRow>
            );
          })}
        </ul>
      )}
      {data.retiredHours.length > 0 && (
        <details className="pt-2 text-sm">
          <summary className="inline-flex min-h-11 cursor-pointer items-center underline underline-offset-2 md:min-h-6">{`Retired hours (${data.retiredHours.length})`}</summary>
          <ul className="divide-y divide-surface-border">
            {data.retiredHours.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-muted">
                <span>{`${d.name} · ${windowText(d.start, d.end)} · ${daysText(d.days)}`}</span>
                <Badge tone="closed" label="Retired" />
              </li>
            ))}
          </ul>
        </details>
      )}
      {!can && <p className="pt-2 text-xs text-muted">Only an admin or this store&apos;s manager can change these hours.</p>}
    </div>
  );
}
