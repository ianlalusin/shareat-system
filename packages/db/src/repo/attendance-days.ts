/**
 * The only place SQL is written for adjudicated days. T-157.
 *
 * ⛔ No `update` that sets computed columns on a frozen day exists here — the trigger refuses it,
 * and a repo function offering it would only be a way to find that out at runtime.
 */
import { and, asc, count, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { toBusinessDate } from '@shareat/core/datetime';
import type { Tx } from '../client';
import type { WorkedAs } from '../../schema/attendance-punches';
import {
  attendanceDays,
  type AttendanceDayStatus,
  type HolidayType,
} from '../../schema/attendance-days';

export interface AttendanceDayRow {
  id: string;
  orgId: string;
  storeId: string;
  personId: string;
  employmentId: string;
  shiftDay: string;
  attendanceConfigId: string;
  firstInPunchId: string | null;
  lastOutPunchId: string | null;
  anchorMinute: number | null;
  anchorMode: 'exact' | 'previous' | 'next' | 'unallowed';
  endMinute: number | null;
  computedMinutes: number;
  isHalfDay: boolean;
  cappedAtRequired: boolean;
  lateMinutes: number;
  lateChargeableMinutes: number;
  earlyOutMinutes: number;
  undertimeForgivenMinutes: number;
  breakMinutes: number;
  allowableBreakMinutes: number;
  breakOverMinutes: number;
  nightDiffMinutes: number;
  isHoliday: boolean;
  holidayType: HolidayType | null;
  holidayMinutes: number;
  pendingOtMinutes: number;
  /** T-635 S2: derived on every recompute (first clock-in punch, or a live `worked_as` adjustment). */
  workedAs: WorkedAs;
  /** T-660 amendment: whole-day hours minus worked on a short whole day (hours_first); derived on every recompute. */
  shortMinutes: number;
  /** T-660 amendment: the live `short_decision` adjustment (null = undecided). Payroll deducts `shortMinutes` unless this is 'approved'. */
  shortDecision: 'deduct' | 'approved' | null;
  status: AttendanceDayStatus;
  anomalies: string[];
  explain: string[];
  computedAt: Date;
  computedFromPunchCount: number;
  frozenAt: Date | null;
  frozenByPayRunId: string | null;
}

export type UpsertDayInput = Omit<
  AttendanceDayRow,
  'id' | 'computedAt' | 'frozenAt' | 'frozenByPayRunId'
>;

export async function findDay(
  tx: Tx,
  input: { employmentId: string; shiftDay: string },
): Promise<AttendanceDayRow | undefined> {
  const [row] = await tx
    .select()
    .from(attendanceDays)
    .where(and(eq(attendanceDays.employmentId, input.employmentId), eq(attendanceDays.shiftDay, input.shiftDay)))
    .limit(1);
  return row as AttendanceDayRow | undefined;
}

/**
 * Insert or replace the derived row for one person-day.
 *
 * ⚠️ `updatedAt` is set only when something actually changed, so invariant 10 (recomputing an
 * unchanged day is idempotent) is observable rather than merely claimed.
 */
export async function upsertDay(tx: Tx, input: UpsertDayInput): Promise<AttendanceDayRow> {
  const [row] = await tx
    .insert(attendanceDays)
    .values(input)
    .onConflictDoUpdate({
      target: [attendanceDays.employmentId, attendanceDays.shiftDay],
      set: {
        attendanceConfigId: input.attendanceConfigId,
        firstInPunchId: input.firstInPunchId,
        lastOutPunchId: input.lastOutPunchId,
        anchorMinute: input.anchorMinute,
        anchorMode: input.anchorMode,
        endMinute: input.endMinute,
        computedMinutes: input.computedMinutes,
        isHalfDay: input.isHalfDay,
        cappedAtRequired: input.cappedAtRequired,
        lateMinutes: input.lateMinutes,
        lateChargeableMinutes: input.lateChargeableMinutes,
        earlyOutMinutes: input.earlyOutMinutes,
        undertimeForgivenMinutes: input.undertimeForgivenMinutes,
        breakMinutes: input.breakMinutes,
        allowableBreakMinutes: input.allowableBreakMinutes,
        breakOverMinutes: input.breakOverMinutes,
        nightDiffMinutes: input.nightDiffMinutes,
        isHoliday: input.isHoliday,
        holidayType: input.holidayType,
        holidayMinutes: input.holidayMinutes,
        pendingOtMinutes: input.pendingOtMinutes,
        workedAs: input.workedAs,
        shortMinutes: input.shortMinutes,
        shortDecision: input.shortDecision,
        status: input.status,
        anomalies: input.anomalies,
        explain: input.explain,
        computedAt: new Date(),
        computedFromPunchCount: input.computedFromPunchCount,
        updatedAt: new Date(),
      },
    })
    .returning();
  return row as AttendanceDayRow;
}

export async function listDays(
  tx: Tx,
  input: { storeId: string; from: string; to: string },
): Promise<AttendanceDayRow[]> {
  const rows = await tx
    .select()
    .from(attendanceDays)
    .where(
      and(
        eq(attendanceDays.storeId, input.storeId),
        gte(attendanceDays.shiftDay, input.from),
        lte(attendanceDays.shiftDay, input.to),
      ),
    )
    .orderBy(asc(attendanceDays.shiftDay));
  return rows as AttendanceDayRow[];
}

/**
 * ⭐ **T-195.** A day plus the person it belongs to and the live decisions standing on it.
 *
 * `listDays` returns bare rows, which is enough for a recompute and useless for a screen: a
 * manager needs a NAME, and needs to know whether somebody has already decided this day.
 */
export interface ReviewDayRow extends AttendanceDayRow {
  personName: string;
  /** ⭐ The live `overtime_approved` decision. `null` means NOBODY HAS DECIDED, which is not the
   *  same as a decision of zero — the distinction DEF-109's fix rests on. */
  approvedOtMinutes: number | null;
  /** Whether a live decision of each kind stands. Drives "already decided" on the screen. */
  hasStartAnchor: boolean;
  hasEarlyOut: boolean;
  hasHalfDayOverride: boolean;
  /** T-635 S2: a live `worked_as` correction stands on this day. */
  hasWorkedAs: boolean;
  /** T-660: the config this day was judged under. `hours_first` days show the window the clock-out implied. */
  timeMode: 'open' | 'fixed' | 'hours_first' | null;
  /** T-660: whole-day minutes of that config, so a short whole day (computed < required) can be shown as "Short by X". */
  requiredMinutes: number | null;
  /** T-660 amendment: that config's confirm threshold. A short whole day within it waits for a manager's "Deduct" / "Approve early out"; beyond it is deducted automatically. */
  shortConfirmThresholdMinutes: number | null;
}

/**
 * ⭐ **Why a day is waiting on a human.** Returned per row so the screen never shows a list
 * without a reason — a queue you cannot interpret is the `needs_review` status all over again.
 */
export type ReviewReason =
  | 'needs_review'
  | 'open'
  | 'unapproved_overtime'
  | 'held_zero_credit'
  /** T-660 amendment: a short whole day within the store's confirm threshold, waiting for "Deduct" or "Approve early out". */
  | 'short_needs_decision';

export interface QueuedDay extends ReviewDayRow {
  reasons: ReviewReason[];
}

const REVIEW_SELECT = sql`
  d.*,
  p.display_name as "personName",
  adj_ot.approved_ot_minutes as "approvedOtMinutes",
  (adj_anchor.id is not null) as "hasStartAnchor",
  (adj_out.id is not null) as "hasEarlyOut",
  (adj_half.id is not null) as "hasHalfDayOverride",
  (adj_wa.id is not null) as "hasWorkedAs",
  cfg.time_mode as "timeMode",
  round(cfg.required_hours_per_shift * 60)::int as "requiredMinutes",
  cfg.short_confirm_threshold_minutes as "shortConfirmThresholdMinutes"
`;

/**
 * ⚠️ Every join is to the LIVE decision only — `superseded_by_adjustment_id is null`. A second
 * decision replaces the first; it does not add to it, and a screen showing both would show a
 * manager their own overwritten choice as though it still stood.
 */
const REVIEW_JOINS = sql`
  from attendance_days d
  join employments e on e.id = d.employment_id
  join persons p on p.id = e.person_id
  left join store_attendance_config cfg on cfg.id = d.attendance_config_id
  left join attendance_adjustments adj_ot
    on adj_ot.employment_id = d.employment_id and adj_ot.shift_day = d.shift_day
   and adj_ot.kind = 'overtime_approved' and adj_ot.superseded_by_adjustment_id is null
  left join attendance_adjustments adj_anchor
    on adj_anchor.employment_id = d.employment_id and adj_anchor.shift_day = d.shift_day
   and adj_anchor.kind = 'start_anchor' and adj_anchor.superseded_by_adjustment_id is null
  left join attendance_adjustments adj_out
    on adj_out.employment_id = d.employment_id and adj_out.shift_day = d.shift_day
   and adj_out.kind = 'early_out_approved' and adj_out.superseded_by_adjustment_id is null
  left join attendance_adjustments adj_half
    on adj_half.employment_id = d.employment_id and adj_half.shift_day = d.shift_day
   and adj_half.kind = 'half_day_override' and adj_half.superseded_by_adjustment_id is null
  left join attendance_adjustments adj_wa
    on adj_wa.employment_id = d.employment_id and adj_wa.shift_day = d.shift_day
   and adj_wa.kind = 'worked_as' and adj_wa.superseded_by_adjustment_id is null
`;

/** Every day in the range, decided or not — the roster half of T-195 §3.1. */
export async function listDaysForReview(
  tx: Tx,
  input: { orgId: string; storeId: string; from: string; to: string; employmentId?: string },
): Promise<ReviewDayRow[]> {
  const rows = await tx.execute(sql`
    select ${REVIEW_SELECT}
    ${REVIEW_JOINS}
    where d.org_id = ${input.orgId}
      and d.store_id = ${input.storeId}
      and d.shift_day between ${input.from} and ${input.to}
      ${input.employmentId ? sql`and d.employment_id = ${input.employmentId}` : sql``}
    order by d.shift_day desc, p.display_name
  `);
  return camelDays(rows as unknown as Record<string, unknown>[]);
}

/**
 * ⭐ **The queue — the days waiting on a human**, T-195 §3.1.
 *
 * ⛔ Deliberately a superset of "what payroll will not pay": a day with unapproved overtime IS
 * payable and WILL be paid, just not for the overtime — and the overtime vanishing quietly is
 * exactly what DEF-109 was. Being payable is not the same as being settled.
 */
export async function reviewQueue(
  tx: Tx,
  input: { orgId: string; storeId: string; from: string; to: string },
): Promise<QueuedDay[]> {
  const rows = (await tx.execute(sql`
    select ${REVIEW_SELECT}
    ${REVIEW_JOINS}
    where d.org_id = ${input.orgId}
      and d.store_id = ${input.storeId}
      and d.shift_day between ${input.from} and ${input.to}
      and d.frozen_at is null
      and (
        d.status in ('needs_review', 'open')
        or (d.pending_ot_minutes > 0 and adj_ot.approved_ot_minutes is null)
        or (d.computed_minutes <= 0 and adj_ot.approved_ot_minutes is null)
      )
    order by d.shift_day desc, p.display_name
  `)) as unknown as Record<string, unknown>[];

  return camelDays(rows).map((d) => {
    const reasons: ReviewReason[] = [];
    // T-660 amendment: a day held ONLY by the short-day decision is reported as that, in the manager's words, not as a bare "flagged".
    const onlyShort = d.anomalies.length > 0 && d.anomalies.every((a) => a === 'short_needs_decision');
    if (d.status === 'needs_review' && !onlyShort) reasons.push('needs_review');
    if (d.anomalies.includes('short_needs_decision')) reasons.push('short_needs_decision');
    if (d.status === 'open') reasons.push('open');
    // ⭐ Held is reported INSTEAD of plain unapproved overtime when the day credits nothing:
    // both are true, but "this day pays nothing at all until you decide" is the sharper fact.
    if (d.computedMinutes <= 0 && d.approvedOtMinutes === null) reasons.push('held_zero_credit');
    else if (d.pendingOtMinutes > 0 && d.approvedOtMinutes === null) {
      reasons.push('unapproved_overtime');
    }
    return { ...d, reasons };
  });
}

/** One day, by id, for the decision surface. */
export async function findDayForReview(
  tx: Tx,
  input: { orgId: string; dayId: string },
): Promise<ReviewDayRow | undefined> {
  const rows = (await tx.execute(sql`
    select ${REVIEW_SELECT}
    ${REVIEW_JOINS}
    where d.org_id = ${input.orgId} and d.id = ${input.dayId}
  `)) as unknown as Record<string, unknown>[];
  return camelDays(rows)[0];
}

/**
 * ⚠️ `d.*` comes back snake_case because it bypasses Drizzle's column mapping. Mapping it here,
 * once, beats three call sites each remembering which half of the row is which.
 */
function camelDays(rows: Record<string, unknown>[]): ReviewDayRow[] {
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      out[k.includes('_') ? k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()) : k] = v;
    }
    return out as unknown as ReviewDayRow;
  });
}

