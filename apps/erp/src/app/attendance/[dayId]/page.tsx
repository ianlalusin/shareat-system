import Link from 'next/link';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { notFound } from 'next/navigation';
import { requirePageAccess } from '../../../lib/page-access';
import { asClock, asHours, hoursFirstFacts, loadDay } from '../lib';
import type { DayReviewDetail } from '../lib';
import {
  approveEarlyOutAction,
  decideShortDayAction,
  approveOvertimeAction,
  overrideHalfDayAction,
  setStartAnchorAction,
  setWorkedAsAction,
  verifyDayAction,
  voidDayAction,
} from './actions';
import { isBlockingAnomaly } from '@shareat/domain';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { Banner, Button, ConfirmDestructive, Field, FlashBanner, FormGrid, Input, Select, SignalTip, statusLabel, EmptyNote } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { ATTENDANCE_EARLY_OUT_RULES, ATTENDANCE_OVERTIME_RULES, ATTENDANCE_START_ANCHOR_RULES, ATTENDANCE_DAY_VOID_RULES, SLICER_NO_OVERTIME_SENTENCE, nativeAttrs } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';

/**
 * Plain-language names for the engine's anomaly codes.
 *
 * ⚠️ A manager reading `half_day_near_full` learns nothing; the point of surfacing it is that they
 * act on it. Missing keys fall through to the raw code rather than being hidden, so a new anomaly
 * is ugly here rather than invisible.
 */
const ANOMALY_LABEL: Record<string, string> = {
  missing_in: 'No clock-in recorded',
  missing_out: 'No clock-out recorded',
  no_punches: 'No punches at all',
  overlapping: 'Overlapping punches',
  start_not_allowed: 'Started at an hour this store does not list',
  break_not_closed: 'A break was started and never ended',
  late_event_arrival: 'A punch reached the server more than 72h late',
  inverted_window: 'Clock-out is before clock-in',
  implausible_span: 'Credited far more time than the person was present',
  short_needs_decision: 'Short of the whole-day hours: choose Deduct or Approve early out',
  half_day_near_full:
    'Credited a half day, but worked closer to a FULL day — confirm whether the undertime was permitted',
};

export const metadata = { title: 'Attendance day — Shareat System' };
export const dynamic = 'force-dynamic';

/*
  ⭐ **The decision surface. T-195, DEF-113.**

  Two halves, and the split is the whole architecture of T-158 made visible:

    LEFT   the EVIDENCE — punches, the engine's own explanation, anomalies. All read-only.
    RIGHT  the DECISIONS — one control per adjustment kind, each showing what already stands.

  ⚠️ v1's dialog carries the principle in a comment and v2's adjustment table is built on it:
  *"The original clock-in is never changed. It is a label."* A correction is a decision recorded
  BESIDE the fact, never a rewrite of the fact. That is why nothing on the left is editable.

  ⚠️ Phone portrait is the default canvas (Ian's standing rule): one column stacked, two side by
  side only from `lg`. Every control is a real form control — no hover-only affordances.
*/

const CARD = 'rounded border border-surface-border p-4';

