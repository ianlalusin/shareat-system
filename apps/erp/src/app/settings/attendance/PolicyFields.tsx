/**
 * The attendance policy's fields, shared by the EDIT form (a live policy) and the SET UP form (a store with none yet). T-771 A.
 * A pure move out of `page.tsx`: the edit form renders exactly what it did. `values` is the row shape the page already reads; for a store
 * with no policy it is `previewDefaultConfig(...)`, the row the seed WOULD insert, so the defaults live in one place.
 */
import type { AttendanceConfigRow } from '@shareat/db';
import { FormGrid, Input, Select, SwitchField } from '@/components/ui';
import { HOURS_FIRST_GRID_NOTE, decisionPointMinutes, formatDecisionPoint, showStartGrid } from './hours-first';

export function PolicyFields({
  values: cfg,
  effectiveFrom,
}: {
  values: AttendanceConfigRow;
  /** The "Effective from" field, drawn by the page: its `nativeAttrs` control must sit inside the page's own `<CheckedForm|EditableRecord rules=>` (T-440 G2). */
  effectiveFrom: React.ReactNode;
}) {
  return (
          <div className="space-y-4">
          {effectiveFrom}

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