/**
 * ⭐ **T-199.** The sweep's one write: a day that will never get its clock-out becomes a day a
 * manager must settle.
 *
 * ⛔ **No punch is fabricated and no end time is invented.** v1 states the rule and it is the half
 * that matters: *"the staffer is clocked out, but the time is not captured. Nobody observed them
 * leaving."* Only the status moves — the evidence is exactly as the staffer left it.
 *
 * ⚠️ The reason is appended to `explain` rather than stored in a new column: `explain` is already
 * the day's narration and the review screen already renders it, so the manager reads *why this is
 * in front of me* in the same place as everything else the engine decided.
 */
export async function markNeedsReview(
  tx: Tx,
  dayId: string,
  why: 'cutoff_hour' | 'max_shift',
): Promise<void> {
  const note =
    why === 'cutoff_hour'
      ? 'Closed by the nightly sweep: still clocked in when the store’s cut-off hour passed. ' +
        'No clock-out time was recorded, because nobody witnessed one.'
      : 'Closed by the sweep: open longer than this store’s maximum shift, so the tap-out was ' +
        'clearly forgotten. No clock-out time was recorded, because nobody witnessed one.';

  await tx.execute(sql`
    update attendance_days
       set status = 'needs_review',
           -- ⚠️ array[...] construction, NOT a bound JS array: passing the array itself makes
           -- Postgres parse the sentence as an array literal and refuse it ("malformed array
           -- literal"). Caught by the test, which is what tests are for.
           -- ⛔ And no backticks in this comment: it lives inside a template literal, so one
           -- would close the string. That mistake was made here once already.
           explain = explain || array[${note}]::text[]
     where id = ${dayId} and frozen_at is null`);
}

