import { storePageScope } from '@/lib/store-scope';
import { addShiftDays, previewDefaultConfig, toShiftDay } from '@shareat/domain';
import { AuthorizationError, can } from '@shareat/auth';
import type { AttendanceConfigRow } from '@shareat/db';
import { serverFailureSentence } from '@/lib/server-failure';
import { addLeaveTypeAction, createAttendanceConfigAction, saveLeaveCapAction, setLeaveTypeActiveAction, updateAttendanceConfigAction } from './actions';
import { leaveSettingsFor, liveConfigFor, withOrgPrincipal } from './lib';
import { PolicyFields } from './PolicyFields';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { CheckedForm, EditableRecord, RecordSummary } from '@/components/forms';
import { SETTINGS_ATTENDANCE_POLICY_RULES, SETTINGS_LEAVE_CAP_RULES, SETTINGS_LEAVE_KIND_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { DialogActions, EmptyState, Field, FlashBanner, FormGrid, FormModal, Input, Select, SwitchField, Table, Td, Th } from '@/components/ui';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { withFlash } from '@/lib/flash';
import { typedFor, type TypedView } from '@/lib/keep-typing';
import { ATTENDANCE_POLICY } from './typed-forms';
import { decisionPointMinutes, formatDecisionPoint } from './hours-first';

export const metadata = { title: 'Attendance & payroll settings — Shareat System' };
export const dynamic = 'force-dynamic';

const OVERTIME_WORDS = { multiplier: 'Times the hourly rate', fixed: 'Flat pesos per hour' } as const;
const TIME_MODE_WORDS = { open: 'Open, free clock in and out', fixed: 'Fixed, posted shift grid', hours_first: 'Hours first, the shift is read from the clock-out' } as const;
const LATE_WORDS = { record_only: 'Recorded only, no money', charge_per_minute: 'Charged per minute', infraction: 'Points only, no money' } as const;
const PERIOD_WORDS = { monthly: 'Monthly', semi_monthly: 'Twice a month', weekly: 'Weekly' } as const;

/** T-589 B2: the live policy in words, shown while the card is locked. The edit form below still carries every field. */
function policySummary(cfg: NonNullable<Awaited<ReturnType<typeof liveConfigFor>>>) {
  const fixedPay = cfg.payoutMode === 'fixed_days';
  return [
    { label: 'Live since', value: formatBusinessDayLong(cfg.effectiveFrom) },
    { label: 'Required hours per shift', value: `${cfg.requiredHoursPerShift} h (half day ${cfg.halfDayHours} h)` },
    ...(cfg.timeMode === 'hours_first' ? [{ label: 'A day counts as whole from', value: formatDecisionPoint(decisionPointMinutes(cfg.halfDayHours, cfg.requiredHoursPerShift)) }] : []),
    { label: 'Time mode', value: TIME_MODE_WORDS[cfg.timeMode] },
    { label: 'Overtime', value: cfg.overtimeMode === 'fixed' ? `${OVERTIME_WORDS.fixed}: ${cfg.overtimeFixedHourly ?? '-'}` : `${OVERTIME_WORDS.multiplier}: ${cfg.overtimeMultiplier}` },
    { label: 'Night differential', value: cfg.nightDiffEnabled ? `${cfg.nightDiffMultiplier} x, from ${cfg.nightDiffStartHour}:00 to ${cfg.nightDiffEndHour}:00` : 'Off' },
    { label: 'Holiday multipliers', value: `Regular ${cfg.holidayRegularMultiplier}, special non-working ${cfg.holidaySpecialNonWorkingMultiplier}, special working ${cfg.holidaySpecialWorkingMultiplier}` },
    { label: 'Late policy', value: `${LATE_WORDS[cfg.latePolicy]}${cfg.latePolicy === 'charge_per_minute' ? ` (${cfg.lateChargePerMinute} a minute)` : ''}, ${cfg.lateGraceMinutes} min grace` },
    ...(cfg.timeMode === 'hours_first' ? [{ label: 'Short day a manager must confirm', value: `${cfg.shortConfirmThresholdMinutes} min or less` }] : []),
    { label: 'Pay periods', value: `${PERIOD_WORDS[cfg.payrollPeriodType]}${cfg.payrollPeriodType === 'semi_monthly' ? `, cut-off day ${cfg.semiMonthlyCutoffDay}` : ''}` },
    { label: 'Payout', value: fixedPay ? `On day ${cfg.payoutDays.join(' and ')} of the month` : `${cfg.payoutLagDays} days after the period ends` },
    { label: 'Auto clock-out', value: cfg.autoClockOutHour === null ? 'Never' : `${cfg.autoClockOutHour}:00` },
  ];
}

/**
 * The Set up form re-fills from what was typed before a refused save. The edit form does that in the browser (EditableRecord); a plain CheckedForm has no such consumer,
 * so the typed text is laid over the defaults here, on the server. Text stays text (the boxes take strings); an unticked box is simply absent from the typing.
 */
function withTyped(defaults: AttendanceConfigRow, typed: TypedView | null): AttendanceConfigRow {
  if (!typed || typed.kind !== 'typed') return defaults;
  const out: Record<string, unknown> = { ...defaults };
  for (const [name, base] of Object.entries(defaults as unknown as Record<string, unknown>)) {
    if (name === 'effectiveFrom') continue;
    const raw = typed.fields[name];
    if (raw === undefined) {
      if (typeof base === 'boolean') out[name] = false;
      continue;
    }
    const list = Array.isArray(raw) ? raw : [raw];
    const first = list[0] ?? '';
    out[name] = typeof base === 'boolean' ? list.includes('on') : Array.isArray(base) ? first.split(',').map((x) => x.trim()) : first;
  }
  const from = typed.fields.effectiveFrom;
  if (from !== undefined) out.effectiveFrom = Array.isArray(from) ? (from[0] ?? '') : from;
  return out as unknown as AttendanceConfigRow;
}

interface SearchParams {
  store?: string;
  ok?: string;
  error?: string;
}

/**
 * `/settings/attendance`. T-201.
 *
 * ⭐ This screen adds no new rule — every field here is already a column
 * `store_attendance_config` carries and `supersedeConfig` (T-155) already writes, transactionally,
 * authorized, refusing a backdate over adjudicated days. The gap this closes is that until today
 * the only way to change one was an engineer writing a migration — which happened twice this week
 * (T-197, DEF-119).
 */
const DESCRIPTION = (
  <>
    One policy per store, starting from a day you choose. A change never rewrites a day already
    worked. See the result on{' '}
    <a href="/payroll" className="underline">
      Payroll
    </a>
    .
  </>
);

export default async function AttendanceSettingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-771 S1: the page shows the top-bar store, or says it cannot (stores = where this viewer holds the route's word).
  const scope = await storePageScope('/settings/attendance', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  if (!storeId) {
    return (
      <Page density="table" className="space-y-4" title="Attendance & payroll settings" description={DESCRIPTION}>
        <EmptyState illustration="magnifier" title="No stores yet" body="Create a store under Stores first. An attendance policy belongs to a store." />
      </Page>
    );
  }

  const cfg = await liveConfigFor(actor.orgId, storeId);
  const defaultEffectiveFrom = addShiftDays(toShiftDay(), 1);
  // T-771 A: a store with no policy gets the defaults the seed WOULD insert (one place for them), starting today (Manila).
  // Only a manager who runs this store's settings sees the form (and the defaults are read only for them); `createFirstConfig` holds the gate either way.
  const canSetUp = cfg ? false : await withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_store_settings', { storeId }));
  // Editing a live policy is its own key (manage_store_settings at this store); a viewer without it still sees the summary.
  const canEditPolicy = cfg ? await withOrgPrincipal(actor.orgId, (tx) => canAct(tx, actor, 'settings/attendance/actions.ts:updateAttendanceConfigAction', storeId)) : false;
  const defaults = cfg || !canSetUp ? null : await withOrgPrincipal(actor.orgId, (tx) => previewDefaultConfig(tx, { orgId: actor.orgId, storeId }));
  const setUpValues = defaults ? withTyped(defaults, typedFor(sp, ATTENDANCE_POLICY, storeId, actor.personId)) : null;
  // T-663 S-15: no manage_attendance here = no leave panel (normal). Any other failure is logged once and SAID on the page, not shown as an empty panel.
  let leaveFailure: string | null = null;
  const leave = await leaveSettingsFor(actor, storeId).catch((err: unknown) => {
    if (err instanceof AuthorizationError) return null;
    leaveFailure = serverFailureSentence(err);
    return null;
  });
  const canManageLeaveKinds = leave
    ? await withOrgPrincipal(actor.orgId, (tx) => canAct(tx, actor, 'settings/attendance/actions.ts:addLeaveTypeAction'))
    : false;

  return (
    <Page density="table" title="Attendance & payroll settings" description={DESCRIPTION}>

      <FlashBanner flash={sp} />

      {!cfg ? (
        !canSetUp ? (
          <p className="text-sm">This store has no attendance policy yet. A manager who runs store settings can set it up.</p>
        ) : defaults && setUpValues ? (
          <section className="space-y-4">
            <p className="text-sm">This store has no attendance policy yet. Set it up below.</p>
            <CheckedForm rules={SETTINGS_ATTENDANCE_POLICY_RULES} action={createAttendanceConfigAction} className="space-y-4">
              <input type="hidden" name="storeId" value={storeId} />
              <PolicyFields values={setUpValues} effectiveFrom={
                  <FormGrid>
                    <Field label="Effective from" rule={SETTINGS_ATTENDANCE_POLICY_RULES.effectiveFrom} hint={'Today or later.'}>
                    <Input {...nativeAttrs(SETTINGS_ATTENDANCE_POLICY_RULES.effectiveFrom)} type="date" defaultValue={setUpValues.effectiveFrom} className="w-full" />
                  </Field>
                  </FormGrid>
                } />
              <DialogActions>
                <SubmitButton variant="primary" title="Set up this store's attendance policy" aria-label="Set up this store's attendance policy">Set up</SubmitButton>
              </DialogActions>
            </CheckedForm>
          </section>
        ) : (
          <EmptyState size="sm" illustration="truck" title="This store has no attendance policy yet. Reload the page." />
        )
      ) : !canEditPolicy ? (
        <RecordSummary rows={policySummary(cfg)} />
      ) : (
        <EditableRecord action={updateAttendanceConfigAction} label="attendance policy" summary={policySummary(cfg)} hidden={{ storeId }} typed={typedFor(sp, ATTENDANCE_POLICY, storeId, actor.personId)} rules={SETTINGS_ATTENDANCE_POLICY_RULES}>
          <PolicyFields
            values={cfg}
            effectiveFrom={
              <FormGrid>
                <Field label="Effective from" rule={SETTINGS_ATTENDANCE_POLICY_RULES.effectiveFrom} hint={<>Must be after {formatBusinessDayLong(cfg.effectiveFrom)} (the policy in force now) and cannot fall on or before a day that is already settled.</>}>
                    <Input {...nativeAttrs(SETTINGS_ATTENDANCE_POLICY_RULES.effectiveFrom)} type="date" defaultValue={defaultEffectiveFrom} className="w-full" />
                  </Field>
              </FormGrid>
            }
          />
        </EditableRecord>
      )}

      {leaveFailure && (
        <p role="alert" className="rounded border border-red-300 p-2 text-sm text-red-700 dark:border-red-800 dark:text-red-300">
          Leave limits could not be loaded. {leaveFailure}
        </p>
      )}

      {leave && (
        <section id={`store-${storeId}`} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Leave limits</h2>
            <FormModal trigger="+ Leave limit" triggerLabel="Leave limit (set one)" title="Set a leave limit" size="md">
              <CheckedForm rules={SETTINGS_LEAVE_CAP_RULES} action={saveLeaveCapAction} className="space-y-4">
                <input type="hidden" name="storeId" value={storeId} />
                <FormGrid>
                  <Field label="Kind of leave">
                    <Select name="leaveType" className="mt-1 w-full">
                      {leave.kinds
                        .filter((k) => k.active)
                        .map((k) => (
                          <option key={k.code} value={k.code}>
                            {k.label}
                          </option>
                        ))}
                    </Select>
                  </Field>
                  <Field label="Applies to" hint="The whole business needs an administrator.">
                    <Select name="scope" defaultValue="store" className="mt-1 w-full">
                      <option value="store">This store</option>
                      {canManageLeaveKinds && <option value="org">The whole business</option>}
                    </Select>
                  </Field>
                  <Field label="Only for position">
                    <Select name="positionId" defaultValue="" className="mt-1 w-full">
                      <option value="">Any position</option>
                      {leave.positions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Days per month" hint="Empty = no limit." rule={SETTINGS_LEAVE_CAP_RULES.monthlyCap}>
                    <Input {...nativeAttrs(SETTINGS_LEAVE_CAP_RULES.monthlyCap)} className="mt-1 w-full" />
                  </Field>
                  <Field label="Days per year" hint="Empty = no limit." rule={SETTINGS_LEAVE_CAP_RULES.yearlyCap}>
                    <Input {...nativeAttrs(SETTINGS_LEAVE_CAP_RULES.yearlyCap)} className="mt-1 w-full" />
                  </Field>
                </FormGrid>
                <DialogActions>
                  <SubmitButton variant="primary" title="Save leave limit" aria-label="Save leave limit">Save</SubmitButton>
                </DialogActions>
              </CheckedForm>
            </FormModal>
          </div>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            How many days of each kind a person may take in a month and in a year. Empty means no limit. The most specific row wins.
            Maternity and paternity ignore these limits. A kind required by law cannot go below its legal days.
          </p>
          {leave.caps.length > 0 && (
            <ul className="space-y-1 text-sm">
              {leave.caps.map((c) => (
                <li key={c.id} className="flex flex-wrap justify-between gap-2 border-t border-surface-border py-2">
                  <span>
                    {leave.kinds.find((k) => k.code === c.leaveType)?.label ?? c.leaveType}
                    <span className="text-neutral-500">
                      {' · '}
                      {c.storeId ? 'this store' : 'whole business'}
                      {c.positionId ? ` · ${leave.positions.find((p) => p.id === c.positionId)?.name ?? 'a position'}` : ''}
                    </span>
                  </span>
                  <span className="tabular-nums">
                    {c.monthlyCap ?? 'no limit'} a month · {c.yearlyCap ?? 'no limit'} a year
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Kinds of leave</h3>
            <ActionGate allowed={canManageLeaveKinds}>
              <FormModal trigger="+ Add" triggerLabel="Add kind of leave" title="Add a kind of leave" description="Administrators only." size="md">
                <CheckedForm rules={SETTINGS_LEAVE_KIND_RULES} action={addLeaveTypeAction} className="space-y-4">
                  <input type="hidden" name="storeId" value={storeId} />
                  <FormGrid>
                    <Field label="Name" rule={SETTINGS_LEAVE_KIND_RULES.label}>
                      <Input {...nativeAttrs(SETTINGS_LEAVE_KIND_RULES.label)} className="mt-1 w-full" />
                    </Field>
                    <Field label="Short code" hint="Letters, digits, underscores. Cannot be changed." rule={SETTINGS_LEAVE_KIND_RULES.code}>
                      <Input {...nativeAttrs(SETTINGS_LEAVE_KIND_RULES.code)} className="mt-1 w-full" />
                    </Field>
                    <Field label="Pay">
                      <Select name="paid" defaultValue="unpaid" className="mt-1 w-full">
                        <option value="unpaid">Unpaid</option>
                        <option value="paid">Paid</option>
                      </Select>
                    </Field>
                  </FormGrid>
                  <SwitchField name="needsProof" label="Needs a certificate" />
                  <DialogActions>
                    <SubmitButton variant="primary">
                      Add kind
                    </SubmitButton>
                  </DialogActions>
                </CheckedForm>
              </FormModal>
            </ActionGate>
          </div>
          <Table label="Kinds of leave">
            <thead>
              <tr>
                <Th>Kind</Th>
                <Th>Pay</Th>
                <Th>Notes</Th>
                <Th>Action</Th>
              </tr>
            </thead>
            <tbody>
              {leave.kinds.map((k) => (
                <tr key={k.id}>
                  <Td className="font-medium">{k.label}</Td>
                  <Td>{k.paid ? 'paid' : 'unpaid by default'}</Td>
                  <Td className="text-xs text-muted">
                    {[k.drawsSil ? 'uses Service Incentive Leave when paid' : '', k.statutory ? 'required by law' : '', !k.active ? 'retired' : ''].filter(Boolean).join(' · ')}
                  </Td>
                  <Td>
                    <ActionGate allowed={k.orgId !== null && canManageLeaveKinds}>
                      <form action={setLeaveTypeActiveAction}>
                        <input type="hidden" name="storeId" value={storeId} />
                        <input type="hidden" name="id" value={k.id} />
                        <input type="hidden" name="active" value={k.active ? 'no' : 'yes'} />
                        <SubmitButton variant="secondary">
                          {k.active ? 'Retire' : 'Restore'}
                        </SubmitButton>
                      </form>
                    </ActionGate>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      )}
    </Page>
  );
}
