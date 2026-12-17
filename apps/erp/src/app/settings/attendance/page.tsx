import { requirePageAccess } from '../../../lib/page-access';
import { viewingStoreId } from '@/lib/viewing-store';
import { addShiftDays, toShiftDay } from '@shareat/domain';
import { AuthorizationError } from '@shareat/auth';
import { serverFailureSentence } from '@/lib/server-failure';
import { addLeaveTypeAction, saveLeaveCapAction, setLeaveTypeActiveAction, updateAttendanceConfigAction } from './actions';
import { leaveSettingsFor, liveConfigFor, listStores } from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { SETTINGS_ATTENDANCE_POLICY_RULES, SETTINGS_LEAVE_CAP_RULES, SETTINGS_LEAVE_KIND_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { DialogActions, EmptyState, Field, FlashBanner, FormGrid, FormModal, Input, Select, SwitchField, Table, Td, Th } from '@/components/ui';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { ATTENDANCE_POLICY } from './typed-forms';
import { HOURS_FIRST_GRID_NOTE, decisionPointMinutes, formatDecisionPoint, showStartGrid } from './hours-first';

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
  const { actor, refusal } = await requirePageAccess('/settings/attendance');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const stores = await listStores(actor.orgId);
  const storeId = await viewingStoreId(sp.store, stores); // T-711: ?store= or the top bar's store
  if (!storeId) {
    return (
      <Page density="table" className="space-y-4" title="Attendance & payroll settings" description={DESCRIPTION}>
        <EmptyState illustration="magnifier" title="No stores yet" body="Create a store under Stores first. An attendance policy belongs to a store." />
      </Page>
    );
  }

  const cfg = await liveConfigFor(actor.orgId, storeId);
  const defaultEffectiveFrom = addShiftDays(toShiftDay(), 1);
  // T-663 S-15: no manage_attendance here = no leave panel (normal). Any other failure is logged once and SAID on the page, not shown as an empty panel.
  let leaveFailure: string | null = null;
  const leave = await leaveSettingsFor(actor, storeId).catch((err: unknown) => {
    if (err instanceof AuthorizationError) return null;
    leaveFailure = serverFailureSentence(err);
    return null;
  });

  return (
    <Page density="table" title="Attendance & payroll settings" description={DESCRIPTION}>

      <FlashBanner flash={sp} />

      {!cfg ? (
        <p className="rounded border border-dashed border-neutral-300 p-4 text-center text-sm text-neutral-500 dark:border-neutral-700">
          This store has no attendance config yet.
        </p>
      ) : (
        <EditableRecord action={updateAttendanceConfigAction} label="attendance policy" summary={policySummary(cfg)} hidden={{ storeId }} typed={typedFor(sp, ATTENDANCE_POLICY, storeId, actor.personId)} rules={SETTINGS_ATTENDANCE_POLICY_RULES}>
          <div className="space-y-4">
          <Field
            label="Effective from"
            rule={SETTINGS_ATTENDANCE_POLICY_RULES.effectiveFrom}
            hint={
              <>
                Must be after {formatBusinessDayLong(cfg.effectiveFrom)} (the policy in force now) and cannot fall on
                or before a day that is already settled.
              </>
            }
          >
            <Input
              {...nativeAttrs(SETTINGS_ATTENDANCE_POLICY_RULES.effectiveFrom)}
              type="date"
              defaultValue={defaultEffectiveFrom}
              className="w-full"
            />
          </Field>

          <Group title="Shift & capture">
            <NumField label="Required hours / shift" name="requiredHoursPerShift" defaultValue={cfg.requiredHoursPerShift} />
            <NumField label="Half-day hours" name="halfDayHours" defaultValue={cfg.halfDayHours} />
            {showStartGrid(cfg.timeMode) ? (
              <>
                <TextField
                  label="Allowed shift-start hours"
                  name="allowedShiftStartHours"
                  defaultValue={cfg.allowedShiftStartHours.join(',')}
                  hint="Comma-separated, 0–23, e.g. 9,10,11,14"
                />
                <IntField label="Anchor window (min)" name="anchorWindowMinutes" defaultValue={cfg.anchorWindowMinutes} />
              </>
            ) : (
              <>
                {/* Kept in the form so saving does not blank them; the screen simply stops asking. */}
                <input type="hidden" name="allowedShiftStartHours" defaultValue={cfg.allowedShiftStartHours.join(',')} />
                <input type="hidden" name="anchorWindowMinutes" defaultValue={cfg.anchorWindowMinutes} />
                <p className="col-span-full text-sm text-neutral-600 dark:text-neutral-400" data-testid="hours-first-grid-note">
                  {HOURS_FIRST_GRID_NOTE}
                </p>
                <p className="col-span-full text-sm" data-testid="hours-first-decision-point">
                  <strong>{formatDecisionPoint(decisionPointMinutes(cfg.halfDayHours, cfg.requiredHoursPerShift))}</strong>: from here a day counts as whole. Below it, and from {cfg.halfDayHours} h, it is a half day.
                </p>
              </>
            )}
            <SelectField
              label="Time mode"
              name="timeMode"
              defaultValue={cfg.timeMode}
              options={[
                ['open', 'Open: free clock in and out'],
                ['fixed', 'Fixed: posted shift grid'],
                ['hours_first', 'Hours first: no start times, the shift is read from the clock-out'],
              ]}
            />
            <NumField label="Default work hours" name="defaultWorkHours" defaultValue={cfg.defaultWorkHours} />
            <NumField label="Default break hours" name="defaultBreakHours" defaultValue={cfg.defaultBreakHours} />
            <CheckField label="Break enabled" name="breakEnabled" defaultChecked={cfg.breakEnabled} />
            <CheckField
              label="Half day on missing tap"
              name="halfDayOnMissingTap"
              defaultChecked={cfg.halfDayOnMissingTap}
              hint="A forgotten tap-out pays a half day rather than the full shift"
            />
          </Group>

          <Group title="Clock-in credentials">
            <CheckField label="NFC" name="credentialNfc" defaultChecked={cfg.credentialNfc} />
            <CheckField label="Fingerprint" name="credentialFingerprint" defaultChecked={cfg.credentialFingerprint} />
            <CheckField label="Face" name="credentialFace" defaultChecked={cfg.credentialFace} />
          </Group>

          <Group title="Overtime & premiums">
            <CheckField
              label="Short-shift half-day OT"
              name="shortShiftHalfDayOt"
              defaultChecked={cfg.shortShiftHalfDayOt}
            />
            <SelectField
              label="Overtime mode"
              name="overtimeMode"
              defaultValue={cfg.overtimeMode}
              options={[
                ['multiplier', 'Multiplier: times the hourly rate'],
                ['fixed', 'Fixed: flat pesos per overtime hour'],
              ]}
            />
            <NumField label="Overtime multiplier" name="overtimeMultiplier" defaultValue={cfg.overtimeMultiplier} hint="Used when the mode is multiplier" />
            <NumField
              label="Overtime fixed hourly (₱)"
              name="overtimeFixedHourly"
              defaultValue={cfg.overtimeFixedHourly ?? ''}
              hint="Needed when the mode is fixed"
            />
            <CheckField label="Night differential enabled" name="nightDiffEnabled" defaultChecked={cfg.nightDiffEnabled} />
            <IntField label="Night diff start hour" name="nightDiffStartHour" defaultValue={cfg.nightDiffStartHour} />
            <IntField label="Night diff end hour" name="nightDiffEndHour" defaultValue={cfg.nightDiffEndHour} />
            <NumField label="Night diff multiplier" name="nightDiffMultiplier" defaultValue={cfg.nightDiffMultiplier} />
          </Group>

          <Group title="Holiday multipliers">
            <NumField label="Regular holiday" name="holidayRegularMultiplier" defaultValue={cfg.holidayRegularMultiplier} />
            <NumField label="Special non-working" name="holidaySpecialNonWorkingMultiplier" defaultValue={cfg.holidaySpecialNonWorkingMultiplier} />
            <NumField label="Special working" name="holidaySpecialWorkingMultiplier" defaultValue={cfg.holidaySpecialWorkingMultiplier} />
          </Group>

          <Group title="Late policy">
            <SelectField
              label="Late policy"
              name="latePolicy"
              defaultValue={cfg.latePolicy}
              options={[
                ['record_only', 'Record only: no money'],
                ['charge_per_minute', 'Charge per minute: deducted from the payslip'],
                ['infraction', 'Points only: no money'],
              ]}
            />
            <NumField label="Late charge / minute (₱)" name="lateChargePerMinute" defaultValue={cfg.lateChargePerMinute} hint="Needed when the late policy is charge per minute" />
            <IntField label="Late infraction points" name="lateInfractionPoints" defaultValue={cfg.lateInfractionPoints} />
            <IntField label="Late grace (min)" name="lateGraceMinutes" defaultValue={cfg.lateGraceMinutes} />
            <IntField label="Early-out grace (min)" name="earlyOutGraceMinutes" defaultValue={cfg.earlyOutGraceMinutes} />
            <IntField label="Undertime grace (min)" name="undertimeGraceMinutes" defaultValue={cfg.undertimeGraceMinutes} />
            <IntField
              label="Short time a manager must confirm (minutes)"
              name="shortConfirmThresholdMinutes"
              defaultValue={cfg.shortConfirmThresholdMinutes}
              hint="Hours-first mode. A whole day short by this many minutes or fewer waits for a manager to choose Deduct or Approve early out. A longer short is deducted automatically. 0 to 240."
            />
          </Group>

          <Group title="Pay periods">
            <SelectField
              label="Period type"
              name="payrollPeriodType"
              defaultValue={cfg.payrollPeriodType}
              options={[
                ['monthly', 'Monthly'],
                ['semi_monthly', 'Twice a month'],
                ['weekly', 'Weekly'],
              ]}
            />
            <IntField label="Semi-monthly cutoff day" name="semiMonthlyCutoffDay" defaultValue={cfg.semiMonthlyCutoffDay} hint="Used when pay periods are twice a month" />
            <SelectField
              label="Payout mode"
              name="payoutMode"
              defaultValue={cfg.payoutMode}
              options={[
                ['lag', 'A set number of days after the period ends'],
                ['fixed_days', 'Fixed days, for example the 10th and 25th'],
              ]}
            />
            <IntField label="Payout lag (days)" name="payoutLagDays" defaultValue={cfg.payoutLagDays} hint="Used when pay comes a set number of days after the period ends" />
            <TextField
              label="Payout days"
              name="payoutDays"
              defaultValue={cfg.payoutDays.join(',')}
              hint="Days of the month, separated by commas. Needed when pay is on fixed days. For twice a month, give two different days no more than 16 days apart, for example 10,25 with cut-off 15."
            />
          </Group>

          <Group title="Sweep & terminal">
            <IntField
              label="Auto clock-out hour"
              name="autoClockOutHour"
              defaultValue={cfg.autoClockOutHour ?? ''}
              hint="Blank = this store never auto-clears"
            />
            <IntField label="Max shift hours" name="maxShiftHours" defaultValue={cfg.maxShiftHours} />
          </Group>

          </div>
        </EditableRecord>
      )}

      {leaveFailure && (
        <p role="alert" className="rounded border border-red-300 p-2 text-sm text-red-700 dark:border-red-800 dark:text-red-300">
          Leave limits could not be loaded. {leaveFailure}
        </p>
      )}

      {leave && (
        <section id={`store-${storeId}`} className="space-y-4">
          <h2 className="text-lg font-semibold">Leave limits</h2>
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
          <div className="flex justify-end">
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
                  <option value="org">The whole business</option>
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

          <h3 className="font-medium">Kinds of leave</h3>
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
                    {k.orgId !== null && (
                      <form action={setLeaveTypeActiveAction}>
                        <input type="hidden" name="storeId" value={storeId} />
                        <input type="hidden" name="id" value={k.id} />
                        <input type="hidden" name="active" value={k.active ? 'no' : 'yes'} />
                        <SubmitButton variant="secondary">
                          {k.active ? 'Retire' : 'Restore'}
                        </SubmitButton>
                      </form>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="flex justify-end">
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
          </div>
        </section>
      )}
    </Page>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <h2 className="text-sm font-medium">{title}</h2>
      <FormGrid className="gap-4">{children}</FormGrid>
    </section>
  );
}

function FieldShell({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className={LABEL}>{label}</span>
      {children}
      {hint && <span className="text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

function NumField({
  label,
  name,
  defaultValue,
  hint,
}: {
  label: string;
  name: string;
  defaultValue: string;
  hint?: string;
}) {
  return (
    <FieldShell label={label} hint={hint}>
      <input name={name} inputMode="decimal" defaultValue={defaultValue} className={RAW_FIELD} />
    </FieldShell>
  );
}

function IntField({
  label,
  name,
  defaultValue,
  hint,
}: {
  label: string;
  name: string;
  defaultValue: number | string;
  hint?: string;
}) {
  return (
    <FieldShell label={label} hint={hint}>
      <input name={name} inputMode="numeric" defaultValue={defaultValue} className={RAW_FIELD} />
    </FieldShell>
  );
}

function TextField({
  label,
  name,
  defaultValue,
  hint,
}: {
  label: string;
  name: string;
  defaultValue: string;
  hint?: string;
}) {
  return (
    <FieldShell label={label} hint={hint}>
      <Input type="text" name={name} defaultValue={defaultValue} className="w-full" />
    </FieldShell>
  );
}

function SelectField({
  label,
  name,
  defaultValue,
  options,
  hint,
}: {
  label: string;
  name: string;
  defaultValue: string;
  options: [string, string][];
  hint?: string;
}) {
  return (
    <FieldShell label={label} hint={hint}>
      <Select name={name} defaultValue={defaultValue} className="w-full">
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </Select>
    </FieldShell>
  );
}

function CheckField({
  label,
  name,
  defaultChecked,
  hint,
}: {
  label: string;
  name: string;
  defaultChecked: boolean;
  hint?: string;
}) {
  return (
    <div className="rounded border border-neutral-200 px-2 py-2 dark:border-neutral-800">
      <SwitchField
        name={name}
        defaultOn={defaultChecked}
        label={label}
        text={
          <span>
            <span className="block text-xs font-medium">{label}</span>
            {hint && <span className="block text-xs text-neutral-500">{hint}</span>}
          </span>
        }
      />
    </div>
  );
}

// Raw <input> kept: t343-s5-5w-number-boxes.test.ts reads the helper's element text, so it cannot become <Input>.
const RAW_FIELD =
  'w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink';
const LABEL = 'text-xs font-medium text-neutral-600 dark:text-neutral-400';
