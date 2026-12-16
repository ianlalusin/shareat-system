/**
 * T-737: what a server-paged list reads from the URL. One reader for every list that pages in the database (the page then
 * passes `page` and `q` to its repo function, which returns `Paged<Row>`; `ListPager` links to the other pages with `listHref`).
 *
 * Parameters: `page` (1-based), `q` (the search box), `from` / `to` (YYYY-MM-DD, a date range), and the named filters the page lists.
 */
import { readQ } from './search';

type Raw = string | string[] | undefined;

export interface ListParams {
  /** The page asked for, 1-based. The repo keeps it inside the real range. */
  page: number;
  q: string;
  from: string | undefined;
  to: string | undefined;
  /** Only the filter names the page asked for, each non-empty. */
  filters: Record<string, string>;
}

const first = (v: Raw): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? '')).trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `rawParams` is the page's searchParams (any interface of optional strings). */
export function readListParams(rawParams: object, filterKeys: readonly string[] = []): ListParams {
  const raw = rawParams as Record<string, Raw>;
  const page = Math.floor(Number(first(raw.page)));
  const from = first(raw.from);
  const to = first(raw.to);
  const filters: Record<string, string> = {};
  for (const k of filterKeys) {
    const v = first(raw[k]);
    if (v) filters[k] = v;
  }
  return { page: page >= 1 ? page : 1, q: readQ(raw.q), from: DATE.test(from) ? from : undefined, to: DATE.test(to) ? to : undefined, filters };
}

/** The list's own URL for `page`, keeping every other non-empty param. Page 1 carries no `page` param. */
export function listHref(path: string, params: Record<string, string | undefined>, page: number): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (k !== 'page' && v) qs.set(k, v);
  if (page > 1) qs.set('page', String(page));
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

/** T-737: the default range of a dated list, the month `today` (YYYY-MM-DD) falls in: first day to `today`'s month end. */
export function thisMonthRange(today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}
