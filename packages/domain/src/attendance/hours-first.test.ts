import { describe, expect, it } from 'vitest';
import { computeDay, type DayPolicy, type DayPunch } from './compute-day';
import { parseShiftDay, shiftDayRange } from './shift-day';

/**
 * T-660 - hours-first attendance. Ian, 29 Nov 2026: the shift is read back from the clock-out; late and early are judged only
 * once the day type is known. The worked-examples table is the test table (whole 9 h, half 5 h, no breaks).
 */

const DAY = parseShiftDay('2026-03-10');
const DAY_START = shiftDayRange(DAY).start.getTime();
const at = (m: number): Date => new Date(DAY_START + m * 60_000);
/** Wall clock `h:mm` (h may be 24+ for the next morning) to minutes from the 05:00 shift start. */
const t = (h: number, m = 0) => (h - 5) * 60 + m;

const policy = (over: Partial<DayPolicy> = {}): DayPolicy => ({
  requiredMinutes: 9 * 60,
  halfDayMinutes: 5 * 60,
  shortShiftHalfDayOt: true,
  halfDayOnMissingTap: false,
  // The Lipa grid has no 12-14: in hours-first it must not matter.
  allowedShiftStartHours: [9, 10, 11, 15, 16, 17, 18],
  lateGraceMinutes: 0,
  earlyOutGraceMinutes: 0,
  undertimeGraceMinutes: 0,
  nightDiffEnabled: true,
  nightDiffStartHour: 22,
  nightDiffEndHour: 6,
  allowableBreakMinutes: 60,
  anchorWindowMinutes: 30,
  timeMode: 'hours_first',
  ...over,
});
const day = (inMin: number, outMin: number, over: Partial<DayPolicy> = {}, extra: DayPunch[] = []) =>
  computeDay({
    shiftDay: DAY,
    punches: [
      { occurredAt: at(inMin), intent: 'in', arrivalLagMs: 0 },
      ...extra,
      { occurredAt: at(outMin), intent: 'out', arrivalLagMs: 0 },
    ],
    policy: policy(over),
  });

describe('T-660 the worked-examples table', () => {
  it('12:10 to 21:00: whole day, short 10, window 12-21, late 10', () => {
    const r = day(t(12, 10), t(21));
    expect(r).toMatchObject({ isHalfDay: false, computedMinutes: 530, shortMinutes: 10, anchorMinute: t(12), endMinute: t(21), lateMinutes: 10, earlyOutMinutes: 0, pendingOtMinutes: 0 });
    expect(r.explain.join(' ')).toContain('Whole day, 12:00 PM–9:00 PM. 10 min late.');
  });
  it('12:10 to 22:00: whole day, window 13-22, early arrival 50 raised as pending OT', () => {
    expect(day(t(12, 10), t(22))).toMatchObject({ isHalfDay: false, computedMinutes: 540, shortMinutes: 0, anchorMinute: t(13), endMinute: t(22), lateMinutes: 0, earlyArrivalMinutes: 50, pendingOtMinutes: 50 });
  });
  it('12:10 to 21:40: window 13-22, early arrival 50 as pending OT, early out 20', () => {
    expect(day(t(12, 10), t(21, 40))).toMatchObject({ isHalfDay: false, shortMinutes: 0, anchorMinute: t(13), endMinute: t(22), earlyArrivalMinutes: 50, pendingOtMinutes: 50, earlyOutMinutes: 20, lateMinutes: 0 });
  });
  it('12:10 to 20:50: short 20, window 12-21, late 10, early out 10 (adds up to the 20 short)', () => {
    const r = day(t(12, 10), t(20, 50));
    expect(r).toMatchObject({ isHalfDay: false, shortMinutes: 20, anchorMinute: t(12), endMinute: t(21), lateMinutes: 10, earlyOutMinutes: 10, pendingOtMinutes: 0 });
    expect(r.lateMinutes + r.earlyOutMinutes).toBe(r.shortMinutes);
  });
  it('12:10 to 19:00: half day (under 7:00), window 14-19, early arrival 110 as pending OT', () => {
    expect(day(t(12, 10), t(19))).toMatchObject({ isHalfDay: true, computedMinutes: 300, anchorMinute: t(14), endMinute: t(19), lateMinutes: 0, earlyArrivalMinutes: 110, pendingOtMinutes: 110 });
  });
  it('12:10 to 19:20: whole day at 7:10, short by 110, no late label because the out is after the window end', () => {
    const r = day(t(12, 10), t(19, 20));
    expect(r).toMatchObject({ isHalfDay: false, shortMinutes: 110, endMinute: t(19), lateMinutes: 0, earlyOutMinutes: 0, pendingOtMinutes: 0 });
    expect(r.explain.join(' ')).toContain('Short by 1 h 50 min');
  });
  it('12:10 to 16:00: no day, 3:50 pending OT', () => {
    expect(day(t(12, 10), t(16))).toMatchObject({ computedMinutes: 0, isHalfDay: false, pendingOtMinutes: 230, anchorMinute: null });
  });
  it('22:00 to 07:00 next day: whole day across midnight, night differential 22-06', () => {
    const r = day(t(22), t(31));
    expect(r).toMatchObject({ isHalfDay: false, computedMinutes: 540, shortMinutes: 0, anchorMinute: t(22), endMinute: t(31), lateMinutes: 0, nightDiffMinutes: 480 });
  });
});

