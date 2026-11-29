import { formatBusinessDateTime } from '@shareat/core/datetime';
import { clearLockAction, registerTabletAction, revokeTabletAction } from '../../admin/pos-tablets/actions';
import { deviceTail, revokeConfirmName, type PosTabletLinkView, type PosTabletsView, type TerminalLockView } from '../../admin/pos-tablets/lib';
import { CheckedForm } from '@/components/forms';
import { POS_TABLET_REGISTER_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, Banner, Button, ConfirmDestructive, DialogActions, Field, FormGrid, FormModal, Input, Select } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';

const CARD = 'flex flex-col gap-3 rounded-[20px] border border-surface-border bg-surface p-4';

const when = (d: Date | null): string => (d ? formatBusinessDateTime(d) : 'never');

function LinkLine({ link }: { link: PosTabletLinkView }) {
  return (
    <>
      Terminal {link.terminalNo}, tablet ending <span title={link.deviceId} className="font-mono">{deviceTail(link.deviceId)}</span>, signs in
      as {link.terminalPersonName}. Linked on {when(link.createdAt)} by {link.createdByName ?? 'unknown'}.
    </>
  );
}

/** T-582: the approval lock as a pill. A word and, when locked, a padlock: never colour alone. */
function LockPill({ locked }: { locked: boolean }) {
  if (!locked) return <Badge tone="success" label="Approvals ready" className="whitespace-nowrap shrink-0" />;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-danger-surface px-2.5 py-0.5 text-xs font-semibold text-danger">
      <ActionIcon name="lock" size={12} />
      Approvals locked
    </span>
  );
}

/** T-582: the lock line and its Clear the lock form, inside the card of the login that is locked (every login keeps it). */
function LockBlock({ lock, storeId }: { lock: TerminalLockView; storeId: string }) {
  if (!lock.capped) return null;
  return (
    <div className="space-y-2">
      <p data-locked className="text-sm text-danger">
        Locked since {when(lock.cappedAt)}. It lifts by itself after 24 hours.
      </p>
      <form action={clearLockAction}>
        <input type="hidden" name="personId" value={lock.personId} />
        <input type="hidden" name="storeId" value={storeId} />
        <Button type="submit" variant="primary">
          Clear the lock
        </Button>
      </form>
    </div>
  );
}

/**
 * T-655: the approval logins of ONE store, on the merged POS tablets page (they were on `/admin/pos-tablets`, T-505 / T-582). A POS v2 tablet approves refunds only once an
 * admin links its device id to the store's terminal person; this section registers and revokes that link and clears a locked login. The page draws it only for a store
 * where the viewer holds `provision_clock_terminal`; every action authorizes again at the store. Not the clock-in terminal screen (`/attendance/terminals`).
 */
export function ApprovalLoginsSection({ store, data }: { store: { id: string; name: string }; data: PosTabletsView }) {
  const { active, revoked, terminals } = data;
  const activeLock = active ? terminals.find((t) => t.personId === active.terminalPersonId) : undefined;
  const otherLogins = terminals.filter((t) => t.personId !== active?.terminalPersonId);
  return (
    <section data-approval-logins className="space-y-3 rounded-lg border border-surface-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">Approval logins</h3>
        <FormModal trigger="+ Register tablet" title="Register a tablet" size="md">
          {terminals.length === 0 ? (
            <p data-no-terminal className="text-sm text-neutral-600 dark:text-neutral-400">
              {store.name} has no tablet login yet. Ask the system administrator to set one up for this store. It will appear here
              afterwards.
            </p>
          ) : (
            <CheckedForm rules={POS_TABLET_REGISTER_RULES} action={registerTabletAction} className="space-y-3 text-sm">
              <input type="hidden" name="storeId" value={store.id} />
              {active && (
                <Banner tone="warning">
                  This replaces the tablet ending {deviceTail(active.deviceId)}. That tablet stops working for approvals.
                </Banner>
              )}
              <FormGrid layout="fields">
                <Field label="Device id" width="full" span="full" rule={POS_TABLET_REGISTER_RULES.deviceId}>
                  <Input {...nativeAttrs(POS_TABLET_REGISTER_RULES.deviceId)} className="w-full" placeholder="Paste from the tablet: Settings, Terminal, Copy" autoComplete="off" />
                </Field>
                <Field label="Terminal number (1 to 99)" width="name" rule={POS_TABLET_REGISTER_RULES.terminalNo}>
                  <Input {...nativeAttrs(POS_TABLET_REGISTER_RULES.terminalNo)} defaultValue="1" />
                </Field>
                <Field label="Tablet login" width="name">
                  <Select name="terminalPersonId">
                    {terminals.map((t) => (
                      <option key={t.personId} value={t.personId}>
                        {t.displayName}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>
              <DialogActions>
                <Button type="submit" variant="primary">
                  Register tablet
                </Button>
              </DialogActions>
            </CheckedForm>
          )}
        </FormModal>
      </div>
      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        Let a tablet ask a manager to approve refunds. Five wrong manager PINs in a day lock a tablet&apos;s refund approvals. The lock lifts by itself after 24 hours.
      </p>
      {!active && terminals.length > 0 && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">No tablet is linked to {store.name} yet.</p>
      )}
      {!active && terminals.length === 0 ? (
        <div className={CARD}>
          <p data-no-terminal className="text-sm text-neutral-600 dark:text-neutral-400">
            {store.name} has no tablet login yet. Ask the system administrator to set one up for this store. It will appear here
            afterwards.
          </p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {active && (
            <li data-active-link className={CARD}>
              <div className="flex items-start justify-between gap-3">
                <h4 className="text-base font-semibold text-ink">Terminal {active.terminalNo}</h4>
                <LockPill locked={!!activeLock?.capped} />
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted">Tablet</dt>
                <dd title={active.deviceId} className="font-mono">
                  {deviceTail(active.deviceId)}
                </dd>
                <dt className="text-muted">Signs in as</dt>
                <dd>{active.terminalPersonName}</dd>
                <dt className="text-muted">Linked</dt>
                <dd>
                  {when(active.createdAt)} by {active.createdByName ?? 'unknown'}
                </dd>
              </dl>
              {activeLock && <LockBlock lock={activeLock} storeId={store.id} />}
              <form action={revokeTabletAction} className="space-y-2 border-t border-surface-border pt-3">
                <input type="hidden" name="linkId" value={active.id} />
                <input type="hidden" name="storeId" value={store.id} />
                <ConfirmDestructive
                  tier="retype"
                  label="Revoke tablet link"
                  consequence="Refund approvals on this tablet stop until a tablet is registered again. Nothing is deleted."
                  expectedName={revokeConfirmName(active.terminalNo)}
                />
              </form>
            </li>
          )}
          {otherLogins.map((t) => (
            <li key={t.personId} className={CARD}>
              <div className="flex items-start justify-between gap-3">
                <h4 className="text-base font-semibold text-ink">{t.displayName}</h4>
                <LockPill locked={t.capped} />
              </div>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">No tablet is linked to this login.</p>
              <LockBlock lock={t} storeId={store.id} />
            </li>
          ))}
        </ul>
      )}
      {revoked.length > 0 && (
        <details className="text-xs text-neutral-500 dark:text-neutral-400">
          <summary className="inline-flex min-h-6 cursor-pointer items-center">Earlier approval logins ({revoked.length})</summary>
          <ul className="mt-2 space-y-1">
            {revoked.map((r) => (
              <li key={r.id}>
                <LinkLine link={r} /> Ended {when(r.revokedAt)} by {r.revokedByName ?? 'unknown'}.
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
