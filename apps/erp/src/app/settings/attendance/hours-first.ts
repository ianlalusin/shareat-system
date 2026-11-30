/**
 * T-660. Pure helpers for the hours-first view of the attendance settings screen.
 *
 * In `hours_first` mode the store start-hour grid judges nobody, so the screen hides it and shows the one derived number that
 * matters: the decision point between a half day and a whole day. It is DERIVED from the two hours the store sets, never a setting.
 */
export type TimeModeValue = 'open' | 'fixed' | 'hours_first';

/** The start-hour grid and its anchor window apply to every mode except hours-first. */
export const showStartGrid = (mode: TimeModeValue): boolean => mode !== 'hours_first';

/** Halfway between the half-day hours and the whole-day hours, in minutes (5 h and 9 h give 420). */
export function decisionPointMinutes(halfDayHours: string, wholeDayHours: string): number {
  const toMin = (h: string) => Math.round(Number(h) * 60);
  return (toMin(halfDayHours) + toMin(wholeDayHours)) / 2;
}

/** "7 h 00" style. Halves of a minute round down; the point is shown to the minute. */
export function formatDecisionPoint(minutes: number): string {
  const m = Math.floor(minutes);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

export const HOURS_FIRST_GRID_NOTE =
  'Start times are not used in this mode. The shift is read from when someone clocks out, so nobody is marked late or early before the day is known.';
