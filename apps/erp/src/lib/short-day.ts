import { formatBusinessDateTime, toBusinessDate } from '@shareat/core/datetime';

const DAY_MS = 86_400_000;

/** "Dec 1"; a day more than 300 days from today carries its year. */
export function shortDay(date: string): string {
  const at = new Date(`${date}T00:00:00+08:00`);
  const far = Math.abs(new Date(`${toBusinessDate()}T00:00:00+08:00`).getTime() - at.getTime()) > 300 * DAY_MS;
  return formatBusinessDateTime(at, { month: 'short', day: 'numeric', ...(far ? { year: 'numeric' } : {}) });
}