describe('T-660 the decision point and the snap', () => {
  it('6:59 worked is a half day, 7:00 is a whole day (the derived midpoint of 5 h and 9 h)', () => {
    expect(day(t(12), t(18, 59)).isHalfDay).toBe(true);
    const whole = day(t(12), t(19));
    expect(whole.isHalfDay).toBe(false);
    expect(whole.shortMinutes).toBe(120);
  });
  it('the midpoint follows the store hours, never a constant (half 6 h, whole 10 h: 8:00)', () => {
    expect(day(t(12), t(19, 59), { halfDayMinutes: 360, requiredMinutes: 600 }).isHalfDay).toBe(true);
    expect(day(t(12), t(20), { halfDayMinutes: 360, requiredMinutes: 600 }).isHalfDay).toBe(false);
  });
  it('a clock-out exactly on the half hour snaps to the EARLIER hour; one minute past goes later', () => {
    expect(day(t(12, 30), t(21, 30)).endMinute).toBe(t(21));
    expect(day(t(12, 30), t(21, 31)).endMinute).toBe(t(22));
    expect(day(t(12, 30), t(21, 29)).endMinute).toBe(t(21));
  });
  it('under the half-day hours there is no day, and under an hour nothing is raised at all', () => {
    expect(day(t(12), t(16, 59))).toMatchObject({ computedMinutes: 0, pendingOtMinutes: 299 });
    expect(day(t(12), t(12, 59))).toMatchObject({ computedMinutes: 0, pendingOtMinutes: 0 });
  });
  it('a break beyond the allowance is not worked time and can move the day type', () => {
    // 12:00-19:30 is 7:30 span; a 2 h break against a 1 h allowance leaves 6:30 worked, a half day.
    const r = day(t(12), t(19, 30), {}, [
      { occurredAt: at(t(14)), intent: 'break_start', arrivalLagMs: 0 },
      { occurredAt: at(t(16)), intent: 'break_end', arrivalLagMs: 0 },
    ]);
    expect(r).toMatchObject({ isHalfDay: true, breakOverMinutes: 60 });
  });
});

describe('T-660 the grid stops judging anyone, and other modes are untouched', () => {
  it('a clock-in off the store grid raises no start_not_allowed and no anchor mode', () => {
    const r = day(t(12, 10), t(21), { allowedShiftStartHours: [9, 10, 11] });
    expect(r.anomalies).not.toContain('start_not_allowed');
    expect(r.anchorMode).toBe('exact');
  });
  it('without the mode (or in open mode) the same punches still go through the anchor rules', () => {
    const noMode = day(t(12, 10), t(21), { timeMode: undefined, allowedShiftStartHours: [9, 10, 11, 15] });
    expect(noMode.anomalies).toContain('start_not_allowed');
    expect(noMode.shortMinutes).toBeUndefined();
    const open = day(t(12, 10), t(21), { timeMode: 'open', allowedShiftStartHours: [9, 10, 11, 12, 15] });
    expect(open.anchorMinute).toBe(t(12));
    expect(open.lateMinutes).toBe(10);
    expect(open.shortMinutes).toBeUndefined();
  });
  it('late minutes are recorded raw, and the chargeable figure is only the part past the grace', () => {
    const r = day(t(12, 10), t(21), { lateGraceMinutes: 15 });
    expect(r.lateMinutes).toBe(10);
    expect(r.lateChargeableMinutes).toBe(0);
    expect(day(t(12, 25), t(21), { lateGraceMinutes: 15 }).lateChargeableMinutes).toBe(10);
  });
  it('credited minutes never exceed the whole-day hours however long they stayed', () => {
    expect(day(t(10), t(22)).computedMinutes).toBe(540);
  });
});
