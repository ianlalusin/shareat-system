/**
 * The Tablets page's staff search and quick filters - pure, so the screen and its tests share one rule and no server code rides into the browser.
 * Search matches the name or the Employee ID as you type; a filter keeps one status. Order is never changed here (the loader orders the list).
 */
export type StaffFilter = 'all' | 'needs_pin' | 'cannot';

export interface FilterableStaff {
  readonly name: string;
  readonly employeeId: string | null;
  readonly status: 'ready' | 'no_pin' | 'cannot';
}

export const STAFF_FILTERS: readonly { key: StaffFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'needs_pin', label: 'Needs a PIN' },
  { key: 'cannot', label: 'Cannot use the POS' },
];

export function matchesFilter(s: FilterableStaff, filter: StaffFilter): boolean {
  if (filter === 'needs_pin') return s.status === 'no_pin';
  if (filter === 'cannot') return s.status === 'cannot';
  return true;
}

export function matchesQuery(s: FilterableStaff, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return s.name.toLowerCase().includes(q) || (s.employeeId !== null && s.employeeId.toLowerCase().includes(q));
}

export function filterStaff<T extends FilterableStaff>(rows: readonly T[], query: string, filter: StaffFilter): T[] {
  return rows.filter((s) => matchesFilter(s, filter) && matchesQuery(s, query));
}

/** The count on each chip: how many people it would show for the words typed so far. */
export function filterCounts(rows: readonly FilterableStaff[], query: string): Record<StaffFilter, number> {
  const typed = rows.filter((s) => matchesQuery(s, query));
  return {
    all: typed.length,
    needs_pin: typed.filter((s) => matchesFilter(s, 'needs_pin')).length,
    cannot: typed.filter((s) => matchesFilter(s, 'cannot')).length,
  };
}
