import Link from 'next/link';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { STAFF_PIN_RULES, TABLET_SETUP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { Badge, Button, ConfirmDestructive, DialogActions, Field, FormModal, Input, Select } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';
import { issuePinAction } from '../../staff/actions';
import { clearLockAction, setTillPrinterAction } from '../../admin/pos-tablets/actions';
import { TillsSection } from '../../admin/pos-tablets/TillsSection';
import { PendingSalesFence } from '../pos-tablet/PendingSalesFence';
import { unpairPosTabletAction } from '../pos-tablet/actions';
import { renameTabletAction } from './actions';
import type { StaffRowView, StoreTabletsView, TabletRowView } from './lib';

/**
 * T-667 S5 - one store's card on the Tablets page: its tablets, who can sign in on them, how to add one. Plain words only (spec section 5): never
 * "terminal", "till", "pair" or "approval login" on screen. Every button is at least 44 px tall (min-h-11); a state is a word and an icon, never colour alone.
 */
const PAGE = '/settings/tablets';
const BTN = 'min-h-11';

const when = (d: Date | null): string => (d ? formatBusinessDateTime(d) : 'never');

/** A state is a word and a mark: Badge carries a dot, the lock pill a padlock. Never colour alone. */
function StatePill({ tone, label }: { tone: 'success' | 'warning'; label: string }) {
  return <Badge tone={tone} label={label} className="whitespace-nowrap shrink-0" />;
}

function LockPill() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-danger-surface px-2.5 py-0.5 text-xs font-semibold text-danger">
      <ActionIcon name="lock" size={12} />
      Manager PIN locked
    </span>
  );
}

function TabletRow({ t, storeId }: { t: TabletRowView; storeId: string }) {
  return (
    <li data-tablet className="flex flex-col gap-3 rounded-[20px] border border-surface-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h4 className="text-base font-semibold text-ink">{t.label}</h4>
          <div className="flex flex-wrap gap-1.5">
            <Badge tone="info" label="Cashier" />
          </div>
        </div>
        {t.state === 'ready' ? <StatePill tone="success" label="In use" /> : <StatePill tone="warning" label="Not used for 30 days" />}
      </div>
      <p className="text-sm text-muted">
        {t.register ? `Cash register ${t.register.terminalNo} · ${t.register.paperMm} mm · ${t.register.copies} ${t.register.copies === 1 ? 'copy' : 'copies'}` : 'No cash register yet'}
        {' · '}Last used {t.lastUsedAt ? when(t.lastUsedAt) : 'never'}
      </p>
      {t.state === 'unused' ? <p className="text-sm text-warning">Staff cannot sign in on it. Set it up again on the tablet.</p> : null}
      <div className="flex flex-wrap gap-2">
        <FormModal trigger={<><ActionIcon name="edit" size={16} />Rename</>} triggerIcon={null} title={`Rename ${t.label}`} size="md" triggerVariant="secondary" triggerClassName={BTN}>
          <CheckedForm rules={TABLET_SETUP_RULES} action={renameTabletAction} className="space-y-3 text-sm">
            <input type="hidden" name="pairingId" value={t.id} />
            <Field label="Name for this tablet" width="name" rule={TABLET_SETUP_RULES.label}>
              <Input {...nativeAttrs(TABLET_SETUP_RULES.label)} defaultValue={t.label} autoComplete="off" />
            </Field>
            <DialogActions>
              <Button type="submit" variant="primary">
                Save
              </Button>
            </DialogActions>
          </CheckedForm>
        </FormModal>
        {t.register ? (
          <FormModal trigger="Printer paper" title={`Printer paper for ${t.label}`} size="md" triggerVariant="secondary" triggerClassName={BTN}>
            <form action={setTillPrinterAction} className="space-y-3 text-sm">
              <input type="hidden" name="returnTo" value={PAGE} />
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="terminalId" value={t.register.terminalId} />
              <PaperFields paperMm={t.register.paperMm} copies={t.register.copies} />
              <DialogActions>
                <Button type="submit" variant="primary">
                  Save
                </Button>
              </DialogActions>
            </form>
          </FormModal>
        ) : null}
        <form action={unpairPosTabletAction} className="contents">
          <PendingSalesFence>
            <input type="hidden" name="pairingId" value={t.id} />
            <ConfirmDestructive
              tier="retype"
              label="Remove tablet"
              showLabel
              consequence="Removes this tablet. Staff are signed out at once. Nothing is deleted."
              expectedName={t.label}
            />
          </PendingSalesFence>
        </form>
      </div>
    </li>
  );
}

