/**
 * T-737: what a server-paged list reads from the URL. One reader for every list that pages in the database (the page then
 * passes `page` and `q` to its repo function, which returns `Paged<Row>`; `ListPager` links to the other pages with `listHref`).
 *
 * Parameters: `page` (1-based), `q` (the search box), `from` / `to` (YYYY-MM-DD, a date range), and the named filters the page lists
 * (each filter is a row id, so a value that is not a UUID is dropped: Postgres would refuse it and the page would 500).
 */
import { readQ } from './search';

type Raw = string | string[] | undefined;

export interface ListParams {
  /** The page asked for, 1-based. The repo keeps it inside the real range. */
  page: number;
  q: string;
  from: string | undefined;
  to: string | undefined;
  /** Only the filter names the page asked for, each a valid UUID. */
  filters: Record<string, string>;
  /** True when the page asked for a default date range and the URL named none, so `from`/`to` are that default. */
  rangeDefaulted: boolean;
}

const first = (v: Raw): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? '')).trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The date when it is a real calendar day (2026-02-31 and 2026-13-01 match the shape but are not), else undefined. */
function realDate(v: string): string | undefined {
  if (!DATE.test(v)) return undefined;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? v : undefined;
}

/** First and last day (YYYY-MM-DD) of the month `today` falls in: the default range of a dated list (T-737: lists open on the current month). */
export function monthRange(today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}

/**
 * `rawParams` is the page's searchParams (any interface of optional strings).
 * `defaultRange`: used only when the URL has neither `from` nor `to`. A search form that sends both (even blank) means "all time".
 */
export function readListParams(rawParams: object, filterKeys: readonly string[] = [], defaultRange?: { from: string; to: string }): ListParams {
  const raw = rawParams as Record<string, Raw>;
  const page = Math.floor(Number(first(raw.page)));
  const from = first(raw.from);
  const to = first(raw.to);
  const filters: Record<string, string> = {};
  for (const k of filterKeys) {
    const v = first(raw[k]);
    if (UUID.test(v)) filters[k] = v;
  }
  const rangeDefaulted = !!defaultRange && raw.from === undefined && raw.to === undefined;
  const range = rangeDefaulted ? defaultRange : { from, to };
  return {
    page: Math.max(1, Number.isFinite(page) ? page : 1),
    q: readQ(raw.q),
    from: realDate(range.from),
    to: realDate(range.to),
    filters,
    rangeDefaulted,
  };
}

/**
 * The list's own URL for `page`, keeping every other non-empty param. Page 1 carries no `page` param.
 * `keepBlank`: names kept even when empty (`from`/`to` of an all-time range, so the page does not fall back to its default month).
 */
export function listHref(path: string, params: Record<string, string | undefined>, page: number, keepBlank: readonly string[] = []): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (k !== 'page' && (v || (v === '' && keepBlank.includes(k)))) qs.set(k, v);
  if (page > 1) qs.set('page', String(page));
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}
