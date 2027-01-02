// busiest-first: Tablets first, then Who can sign in here. (T-683)
import Link from 'next/link';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { TABLET_SETUP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { Badge, ConfirmDestructive, DialogActions, Field, FormModal, Input, RowActions, Select, Switch, SwitchField, Table, Td, Th, EmptyNote } from '@/components/ui';
import { TillsSection } from '../../admin/pos-tablets/TillsSection';
import { PendingSalesFence } from '../pos-tablet/PendingSalesFence';
import { unpairPosTabletAction } from '../pos-tablet/actions';
import { editTabletAction, setCashierLimitAction, setTabletClockAction, setTabletPosAction, setTabletStockroomAction } from './actions';
import { AddTablet, CLOCK_NEEDS_ADMIN } from './AddTablet';
import { StaffList } from './StaffList';
import type { StoreTabletsView, TabletRowView } from './lib';

/**
 * T-667 S5 / T-766 S1 - one store's card on the Tablets page: its tablets (a table), who can sign in on them, and Add tablet (the QR panel). Plain words only: never "terminal", "till",
 * "pair" or "approval login" on screen. Every button is at least 44 px tall (min-h-11); a state is a word and an icon, never colour alone.
 */
const PAGE = '/settings/tablets';
const BTN = 'min-h-11';

const when = (d: Date | null): string => (d ? formatBusinessDateTime(d) : 'never');

/** A state is a word and a mark: Badge carries a dot, the lock pill a padlock. Never colour alone. */
function StatePill({ tone, label }: { tone: 'success' | 'warning'; label: string }) {
  return <Badge tone={tone} label={label} className="whitespace-nowrap shrink-0" />;
}

/**
 * T-766 S1: one store's tablets as a TABLE (stacked rows on a phone, by the shared Table): No. - Name - POS switch - Clock switch - Stockroom switch (T-785 S3) - Last used - More (Edit and Remove, T-782) (T-766 S2 added Clock: administrators only; a manager sees it disabled, with the reason). One Edit per tablet: the name and the printer
 * paper save together, all or nothing. The POS switch is a submit button in its own form (the hidden field carries the value it should BECOME); off = cashier sign-in on that tablet is
 * refused and its cashier is signed out.
 */
function TabletsTable({ tablets, storeName, canClock }: { tablets: TabletRowView[]; storeName: string; canClock: boolean }) {
  return (
    <Table label={`Tablets at ${storeName}`} card={{ title: 'Name', subtitle: 'No.' }}>
      <thead>
        <tr>
          <Th>No.</Th>
          <Th>Name</Th>
          <Th>POS</Th>
          <Th>Clock</Th>
          <Th>Stockroom</Th>
          <Th>Last used</Th>
          <Th>
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {tablets.map((t) => (
          <tr key={t.id} data-tablet>
            <Td className="tabular-nums">
              <span className="max-md:before:content-['No._']">{t.tabletNo}</span>
            </Td>
            <Td>
              <div className="flex flex-wrap items-center gap-x-2">
                <span className="font-semibold text-ink">{t.label}</span>
                {t.state === 'unused' ? <StatePill tone="warning" label="Not used for 30 days" /> : null}
              </div>
              <p data-signed-in className="text-sm text-muted">
                Signed in: {t.signedIn ? `${t.signedIn.name} since ${when(t.signedIn.since)}` : 'nobody'}
                {t.register ? ` · Cash register ${t.register.terminalNo}` : ''}
              </p>
              {t.state === 'unused' ? <p className="text-sm text-warning-ink">Staff cannot sign in on it. Link it again.</p> : null}
            </Td>
            <Td>
              <form action={setTabletPosAction}>
                <input type="hidden" name="pairingId" value={t.id} />
                <input type="hidden" name="enabled" value={t.posEnabled ? 'off' : 'on'} />
                <Switch on={t.posEnabled} label={`POS on ${t.label}`} />
              </form>
            </Td>
            <Td>
              <form action={setTabletClockAction}>
                <input type="hidden" name="pairingId" value={t.id} />
                <input type="hidden" name="enabled" value={t.clockOn ? 'off' : 'on'} />
                <Switch on={t.clockOn} label={`Clock on ${t.label}`} blockedBecause={canClock ? null : CLOCK_NEEDS_ADMIN} />
              </form>
            </Td>
            <Td>
              <form action={setTabletStockroomAction}>
                <input type="hidden" name="pairingId" value={t.id} />
                <input type="hidden" name="enabled" value={t.stockroomEnabled ? 'off' : 'on'} />
                <Switch on={t.stockroomEnabled} label={`Stockroom on ${t.label}`} />
              </form>
            </Td>
            <Td>{when(t.lastUsedAt)}</Td>
            <Td>
              <RowActions
                more={{
                  name: t.label,
                  items: [
                    {
                      key: 'edit',
                      node: (
                        <FormModal trigger="Edit" title={`Edit ${t.label}`} size="md" triggerVariant="secondary" triggerClassName={BTN}>
                          <CheckedForm rules={TABLET_SETUP_RULES} action={editTabletAction} className="space-y-4 text-sm">
                            <input type="hidden" name="pairingId" value={t.id} />
                            <Field label="Name for this tablet" width="name" rule={TABLET_SETUP_RULES.label}>
                              <Input {...nativeAttrs(TABLET_SETUP_RULES.label)} defaultValue={t.label} autoComplete="off" />
                            </Field>
                            {t.register ? (
                              <>
                                <input type="hidden" name="paperSent" value="1" />
                                <PaperFields copies={t.register.copies} autoPrint={t.register.autoPrint} tableQr={t.register.tableQr} />
                              </>
                            ) : null}
                            <DialogActions>
                              <SubmitButton variant="primary">Save</SubmitButton>
                            </DialogActions>
                          </CheckedForm>
                        </FormModal>
                      ),
                    },
                    {
                      key: 'remove',
                      node: (
                        <form action={unpairPosTabletAction} className="contents">
                          <PendingSalesFence>
                            <input type="hidden" name="pairingId" value={t.id} />
                            <ConfirmDestructive tier="retype" label="Remove" showLabel consequence="Removes this tablet. Staff are signed out at once. Nothing is deleted." expectedName={t.label} />
                          </PendingSalesFence>
                        </form>
                      ),
                    },
                  ],
                }}
              />
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/** Copies, print-at-payment and the table QR (paper is the tablet's own, W-05); `setTerminalPrinter` authorizes `pair_pos_tablet` at the store and owns every rule. */
function PaperFields({ copies, autoPrint, tableQr }: { copies: number; autoPrint: boolean; tableQr: boolean }) {
  return (
    <>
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
      <span className="inline-flex items-center">
        <SwitchField name="autoPrintReceipt" defaultOn={autoPrint} label="Print automatically at payment" />
      </span>
      <span className="inline-flex items-center">
        <input type="hidden" name="autoPrintTableCodeSent" value="1" />
        <SwitchField name="autoPrintTableCode" defaultOn={tableQr} label="Print table QR when a table starts" />
      </span>
    </>
  );
}

export function StoreCard({ view, canClearLock, viewerId }: { view: StoreTabletsView; canClearLock: boolean; viewerId: string }) {
  const { store, tablets, earlier, staff, tills, clock, cashierLimit, canSetLimit, canClock } = view;
  const needPin = staff ? staff.filter((s) => s.status === 'no_pin').length : 0;
  return (
    <section data-store-card className="space-y-4 rounded-lg border border-surface-border p-4">
      <header className="flex flex-wrap items-baseline gap-x-4">
        <h2 className="text-lg font-semibold">{store.name}</h2>
        <p className="text-sm text-muted">
          {tablets.length === 0 ? 'No tablet' : `${tablets.length} ${tablets.length === 1 ? 'tablet' : 'tablets'}`}
          {staff ? ` · ${staff.length} staff${needPin > 0 ? `, ${needPin} ${needPin === 1 ? 'needs' : 'need'} a PIN` : ''}` : ''}
        </p>
      </header>

      <div className="grid gap-4">
        <div className="min-w-0 space-y-2">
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
                <SubmitButton variant="secondary" className={BTN}>
                  Save
                </SubmitButton>
              </form>
            ) : (
              <p>Cashier tablets signed in at once: {cashierLimit}</p>
            )}
            <p className="text-sm text-muted">When one more signs in, the tablet that signed in first is signed out.</p>
          </div>
          {tablets.length === 0 ? <EmptyNote>No tablet is linked to {store.name} yet. Press Add tablet.</EmptyNote> : <TabletsTable tablets={tablets} storeName={store.name} canClock={canClock} />}
          <AddTablet storeId={store.id} storeName={store.name} canClock={canClock} />
          {clock && clock.length > 0 ? (
            <div data-clock className="flex flex-wrap items-center gap-x-4 text-sm">
              <h4 className="font-medium">Clock-in tablets not linked here</h4>
              <span className="text-sm text-muted">
                {clock.map((c) => `${c.label} · ${c.activatedAt ? `last seen ${when(c.lastSeenAt)}` : 'Clock-in not finished'}`).join('; ')}
              </span>
              <Link href="/attendance/terminals" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">
                Manage clock-in tablets
              </Link>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 space-y-2">
          <h3 className="text-sm font-medium">Who can sign in here</h3>
          {staff === null ? (
            <p className="text-sm text-muted">You can see this store&apos;s tablets but not its staff.</p>
          ) : staff.length === 0 ? (
            <EmptyNote>Nobody works at {store.name} yet. Add staff first.</EmptyNote>
          ) : (
            <StaffList staff={staff} storeId={store.id} storeName={store.name} canClear={canClearLock} viewerId={viewerId} />
          )}
        </div>
      </div>

      <details data-advanced className="text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium">Advanced: cash registers and earlier tablets</summary>
        <div className="mt-2 space-y-4">
          <TillsSection store={store} tills={tills} returnTo={PAGE} />
          {earlier.length > 0 ? (
            <div className="space-y-1 text-sm text-muted">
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