export default async function AttendanceDayPage({
  params,
  searchParams,
}: {
  params: Promise<{ dayId: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { dayId } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/attendance/${dayId}`);
  if (refusal) return refusal;

  const detail = await loadDay(actor.orgId, actor, dayId);
  if (!detail) notFound();

  const { day, punches, lockedReason } = detail;
  const locked = lockedReason !== null;
  // Void day carries an administrator PIN, but the control is shown to those who hold manage_attendance at the DAY's store.
  const may = await actionsAllowed(actor, ['attendance/[dayId]/actions.ts:voidDayAction'], day.storeId);

  return (
    <Page view="detail" sectioned density="table">
      <div className="space-y-1">
        <Link data-screen-return href="/attendance" className={NAV_LINK}>
          Attendance review
        </Link>
        <h1 className="text-2xl font-semibold">
          {day.personName} · {formatBusinessDayLong(day.shiftDay)}
        </h1>
        <PageDescription>
          {asHours(day.computedMinutes)} paid{day.isHalfDay ? ' (half day)' : ''} ·{' '}
          {day.pendingOtMinutes > 0 ? `${asHours(day.pendingOtMinutes)} overtime recorded` : 'no overtime'} ·
          status <strong>{statusLabel(day.status)}</strong>
          {hoursFirstFacts(day).length > 0 && <> · shift {hoursFirstFacts(day).join(' · ')}</>}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />
      {lockedReason && (
        <Banner tone="warning">
          <strong>No decision can be made on this day.</strong> {lockedReason}
        </Banner>
      )}

      {/* busiest-first: Decisions (the editing card; Verify/void last), then Evidence (read-only reference) (T-683). */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <h2 className="text-lg font-semibold">Decisions</h2>
          <ShortDay day={day} locked={locked} />
          <Overtime day={day} locked={locked} overtimeReason={detail.overtimeReason} />
          <EarlyOut day={day} locked={locked} />
          <StartAnchor day={day} locked={locked} />
          <HalfDay day={day} locked={locked} />
          <WorkedAs day={day} locked={locked} />
          <VerifyVoid day={day} locked={locked} canVoid={may['attendance/[dayId]/actions.ts:voidDayAction']} />
        </div>
        <Evidence detail={detail} />
      </div>
    </Page>
  );
}

/** ⛔ Read-only, all of it. The tap is a label. */
function Evidence({ detail }: { detail: DayReviewDetail }) {
  const { day, punches } = detail;
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">What happened</h2>

      <div className={CARD}>
        <h3 className="text-xs uppercase tracking-wide text-neutral-500">
          Recorded taps — never edited
        </h3>
        {punches.length === 0 ? (
          <EmptyNote className="mt-2">No punches on this day.</EmptyNote>
        ) : (
          <ul className="mt-2 space-y-1 text-sm tabular-nums">
            {punches.map((p) => (
              <li key={p.id} className="flex justify-between gap-4">
                <span className="uppercase text-neutral-500">{p.assertedIntent}</span>
                <span>{new Date(p.occurredAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ⭐ The engine narrates every decision it made. Showing that verbatim is most of this
          screen's value and costs nothing — it is the difference between "5 hours" and "5 hours,
          and here is why it is not 7". */}
      <div className={CARD}>
        <h3 className="text-xs uppercase tracking-wide text-neutral-500">How it was worked out</h3>
        <ul className="mt-2 space-y-1 text-sm">
          {day.explain.map((line, i) => (
            <li key={i}>· {line}</li>
          ))}
        </ul>
      </div>

      {day.anomalies.length > 0 && (
        <div className="rounded border border-warning p-4">
          <h3 className="text-xs uppercase tracking-wide text-warning-ink">
            Anomalies
          </h3>
          <ul className="mt-2 space-y-1 text-sm text-warning-ink">
            {day.anomalies.map((a) => (
              <li key={a}>
                {isBlockingAnomaly(a) ? <strong>Blocking: </strong> : null}{ANOMALY_LABEL[a] ?? a}
                {!isBlockingAnomaly(a) && (
                  <span className="ml-1 text-xs text-warning-ink">
                    — advisory, does not block sign-off
                  </span>
                )}
              </li>
            ))}
          </ul>
          {/* ⚠️ This used to read "a day with an unresolved anomaly cannot be verified" for EVERY
              anomaly, which was already untrue for `start_not_allowed` — advisory by design,
              because on a stale grid it fires on a large share of sessions and blocking would hold
              a store's pay for a data-entry problem (DEF-087). Prose claiming what the code does
              not do is the exact class this project keeps filing defects about, so the line now
              renders only when something actually blocks. */}
          {day.anomalies.some((a) => isBlockingAnomaly(a)) && (
            <p className="mt-2 text-xs text-warning-ink">
              The blocking items above must be settled before this day can be verified — a
              sign-off that ignores them records an approval nobody actually made.
            </p>
          )}

          {/* ⭐ T-225 §4, Ian's decision 2026-09-06. The flag is only useful if it says what to DO,
              and the two available actions pay differently — so naming the wrong one is a real cost,
              not a wording preference. Approving the pending overtime credits the time actually
              worked; overriding the half day pays a FULL day for a shift that was short, which is
              what v1 did and why it over-paid relative to presence in 58 of 346 sessions. */}
          {day.anomalies.includes('half_day_near_full') && (
            <p className="mt-2 rounded bg-warning-soft p-2 text-xs text-warning-ink">
              <strong>If the undertime was permitted, approve the pending overtime</strong> — that
              credits the hours actually worked. Do <strong>not</strong> override the half day to
              a full one: permission excuses the absence, it does not pay for the missing time.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

type Day = DayReviewDetail['day'];

/** Hidden fields every decision form needs. */
function Ident({ day }: { day: Day }) {
  return (
    <>
      <input type="hidden" name="dayId" value={day.id} />
      <input type="hidden" name="employmentId" value={day.employmentId} />
      <input type="hidden" name="shiftDay" value={day.shiftDay} />
    </>
  );
}

/**
 * ⭐ The DEF-109 gate, with a face on it.
 *
 * ⚠️ T-743 (Ian, 18 Dec 2026): the box is NOT pre-filled. Overtime the clock computes never pays; a manager files it by
 * hand with a written reason. Typing 0 is still a decision the system records.
 */
function Overtime({ day, locked, overtimeReason }: { day: Day; locked: boolean; overtimeReason: string | null }) {
  // T-744b (Ian, 19 Dec 2026): a slicer is paid by the kilo and earns no overtime — one line, no form.
  if (day.workedAs === 'slicer') {
    return (
      <div className={`${CARD} space-y-2`}>
        <h3 className="text-sm font-medium">Overtime</h3>
        <p className="text-xs text-neutral-500">{SLICER_NO_OVERTIME_SENTENCE}</p>
      </div>
    );
  }
  return (
    <CheckedForm rules={ATTENDANCE_OVERTIME_RULES} action={approveOvertimeAction} className={`${CARD} space-y-2`}>
      <Ident day={day} />
      <h3 className="text-sm font-medium">
        {day.pendingOtMinutes === 0 ? 'Overtime' : `Overtime — ${asHours(day.pendingOtMinutes)} recorded`}
        {day.approvedOtMinutes !== null && (
          <span className="ml-2 text-xs font-normal text-success">
            {asHours(day.approvedOtMinutes)} already approved
          </span>
        )}
      </h3>
      <p className="text-xs text-neutral-500">
        {day.pendingOtMinutes === 0
          ? 'Clock shows no time past the shift. File errand or off-site time here with a reason.'
          : `Clock shows ${day.pendingOtMinutes} min past the shift. Not paid unless you file it here.`}
        {day.computedMinutes <= 0 ? ' This day credits no basic pay at all — the pay run HOLDS it until you decide.' : ''}
      </p>
      {day.approvedOtMinutes !== null && overtimeReason && (
        <p className="text-xs text-neutral-500">Reason filed: {overtimeReason}</p>
      )}
      <FormGrid>
        <Field size="S" label="Minutes to pay" rule={ATTENDANCE_OVERTIME_RULES.approvedOtMinutes}>
          <Input {...nativeAttrs(ATTENDANCE_OVERTIME_RULES.approvedOtMinutes)} defaultValue={day.approvedOtMinutes ?? undefined} placeholder="0 = none paid" className="w-full" />
        </Field>
        <Field size="L" label="Reason" rule={ATTENDANCE_OVERTIME_RULES.reason}>
          <Input {...nativeAttrs(ATTENDANCE_OVERTIME_RULES.reason)} placeholder="The errand or task" className="w-full" />
        </Field>
      </FormGrid>
      <div className="flex justify-end">
        <SubmitButton variant="primary" disabled={locked}>
          Decide
        </SubmitButton>
      </div>
    </CheckedForm>
  );
}

function StartAnchor({ day, locked }: { day: Day; locked: boolean }) {
  return (
    <CheckedForm rules={ATTENDANCE_START_ANCHOR_RULES} action={setStartAnchorAction} className={`${CARD} space-y-2`}>
      <Ident day={day} />
      <h3 className="text-sm font-medium">
        Paid from
        <SignalTip kind="note" label="Paid from">
          <span className="block">This sets the start the day is paid from.</span>
          <span className="block">The tap itself does not move.</span>
        </SignalTip>
        {day.hasStartAnchor && (
          <span className="ml-2 text-xs font-normal text-success">
            decided
          </span>
        )}
      </h3>
      <p className="text-xs text-neutral-500">
        Currently {asClock(day.anchorMinute)} ({day.anchorMode}).
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Minute of shift day" rule={ATTENDANCE_START_ANCHOR_RULES.chosenAnchorMinute} className="basis-40 flex-1">
          <Input {...nativeAttrs(ATTENDANCE_START_ANCHOR_RULES.chosenAnchorMinute)} defaultValue={day.anchorMinute ?? 0} className="w-full" />
        </Field>
        <SubmitButton variant="secondary" disabled={locked}>
          Save
        </SubmitButton>
      </div>
    </CheckedForm>
  );
}

/**
 * T-660 amendment (Ian, 30 Nov 2026). A whole day that is short of the whole-day hours by no more than the store's confirm limit waits here for one of two calls:
 * Deduct (the short minutes come off that day's pay) or Approve early out (paid in full). A longer short is deducted automatically, so there is nothing to click.
 */
function ShortDay({ day, locked }: { day: Day; locked: boolean }) {
  if (day.shortMinutes <= 0) return null;
  const limit = day.shortConfirmThresholdMinutes ?? 0;
  const needsCall = day.shortMinutes <= limit;
  return (
    <form action={decideShortDayAction} className={`${CARD} space-y-2`} data-testid="short-day-card">
      <Ident day={day} />
      <h3 className="text-sm font-medium">
        Short by {asHours(day.shortMinutes)}
        {day.shortDecision !== null && (
          <span className="ml-2 text-xs font-normal text-success">
            {day.shortDecision === 'approved' ? 'early out approved: paid in full' : 'deducted'}
          </span>
        )}
      </h3>
      {needsCall ? (
        <p className="text-xs text-neutral-500">
          The store lets a manager confirm a short of {asHours(limit)} or less. <strong>Deduct</strong> takes the {asHours(day.shortMinutes)} off this day&apos;s pay. <strong>Approve early out</strong> pays the day in full. The day is not paid until you choose.
        </p>
      ) : (
        <p className="text-xs text-neutral-500">
          This is more than the {asHours(limit)} a manager may confirm, so {asHours(day.shortMinutes)} is deducted from this day&apos;s pay automatically.
        </p>
      )}
      {needsCall && (
        <div className="flex flex-wrap items-end gap-2">
          <SubmitButton variant={day.shortDecision === 'deduct' ? 'primary' : 'secondary'} name="shortDecision" value="deduct" disabled={locked}>
            Deduct
          </SubmitButton>
          <SubmitButton title="Approve early out" aria-label="Approve early out" variant={day.shortDecision === 'approved' ? 'primary' : 'secondary'} icon={null} name="shortDecision" value="approved" disabled={locked}>
            Approve
          </SubmitButton>
        </div>
      )}
    </form>
  );
}

function EarlyOut({ day, locked }: { day: Day; locked: boolean }) {
  return (
    <CheckedForm rules={ATTENDANCE_EARLY_OUT_RULES} action={approveEarlyOutAction} className={`${CARD} space-y-2`}>
      <Ident day={day} />
      <h3 className="text-sm font-medium">
        Paid until
        <SignalTip kind="note" label="Paid until">
          <span className="block">Approving an early out pays to the scheduled end, not to the actual tap.</span>
        </SignalTip>
        {day.hasEarlyOut && (
          <span className="ml-2 text-xs font-normal text-success">
            decided
          </span>
        )}
      </h3>
      <p className="text-xs text-neutral-500">
        Currently {asClock(day.endMinute)}.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Minute of shift day" rule={ATTENDANCE_EARLY_OUT_RULES.effectiveOutMinute} className="basis-40 flex-1">
          <Input {...nativeAttrs(ATTENDANCE_EARLY_OUT_RULES.effectiveOutMinute)} defaultValue={day.endMinute ?? 0} className="w-full" />
        </Field>
        <SubmitButton variant="secondary" disabled={locked}>
          Approve
        </SubmitButton>
      </div>
    </CheckedForm>
  );
}

/** T-635 S2: slicer or regular for the day. Set from the clock-in; a manager can correct it here. */
function WorkedAs({ day, locked }: { day: Day; locked: boolean }) {
  return (
    <form action={setWorkedAsAction} className={`${CARD} space-y-2`}>
      <Ident day={day} />
      <h3 className="text-sm font-medium">
        Worked as
        <SignalTip kind="note" label="Worked as">
          <span className="block">A slicer day pays nothing from the daily rate. The pay is the slicing, per kg.</span>
          <span className="block">A regular day pays the daily rate.</span>
        </SignalTip>
        {day.hasWorkedAs && <span className="ml-2 text-xs font-normal text-success">corrected</span>}
      </h3>
      <p className="text-xs text-neutral-500">
        Currently <strong>{day.workedAs === 'slicer' ? 'slicer' : 'regular staff'}</strong>.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
          Set to
          <Select name="workedAs" defaultValue={day.workedAs} className="w-full">
            <option value="regular">Regular staff</option>
            <option value="slicer">Slicer</option>
          </Select>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
          Reason
          <Input name="reason" className="w-full" placeholder="Optional" />
        </label>
        <SubmitButton variant="secondary" disabled={locked}>
          Save
        </SubmitButton>
      </div>
    </form>
  );
}

function HalfDay({ day, locked }: { day: Day; locked: boolean }) {
  return (
    <form action={overrideHalfDayAction} className={`${CARD} space-y-2`}>
      <Ident day={day} />
      <h3 className="text-sm font-medium">
        Half day
        <SignalTip kind="note" label="Half day">
          <span className="block">A half day pays half the daily rate, never the hours covered.</span>
        </SignalTip>
        {day.hasHalfDayOverride && (
          <span className="ml-2 text-xs font-normal text-success">
            overridden
          </span>
        )}
      </h3>
      <p className="text-xs text-neutral-500">
        Currently <strong>{day.isHalfDay ? 'yes' : 'no'}</strong>.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
          Set to
          <Select name="isHalfDay" defaultValue={String(day.isHalfDay)} className="w-full">
            <option value="true">Half day</option>
            <option value="false">Full day</option>
          </Select>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
          Reason (required)
          <Input name="reason" className="w-full" placeholder="Why this override?" />
        </label>
        <SubmitButton variant="secondary" disabled={locked}>
          Override
        </SubmitButton>
      </div>
    </form>
  );
}

/**
 * ⛔ **DEF-115 lived here.** Until T-195 both of these recorded an audit row and changed the day's
 * status not at all — so a voided day stayed `computed` and payroll **paid it in full**, and
 * `verified` was unreachable, which also meant a flagged day could never be rescued by anything.
 */
function VerifyVoid({ day, locked, canVoid }: { day: Day; locked: boolean; canVoid: boolean }) {
  return (
    <div className={`${CARD} space-y-4`}>
      <h3 className="text-sm font-medium">Settle this day</h3>

      <form action={verifyDayAction} className="space-y-1">
        <Ident day={day} />
        <div className="flex items-center">
          <SubmitButton variant="secondary" disabled={locked || day.status === 'verified'}>
            {day.status === 'verified' ? 'Verified' : 'Verify'}
          </SubmitButton>
          <SignalTip kind="note" label="Verify">
            <span className="block">Verifying is the only thing that can make a flagged day payable.</span>
            <span className="block">A recompute deliberately will not.</span>
          </SignalTip>
        </div>
      </form>

      <ActionGate allowed={canVoid}>
      <CheckedForm rules={ATTENDANCE_DAY_VOID_RULES} action={voidDayAction} className="space-y-1 border-t border-surface-border pt-2">
        <Ident day={day} />
        <p className="text-xs text-neutral-500">
          A voided day contributes nothing to payroll. The punches survive — the evidence outlives
          the decision.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          {locked || day.status === 'voided' ? (
            <Button type="button" variant="secondary" disabled>
              {day.status === 'voided' ? 'Voided' : 'Void'}
            </Button>
          ) : (
            <ConfirmDestructive
              tier="admin-pin"
              label="Void day"
              consequence="Voids this day so it pays nothing in payroll. The punches stay. An administrator must approve with their own PIN." reason={{ rule: ATTENDANCE_DAY_VOID_RULES.reason }}
            />
          )}
        </div>
      </CheckedForm>
      </ActionGate>
    </div>
  );
}
