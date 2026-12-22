import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, Checkbox, ConfirmDestructive, DialogActions, Field, FormGrid, FormModal, Input, SignalTip, EmptyNote } from '@/components/ui';
import { daysText, WEEK_ORDER, dayShort, windowText } from './daypart-text';
import type { DaypartView } from './lib';
import { createDaypartAction, retireDaypartAction, updateDaypartAction } from '../admin/stores/actions';

const CARD = 'space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800';
const MUTED = 'text-neutral-600 dark:text-neutral-400';

/** The form body shared by Add and Edit. Hours are the store's own clock. */
export function DaypartFields({ d }: { d?: DaypartView }) {
  const days = new Set(d ? d.days : [0, 1, 2, 3, 4, 5, 6]);
  return (
    <div className="space-y-4 text-sm">
      <FormGrid>
        <Field label="Name">
          <Input name="name" defaultValue={d?.name ?? ''} placeholder="Breakfast, Lunch, Dinner…" className="mt-1 w-full" />
        </Field>
        <Field label="Starts">
          <Input type="time" name="start" defaultValue={d?.start ?? ''} className="mt-1 w-full tabular-nums" />
        </Field>
        <Field label="Ends">
          <Input type="time" name="end" defaultValue={d?.end ?? ''} className="mt-1 w-full tabular-nums" />
        </Field>
      </FormGrid>
      <fieldset>
        <legend className="mb-1">Days</legend>
        <div className="flex flex-wrap gap-x-4">
          {WEEK_ORDER.map((n) => (
            <Checkbox key={n} name="days" value={String(n)} defaultChecked={days.has(n)} label={dayShort(n)} />
          ))}
        </div>
      </fieldset>
      <p className="text-xs text-neutral-500">
        For hours that run past midnight, end earlier than you start.
      </p>
    </div>
  );
}

/** The Retire control of one menu hour (retype the name). Shared by this section and the Hours tab of /menu (T-672 S5), so there is ONE destructive site. */
export function RetireDaypart({ storeId, daypartId, name, from }: { storeId: string; daypartId: string; name: string; from?: 'hours' | 'menu' }) {
  return (
    <form action={retireDaypartAction}>
      <input type="hidden" name="storeId" value={storeId} />
      {from ? <input type="hidden" name="from" value={from} /> : null}
      <input type="hidden" name="daypartId" value={daypartId} />
      <ConfirmDestructive
        tier="retype"
        label="Retire hours"
        quiet
        consequence="These hours stop being used and cannot be edited again. Nothing is deleted. It is refused while a price still follows them."
        expectedName={name}
      />
    </form>
  );
}

/**
 * T-510 S3 (R9): a store's lunch and dinner hours (menu dayparts). Everyone who can open the store page sees the list; the controls
 * are drawn only when `canManage` (`manage_store_settings` at this store), which is presentation: the domain gates every write again.
 */
export function DaypartsSection({ storeId, dayparts, canManage, from }: { storeId: string; dayparts: DaypartView[]; canManage: boolean; from?: 'hours' | 'menu' }) {
  const back = from ? <input type="hidden" name="from" value={from} /> : null;
  const active = dayparts.filter((d) => d.status === 'active');
  const retired = dayparts.filter((d) => d.status === 'retired');
  return (
    <section id="dayparts" className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center text-sm font-medium">
          Menu hours
          <SignalTip kind="help" label="Menu hours">
            Hours a price can follow. A price tied to hours is only on sale in them, and the cashier sees when it opens next.
          </SignalTip>
        </h2>
        {canManage && (
          <FormModal trigger="Add hours" triggerIcon={null} triggerVariant="secondary" title="Add menu hours" size="md">
            <form action={createDaypartAction} className="space-y-4">
              <input type="hidden" name="storeId" value={storeId} />
              {back}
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
      {active.length === 0 ? (
        <EmptyNote>No hours yet. Every price here applies all day.</EmptyNote>
      ) : (
        <ul className="divide-y divide-neutral-200 text-sm dark:divide-neutral-800">
          {active.map((d) => (
            <li key={d.id} className="space-y-2 py-4 first:pt-0">
              <div>
                <span className="font-medium">{d.name}</span>
                <span className="ml-2 tabular-nums">{windowText(d.start, d.end)}</span>
                <span className={`block text-xs ${MUTED}`}>{daysText(d.days)}</span>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <FormModal trigger="Edit" triggerVariant="secondary" triggerLabel={`Edit ${d.name} hours`} title={`Edit ${d.name}`} size="md">
                    <form action={updateDaypartAction} className="space-y-4">
                      <input type="hidden" name="storeId" value={storeId} />
                      {back}
                      <input type="hidden" name="daypartId" value={d.id} />
                      <DaypartFields d={d} />
                      <DialogActions>
                        <SubmitButton variant="primary">
                          Save
                        </SubmitButton>
                      </DialogActions>
                    </form>
                  </FormModal>
                  <RetireDaypart storeId={storeId} daypartId={d.id} name={d.name} from={from} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {retired.length > 0 && (
        <details className="text-sm">
          <summary className="inline-flex min-h-6 cursor-pointer items-center underline underline-offset-2">Retired hours ({retired.length})</summary>
          <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {retired.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className={MUTED}>
                  {d.name} · {windowText(d.start, d.end)} · {daysText(d.days)}
                </span>
                <Badge tone="closed" label="Retired" />
              </li>
            ))}
          </ul>
        </details>
      )}
      {!canManage && (
        <p className="text-xs text-neutral-500">Only an admin or this store&apos;s manager can change these hours.</p>
      )}
    </section>
  );
}
