import { formatBusinessDateTime } from '@shareat/core/datetime';
import { peso } from '../../lib/format';
import { add, compare, money, ZERO } from '@shareat/core/money';

interface DayLike {
  readonly businessDate: string;
  readonly owed: string;
  readonly state: string;
}

/** T-777 S9: a day the drawer paid out more than it took in (`owed < 0`) is never "still owed". */
export function isNegativeOwedDay(owed: string): boolean {
  return compare(money(owed), ZERO) < 0;
}

/**
 * T-675 / T-777 S9: the end-day reports split in two tables. A day is "not yet remitted" while money is owed on it (never when `owed < 0`) or its state says so; every other day (remitted, negative, or nothing
 * was owed) goes to the bottom table, newest first until a header is clicked (Ian, 4 Dec 2026). Business dates are YYYY-MM-DD, so a text compare (localeCompare, not a relational operator - T-371) is a date compare.
 */
export function splitDays<D extends DayLike>(days: readonly D[]): { notRemitted: D[]; remittedNewestFirst: D[] } {
  const notRemitted = days.filter(
    (d) =>
      !isNegativeOwedDay(d.owed) &&
      (compare(money(d.owed), ZERO) > 0 || d.state === 'unremitted' || d.state === 'partially_remitted'),
  );
  const closed = days.filter((d) => !notRemitted.includes(d));
  const remittedNewestFirst = [...closed].sort((a, b) => b.businessDate.localeCompare(a.businessDate));
  return { notRemitted, remittedNewestFirst };
}

/** DEF-1102: the "Covers" choices for two or more owed days (oldest first), with the running total. The last posts '' = every owed day up to the date. */
export function coverChoices(days: readonly { businessDate: string; owed: string }[]): { value: string; label: string }[] {
  if (days.length < 2) return [];
  let total = ZERO;
  return days.map((d, i) => {
    total = add(total, money(d.owed));
    const at = new Date(`${d.businessDate}T00:00:00+08:00`);
    const part = (options: Intl.DateTimeFormatOptions) => formatBusinessDateTime(at, options);
    return {
      value: i === days.length - 1 ? '' : d.businessDate,
      label: `Through ${part({ weekday: 'short' })}, ${part({ day: 'numeric' })} ${part({ month: 'short' })} (${i + 1} day${i === 0 ? '' : 's'}, ${peso(total)})`,
    };
  });
}