/** Paper size and copies; `setTerminalPrinter` authorizes `pair_pos_tablet` at the store and owns every rule. */
function PaperFields({ paperMm, copies }: { paperMm: number; copies: number }) {
  return (
    <>
      <div role="radiogroup" aria-label="Paper" className="flex flex-wrap gap-x-4">
        {([58, 80] as const).map((mm) => (
          <label key={mm} className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm text-ink">
            <input type="radio" name="receiptPaperMm" value={mm} defaultChecked={paperMm === mm} className="h-4 w-4 accent-ink" />
            {mm} mm
          </label>
        ))}
      </div>
      <label className="inline-flex items-center gap-2 text-sm text-ink">
        Copies
        <Select name="receiptCopies" defaultValue={String(copies)} aria-label="Copies">
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      </label>
    </>
  );
}

function StaffRow({ s, storeId, canClear, viewerId }: { s: StaffRowView; storeId: string; canClear: boolean; viewerId: string }) {
  return (
    <li data-staff className="flex flex-col gap-2 rounded-[20px] border border-surface-border bg-surface p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-14 text-center" aria-label={s.employeeId ? `Employee ID ${s.employeeId}` : 'No Employee ID'}>
          <p className="text-3xl font-semibold tabular-nums text-ink">{s.employeeId ?? '–'}</p>
          <p className="text-xs uppercase tracking-wide text-muted">Employee ID</p>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-base font-semibold text-ink">{s.name}</p>
          {s.positions ? <p className="text-sm text-muted">{s.positions}</p> : null}
          {s.employeeId === null ? <p className="text-xs text-muted">Signs in with Manager sign-in (email), not Employee ID.</p> : null}
          <div className="flex flex-wrap gap-1.5">
            {s.jobs.map((j) => (
              <Badge key={j} tone="info" label={j} />
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {s.status === 'ready' ? <StatePill tone="success" label="Ready" /> : null}
        {s.status === 'no_pin' ? <StatePill tone="warning" label="No PIN yet" /> : null}
        {s.status === 'cannot' ? <StatePill tone="warning" label="Cannot use the POS" /> : null}
        {s.locked.capped ? <LockPill /> : null}
      </div>
      {s.status === 'cannot' ? (
        <p className="text-sm text-muted">
          Their position does not allow it.{' '}
          <Link href={`/staff/${s.employmentId}`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">
            Open staff page
          </Link>
        </p>
      ) : null}
      {s.status === 'no_pin' ? (
        <FormModal trigger="Issue PIN" title={`Issue a PIN for ${s.name}`} size="md" triggerVariant="secondary" triggerClassName={BTN}>
          <CheckedForm rules={STAFF_PIN_RULES} action={issuePinAction} className="space-y-3 text-sm">
            <input type="hidden" name="employmentId" value={s.employmentId} />
            <input type="hidden" name="returnTo" value={PAGE} />
            <Field label="PIN (6 digits)" rule={STAFF_PIN_RULES.pin} width="short">
              <Input {...nativeAttrs(STAFF_PIN_RULES.pin)} placeholder="000000" className="font-mono" />
            </Field>
            <DialogActions>
              <Button type="submit" variant="primary">
                Issue PIN
              </Button>
            </DialogActions>
          </CheckedForm>
        </FormModal>
      ) : null}
      {s.locked.capped ? (
        <div className="space-y-2">
          <p data-locked className="text-sm text-danger">
            Five wrong manager PINs on {s.locked.cappedAt ? formatBusinessDateTime(s.locked.cappedAt) : 'earlier today'}. It lifts by itself after 24 hours.
          </p>
          {canClear && s.personId !== viewerId ? (
            <form action={clearLockAction}>
              <input type="hidden" name="personId" value={s.personId} />
              <input type="hidden" name="storeId" value={storeId} />
              <Button type="submit" variant="primary" className="min-h-11">
                Clear the lock
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted">An administrator can clear it.</p>
          )}
        </div>
      ) : null}
    </li>
  );
}

export function StoreCard({ view, canClearLock, viewerId }: { view: StoreTabletsView; canClearLock: boolean; viewerId: string }) {
  const { store, tablets, earlier, staff, tills, clock } = view;
  const needPin = staff ? staff.filter((s) => s.status === 'no_pin').length : 0;
  return (
    <section data-store-card className="space-y-4 rounded-lg border border-surface-border p-4">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">{store.name}</h2>
        <p className="text-sm text-muted">
          {tablets.length === 0 ? 'No tablet' : `${tablets.length} ${tablets.length === 1 ? 'tablet' : 'tablets'}`}
          {staff ? ` · ${staff.length} staff${needPin > 0 ? `, ${needPin} ${needPin === 1 ? 'needs' : 'need'} a PIN` : ''}` : ''}
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <h3 className="font-medium">Tablets</h3>
          {tablets.length === 0 ? (
            <p className="text-sm text-muted">No tablet is set up for {store.name} yet. Follow the three steps below.</p>
          ) : (
            <ul className="space-y-3">
              {tablets.map((t) => (
                <TabletRow key={t.id} t={t} storeId={store.id} />
              ))}
            </ul>
          )}
          {clock && clock.length > 0 ? (
            <div data-clock className="space-y-1 text-sm">
              <h4 className="font-medium">Clock-in tablets</h4>
              <ul className="space-y-1 text-muted">
                {clock.map((c) => (
                  <li key={c.id}>
                    {c.label} · {c.activatedAt ? `last seen ${when(c.lastSeenAt)}` : 'Clock-in not finished'}
                  </li>
                ))}
              </ul>
              <Link href="/attendance/terminals" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">
                Manage clock-in tablets
              </Link>
            </div>
          ) : null}
        </div>

        <div className="space-y-3">
          <h3 className="font-medium">Who can sign in here</h3>
          {staff === null ? (
            <p className="text-sm text-muted">You can see this store&apos;s tablets but not its staff.</p>
          ) : staff.length === 0 ? (
            <p className="text-sm text-muted">Nobody works at {store.name} yet. Add staff first.</p>
          ) : (
            <ul className="space-y-3">
              {staff.map((s) => (
                <StaffRow key={s.employmentId} s={s} storeId={store.id} canClear={canClearLock} viewerId={viewerId} />
              ))}
            </ul>
          )}
        </div>
      </div>

      <div data-add-tablet className="space-y-2 rounded-lg border border-dashed border-surface-border p-4 text-sm">
        <h3 className="font-medium">Add a tablet</h3>
        <ol className="list-decimal space-y-1 pl-5">
          <li>On the tablet, install the SharEat POS app and open it.</li>
          <li>Tap Set up this tablet and sign in with your email.</li>
          <li>Choose {store.name} and give the tablet a name. Tap Done.</li>
        </ol>
        <p className="text-xs text-muted">This is done on the tablet itself. It cannot be done from here.</p>
      </div>

      <details data-advanced className="text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium">Advanced: cash registers and earlier tablets</summary>
        <div className="mt-3 space-y-4">
          <TillsSection store={store} tills={tills} returnTo={PAGE} />
          {earlier.length > 0 ? (
            <div className="space-y-1 text-xs text-muted">
              <h4 className="text-sm font-medium text-ink">Earlier tablets ({earlier.length})</h4>
              <ul className="space-y-1">
                {earlier.map((r) => (
                  <li key={r.id}>
                    {r.label} — set up by {r.pairedByName} on {when(r.pairedAt)}, last used {when(r.lastUsedAt)}, removed {when(r.revokedAt)}.
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </details>
    </section>
  );
}
