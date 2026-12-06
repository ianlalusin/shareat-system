/**
 * Server-only helpers for `/attendance`. T-195, closing **DEF-113**.
 *
 * ⛔ Until this screen existed, `recordAdjustment` had **no caller outside tests** — six adjustment
 * kinds, fully built and tested, unreachable from the running app. Overtime could never be
 * approved, a `needs_review` day could never be resolved (and nothing else can resolve one, so it
 * would never be paid by anything), and no day could be verified or voided.
 */
import {
  listFaceReviewQueue,
  type FaceReviewItem,
  leaveGrid,
  type LeaveRow,
  attendanceDayDetail,
  attendanceReviewQueue,
  attendanceRoster,
  derivePeriods,
  type DayReviewDetail,
  type QueuedDay,
  type ReviewDayRow,
} from '@shareat/domain';
import { attendanceConfigRepo } from '@shareat/db';
import { AuthorizationError } from '@shareat/auth';
import { withOrgPrincipal } from '../expenses/lib';

export { listStores, withOrgPrincipal } from '../expenses/lib';
export type { StoreOption } from '../expenses/lib';
export { REVIEW_REASON_TEXT } from '@shareat/domain';
export type { DayReviewDetail, QueuedDay, ReviewDayRow };

type Actor = { orgId: string; personId: string };

export async function loadQueue(
  orgId: string,
  actor: Actor,
  input: { storeId: string; from: string; to: string },
): Promise<QueuedDay[]> {
  return withOrgPrincipal(orgId, (tx) => attendanceReviewQueue(tx, actor, input));
}

/**
 * T-659 S3: the camera clock-ins (flagged, no face, manager override) of this store in the last 30 days. A viewer without `manage_attendance` here gets an empty list, not an error:
 * the review screen is already gated by what it reads first. Never a score or a vector.
 */
export async function loadFaceReview(orgId: string, actor: Actor, input: { storeId: string }): Promise<FaceReviewItem[]> {
  try {
    return await withOrgPrincipal(orgId, (tx) => listFaceReviewQueue(tx, actor, input));
  } catch (err) {
    if (err instanceof AuthorizationError) return [];
    throw err;
  }
}

export async function loadRoster(
  orgId: string,
  actor: Actor,
  input: { storeId: string; from: string; to: string },
): Promise<ReviewDayRow[]> {
  return withOrgPrincipal(orgId, (tx) => attendanceRoster(tx, actor, input));
}

/**
 * T-436: pending and approved leave in the period, with Paid / Unpaid per date and a clash flag where punches exist.
 * The kind only - never a note and never a certificate. A viewer without `manage_attendance` here gets an empty grid,
 * not an error: the review screen is already gated by what it reads first.
 */
export async function loadLeaveGrid(
  orgId: string,
  actor: Actor,
  input: { storeId: string; from: string; to: string },
): Promise<LeaveRow[]> {
  try {
    return await withOrgPrincipal(orgId, (tx) => leaveGrid(tx, actor, input));
  } catch (err) {
    if (err instanceof AuthorizationError) return [];
    throw err;
  }
}

export async function loadDay(
  orgId: string,
  actor: Actor,
  dayId: string,
): Promise<DayReviewDetail | undefined> {
  return withOrgPrincipal(orgId, (tx) => attendanceDayDetail(tx, actor, dayId));
}

/**
 * ⭐ The default range is the **current payroll period**, not "this month".
 *
 * That is the question a manager actually has: everything in the period about to be paid must be
 * settled before it is. A calendar month would straddle two runs and hide the deadline.
 */
export async function defaultRange(
  orgId: string,
  storeId: string,
  today: string,
): Promise<{ from: string; to: string; noPolicy: boolean }> {
  const config = await withOrgPrincipal(orgId, (tx) => attendanceConfigRepo.findLive(tx, storeId));
  // DEF-253: with no live policy there is no payroll period to default to; the page says so instead of showing one quiet day.
  if (!config) return { from: today, to: today, noPolicy: true };
  const [y, m] = today.split('-').map(Number) as [number, number];
  const periods = derivePeriods(config, y, m);
  const current = periods.find((p) => p.start <= today && today <= p.end) ?? periods[0];
  return current ? { from: current.start, to: current.end, noPolicy: false } : { from: today, to: today, noPolicy: false };
}

/** Minutes-from-shift-start rendered as a clock time a human reads. */
export function asClock(minute: number | null): string {
  if (minute === null) return '—';
  const total = ((minute % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * T-660. Minutes-from-shift-start as a 12-hour clock a manager reads, counting from the 05:00 shift-day start (so 430 is 12:10 PM).
 * ⚠️ `asClock` above does not add the 05:00 offset; it is left alone because the correction forms feed minutes back through it.
 */
export function asShiftClock(minute: number | null): string {
  if (minute === null) return '—';
  const total = ((minute + 5 * 60) % 1440 + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * T-660. What an hours-first day row says about the shift read back from the clock-out: the window, then each fact that is not zero.
 * Empty for any other mode, or a day with no window (no day credited).
 */
export function hoursFirstFacts(day: {
  timeMode: string | null;
  anchorMinute: number | null;
  endMinute: number | null;
  computedMinutes: number;
  isHalfDay: boolean;
  requiredMinutes: number | null;
  lateMinutes: number;
  earlyOutMinutes: number;
}): string[] {
  if (day.timeMode !== 'hours_first' || day.anchorMinute === null || day.endMinute === null) return [];
  const out = [`${asShiftClock(day.anchorMinute)}–${asShiftClock(day.endMinute)}`];
  if (day.lateMinutes > 0) out.push(`late ${asHours(day.lateMinutes)}`);
  if (day.earlyOutMinutes > 0) out.push(`out early ${asHours(day.earlyOutMinutes)}`);
  if (!day.isHalfDay && day.requiredMinutes !== null && day.computedMinutes > 0 && day.computedMinutes < day.requiredMinutes) {
    out.push(`short by ${asHours(day.requiredMinutes - day.computedMinutes)}`);
  }
  return out;
}

export function asHours(minutes: number): string {
  if (minutes === 0) return '0h';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : h === 0 ? `${m}m` : `${h}h ${m}m`;
}
