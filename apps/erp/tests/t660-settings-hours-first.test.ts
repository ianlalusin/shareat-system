import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HOURS_FIRST_GRID_NOTE,
  decisionPointMinutes,
  formatDecisionPoint,
  showStartGrid,
} from '../src/app/settings/attendance/hours-first';
import { hoursFirstFacts } from '../src/app/attendance/lib';

/** T-660 - the attendance settings screen and the day row in hours-first mode. */

describe('T-660 settings: the start-hour grid hides in hours_first only', () => {
  it('shows the grid for open and fixed, hides it for hours_first', () => {
    expect(showStartGrid('open')).toBe(true);
    expect(showStartGrid('fixed')).toBe(true);
    expect(showStartGrid('hours_first')).toBe(false);
  });

  it('the decision point is halfway between the half and whole hours: 5 h and 9 h give 7 h 00', () => {
    expect(formatDecisionPoint(decisionPointMinutes('5', '9'))).toBe('7 h 00');
    expect(formatDecisionPoint(decisionPointMinutes('5.00', '10.00'))).toBe('7 h 30');
    expect(formatDecisionPoint(decisionPointMinutes('4.5', '9'))).toBe('6 h 45');
  });

  it('the page asks showStartGrid, keeps the two grid values in hidden inputs, and says why with one line', () => {
    const page = readFileSync(new URL('../src/app/settings/attendance/page.tsx', import.meta.url), 'utf8');
    expect(page).toContain('showStartGrid(cfg.timeMode)');
    expect(page).toContain('type="hidden" name="allowedShiftStartHours"');
    expect(page).toContain('type="hidden" name="anchorWindowMinutes"');
    expect(page).toContain('HOURS_FIRST_GRID_NOTE');
    expect(page).toContain('hours_first');
    expect(HOURS_FIRST_GRID_NOTE.length).toBeGreaterThan(20);
  });
});

describe('T-660 day row: window, late, early out, short', () => {
  const base = { timeMode: 'hours_first', anchorMinute: 430 - 10, endMinute: 970 - 10, computedMinutes: 530, isHalfDay: false, requiredMinutes: 540, lateMinutes: 10, earlyOutMinutes: 0 };

  it('shows the window then each non-zero fact', () => {
    // 12:00 PM is minute 420 from the 05:00 start; 9:00 PM is 960.
    const facts = hoursFirstFacts({ ...base, anchorMinute: 420, endMinute: 960 });
    expect(facts).toEqual(['12:00 PM–9:00 PM', 'late 10m', 'short by 10m']);
  });

  it('is empty for a day judged under another mode, or with no window', () => {
    expect(hoursFirstFacts({ ...base, timeMode: 'open' })).toEqual([]);
    expect(hoursFirstFacts({ ...base, anchorMinute: null })).toEqual([]);
  });

  it('a half day is never shown as short', () => {
    expect(hoursFirstFacts({ ...base, isHalfDay: true, computedMinutes: 300, lateMinutes: 0 }).some((f) => f.startsWith('short'))).toBe(false);
  });
});
