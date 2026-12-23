/**
 * Pure Manila calendar-day window rule for shift checklists (T-779 / WO-15).
 *
 * A report belongs to the calendar day in Asia/Manila (never the POS business day).
 * Allowed dates:
 *   - Today (Manila calendar day), at any hour.
 *   - Yesterday (Manila calendar day), ONLY while the current Manila wall-clock hour is strictly
 *     less than `cutoffHour` (from business rule `checklists.yesterday_cutoff_hour`, default 6,
 *     meaning yesterday closes at 06:00 Manila).
 */
import { addDays, businessDayRange, BUSINESS_TIMEZONE, parseBusinessDate, toBusinessDate, type BusinessDate } from '@shareat/core/datetime';

const manilaHourFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIMEZONE,
  hour: 'numeric',
  hourCycle: 'h23',
});

export function manilaHourOf(instant: Date): number {
  return Number(manilaHourFormatter.format(instant)) % 24;
}

export type ChecklistDateWindowVerdict =
  | { readonly ok: true; readonly businessDate: BusinessDate }
  | { readonly ok: false; readonly reason: 'invalid_date' | 'future' | 'too_late'; readonly message: string };

export function checkChecklistDateWindow(
  rawDate: string,
  now: Date,
  cutoffHour: number,
): ChecklistDateWindowVerdict {
  let businessDate: BusinessDate;
  try {
    businessDate = parseBusinessDate(rawDate);
  } catch {
    return {
      ok: false,
      reason: 'invalid_date',
      message: 'Choose a valid checklist date (YYYY-MM-DD).',
    };
  }

  const today = toBusinessDate(now);
  if (businessDate === today) {
    return { ok: true, businessDate };
  }
  if (businessDayRange(businessDate).start.getTime() > businessDayRange(today).start.getTime()) {
    return {
      ok: false,
      reason: 'future',
      message: 'A checklist cannot be submitted for a future date.',
    };
  }
  const yesterday = addDays(today, -1);
  if (businessDate === yesterday && manilaHourOf(now) < cutoffHour) {
    return { ok: true, businessDate };
  }
  const hh = String(cutoffHour).padStart(2, '0');
  return {
    ok: false,
    reason: 'too_late',
    message: `It is too late to submit a checklist for ${businessDate}. Yesterday's checklist closes at ${hh}:00 Manila time.`,
  };
}
