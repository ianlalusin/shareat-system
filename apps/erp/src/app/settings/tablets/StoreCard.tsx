// busiest-first: Tablets first, then Who can sign in here. (T-683)
import Link from 'next/link';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { TABLET_SETUP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { Badge, Button, ConfirmDestructive, DialogActions, Field, FormModal, Input, Select } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';
import { setTillPrinterAction } from '../../admin/pos-tablets/actions';
import { TillsSection } from '../../admin/pos-tablets/TillsSection';
import { PendingSalesFence } from '../pos-tablet/PendingSalesFence';
import { unpairPosTabletAction } from '../pos-tablet/actions';
import { renameTabletAction, setCashierLimitAction } from './actions';
import { StaffList } from './StaffList';
import type { StoreTabletsView, TabletRowView } from './lib';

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

function TabletRow({ t, storeId }: { t: TabletRowView; storeId: string }) {
  return (
    <li data-tablet className="space-y-0.5 border-b border-surface-border py-1.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="text-sm font-semibold text-ink">{t.label}</h4>
        <Badge tone="info" label="Cashier" />
        {t.state === 'ready' ? <StatePill tone="success" label="In use" /> : <StatePill tone="warning" label="Not used for 30 days" />}
        <div className="ml-auto flex flex-wrap items-center gap-2">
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
              <PaperFields paperMm={t.register.paperMm} copies={t.register.copies} autoPrint={t.register.autoPrint} />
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
      </div>
      <p data-signed-in className="text-xs text-ink">
        <span className="font-semibold">Signed in now:</span> {t.signedIn ? `${t.signedIn.name} since ${when(t.signedIn.since)}` : 'Nobody'}
      </p>
      <p className="text-xs text-muted">
        {t.register ? `Cash register ${t.register.terminalNo} · ${t.register.paperMm} mm · ${t.register.copies} ${t.register.copies === 1 ? 'copy' : 'copies'} · ${t.register.autoPrint ? 'prints at payment' : 'prints on tap'}` : 'No cash register yet'}
        {' · '}Last used {t.lastUsedAt ? when(t.lastUsedAt) : 'never'}
        {t.state === 'unused' ? <span className="text-warning-ink"> · Staff cannot sign in on it. Set it up again on the tablet.</span> : null}
      </p>
    </li>
  );
}

/** Paper size and copies; `setTerminalPrinter` authorizes `pair_pos_tablet` at the store and owns every rule. */
function PaperFields({ paperMm, copies, autoPrint }: { paperMm: number; copies: number; autoPrint: boolean }) {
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
      <label className="inline-flex items-center gap-2 text-sm text-ink">
        Print automatically at payment
        <Select name="autoPrintReceipt" defaultValue={autoPrint ? 'on' : 'off'} aria-label="Print automatically at payment">
          <option value="off">No</option>
          <option value="on">Yes</option>
        </Select>
      </label>
    </>
  );
}

export function StoreCard({ view, canClearLock, viewerId }: { view: StoreTabletsView; canClearLock: boolean; viewerId: string }) {
  const { store, tablets, earlier, staff, tills, clock, cashierLimit, canSetLimit } = view;
  const needPin = staff ? staff.filter((s) => s.status === 'no_pin').length : 0;
  return (
    <section data-store-card className="space-y-3 rounded-lg border border-surface-border p-3">
      <header className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-lg font-semibold">{store.name}</h2>
        <p className="text-sm text-muted">
          {tablets.length === 0 ? 'No tablet' : `${tablets.length} ${tablets.length === 1 ? 'tablet' : 'tablets'}`}
          {staff ? ` · ${staff.length} staff${needPin > 0 ? `, ${needPin} ${needPin === 1 ? 'needs' : 'need'} a PIN` : ''}` : ''}
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Tablets</h3>
          <div data-cashier-limit className="text-sm">
            {canSetLimit ? (
              <form action={setCashierLimitAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="storeId" value={store.id} />
                <label className="flex flex-col gap-1">
                  Cashier tablets signed in at once
                  <Select name="limit" defaultValue={String(cashierLimit)} aria-label="Cashier tablets signed in at once">
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </label>
                <Button type="submit" variant="secondary" className={BTN}>
                  Save
                </Button>
              </form>
            ) : (
              <p>Cashier tablets signed in at once: {cashierLimit}</p>
            )}
            <p className="text-xs text-muted">When one more signs in, the tablet that signed in first is signed out.</p>
          </div>
          {tablets.length === 0 ? (
            <p className="text-sm text-muted">No tablet is set up for {store.name} yet. Follow the three steps below.</p>
          ) : (
            <ul>
              {tablets.map((t) => (
                <TabletRow key={t.id} t={t} storeId={store.id} />
              ))}
            </ul>
          )}
          {clock && clock.length > 0 ? (
            <div data-clock className="flex flex-wrap items-center gap-x-3 text-sm">
              <h4 className="font-medium">Clock-in tablets</h4>
              <span className="text-xs text-muted">
                {clock.map((c) => `${c.label} · ${c.activatedAt ? `last seen ${when(c.lastSeenAt)}` : 'Clock-in not finished'}`).join('; ')}
              </span>
              <Link href="/attendance/terminals" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">
                Manage clock-in tablets
              </Link>
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">Who can sign in here</h3>
          {staff === null ? (
            <p className="text-sm text-muted">You can see this store&apos;s tablets but not its staff.</p>
          ) : staff.length === 0 ? (
            <p className="text-sm text-muted">Nobody works at {store.name} yet. Add staff first.</p>
          ) : (
            <StaffList staff={staff} storeId={store.id} storeName={store.name} canClear={canClearLock} viewerId={viewerId} />
          )}
        </div>
      </div>

      <details data-add-tablet open={tablets.length === 0} className="text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium">Set up another tablet</summary>
        <div className="space-y-1 pb-2">
          <ol className="list-decimal space-y-0.5 pl-5">
            <li>On the tablet, install the SharEat POS app and open it.</li>
            <li>Tap Set up this tablet and sign in with your email.</li>
            <li>Choose {store.name}, give the tablet a name and keep "Another tablet". Tap Done.</li>
          </ol>
          <p className="text-xs text-muted">This is done on the tablet itself. It cannot be done from here.</p>
        </div>
      </details>

      <details data-advanced className="text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium">Advanced: cash registers and earlier tablets</summary>
        <div className="mt-2 space-y-3">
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