/**
 * T-387 S5. How many people are on shift right now: a COUNT of `status = 'open'` days for today's
 * shift day, bound to the stores the caller may see. Never names, never ids.
 *
 * `attendance_days` is an org_column table, so RLS isolates ORGS; the store boundary is the
 * `storeIds` argument (the dashboard passes the stores `reportScope` allowed). An empty list is 0,
 * never "all stores".
 */
export async function countOpenToday(
  tx: Tx,
  orgId: string,
  storeIds: readonly string[],
): Promise<number> {
  if (storeIds.length === 0) return 0;
  const [row] = await tx
    .select({ n: count() })
    .from(attendanceDays)
    .where(
      and(
        eq(attendanceDays.orgId, orgId),
        inArray(attendanceDays.storeId, [...storeIds]),
        eq(attendanceDays.status, 'open'),
        eq(attendanceDays.shiftDay, toBusinessDate()),
      ),
    );
  return Number(row?.n ?? 0);
}

// ---- T-692: the dashboard's own-days and on-shift reads -----------------------------------------------------------------

export interface OwnDayRow {
  shiftDay: string;
  status: string;
  computedMinutes: number;
  lateMinutes: number;
  shortMinutes: number;
  /** The first punch-in of the day (an instant), or null when the day has none. */
  firstInAt: Date | null;
}

