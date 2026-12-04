import { compare, money, ZERO } from '@shareat/core/money';

interface DayLike {
  readonly businessDate: string;
  readonly owed: string;
  readonly state: string;
}

/**
 * T-675: the end-day reports split in two tables. A day is "not yet remitted" while money is owed on it or its state says so; every other day (remitted, or nothing
 * was owed) goes to the bottom table, newest first until a header is clicked (Ian, 4 Dec 2026). Business dates are YYYY-MM-DD, so a text compare (localeCompare, not a relational operator - T-371) is a date compare.
 */
export function splitDays<D extends DayLike>(days: readonly D[]): { notRemitted: D[]; remittedNewestFirst: D[] } {
  const notRemitted = days.filter((d) => compare(money(d.owed), ZERO) > 0 || d.state === 'unremitted' || d.state === 'partially_remitted');
  const closed = days.filter((d) => !notRemitted.includes(d));
  const remittedNewestFirst = [...closed].sort((a, b) => b.businessDate.localeCompare(a.businessDate));
  return { notRemitted, remittedNewestFirst };
}