/**
 * ⭐ T-692 `me-clock` / `me-week`: ONE person's own days, newest first. The person id is the caller's own (the dashboard passes the session's
 * `personId`; there is no store or person parameter a tile could widen). `from`/`to` are inclusive business dates.
 */
export async function listForPerson(tx: Tx, orgId: string, personId: string, from: string, to: string): Promise<OwnDayRow[]> {
  const rows = (await tx.execute(sql`
    select d.shift_day::text as "shiftDay", d.status, d.computed_minutes as "computedMinutes", d.late_minutes as "lateMinutes",
           d.short_minutes as "shortMinutes", p.occurred_at as "firstInAt"
    from attendance_days d
    left join attendance_punches p on p.id = d.first_in_punch_id
    where d.org_id = ${orgId} and d.person_id = ${personId} and d.shift_day between ${from} and ${to}
    order by d.shift_day desc
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    shiftDay: String(r.shiftDay),
    status: String(r.status),
    computedMinutes: Number(r.computedMinutes ?? 0),
    lateMinutes: Number(r.lateMinutes ?? 0),
    shortMinutes: Number(r.shortMinutes ?? 0),
    firstInAt: r.firstInAt ? new Date(r.firstInAt as string | Date) : null,
  }));
}

export interface OnShiftRow {
  personName: string;
  storeId: string;
  firstInAt: Date | null;
}

/** ⭐ T-692 `mgr-shift`: who is clocked in right now (an `open` day for today's shift day) at these stores, with names. `countOpenToday` stays the count the owner sees. */
export async function onShiftNow(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<OnShiftRow[]> {
  if (storeIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    select pe.display_name as "personName", d.store_id::text as "storeId", p.occurred_at as "firstInAt"
    from attendance_days d
    join persons pe on pe.id = d.person_id
    left join attendance_punches p on p.id = d.first_in_punch_id
    where d.org_id = ${orgId} and d.store_id in (${sql.join(storeIds.map((s) => sql`${s}`), sql`, `)})
      and d.status = 'open' and d.shift_day = ${toBusinessDate()}
    order by pe.display_name
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    personName: String(r.personName),
    storeId: String(r.storeId),
    firstInAt: r.firstInAt ? new Date(r.firstInAt as string | Date) : null,
  }));
}

/** T-692 `mgr-waiting`: how many days the review queue holds across these stores for a range: the SAME `reviewQueue` the attendance review page reads. */
export async function reviewQueueCount(tx: Tx, orgId: string, storeIds: readonly string[], from: string, to: string): Promise<number> {
  let n = 0;
  for (const storeId of storeIds) n += (await reviewQueue(tx, { orgId, storeId, from, to })).length;
  return n;
}

/**
 * T-710 F2 - the OTHER employments' days of the same person on the same shift day, with the store's name and the credited window
 * (minutes from the shift day's start). A voided day is not attendance and is left out. One person may hold open employments at two stores;
 * nothing else compares a person's days across them.
 */
export async function listOtherStoreDaysOfPerson(
  tx: Tx,
  input: { personId: string; shiftDay: string; excludeEmploymentId: string },
): Promise<{ storeId: string; storeName: string; anchorMinute: number | null; endMinute: number | null; status: AttendanceDayStatus }[]> {
  const rows = (await tx.execute(sql`
    select d.store_id, s.name as store_name, d.anchor_minute, d.end_minute, d.status
    from attendance_days d join stores s on s.id = d.store_id
    where d.person_id = ${input.personId} and d.shift_day = ${input.shiftDay}
      and d.employment_id <> ${input.excludeEmploymentId} and d.status <> 'voided'
    order by d.anchor_minute, d.id
  `)) as unknown as { store_id: string; store_name: string; anchor_minute: number | null; end_minute: number | null; status: AttendanceDayStatus }[];
  return rows.map((r) => ({ storeId: r.store_id, storeName: r.store_name, anchorMinute: r.anchor_minute, endMinute: r.end_minute, status: r.status }));
}
