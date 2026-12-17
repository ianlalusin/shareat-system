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

/** The date when it is a real calendar day in 2000..2100 (2026-02-31 and 2026-13-01 match the shape but are not; 3000-01-01 is a real day the business date helpers refuse), else undefined. */
function realDate(v: string): string | undefined {
  if (!DATE.test(v)) return undefined;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  if (y < 2000 || y > 2100) return undefined;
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

/**
 * The date range a dated list with a lookup box actually uses (T-737 S4). Opens on `month`; a lookup (`q`) finds a record from any month,
 * unless the person narrowed the dates themselves: a form that still shows the default month is not "narrowed", so the range is dropped.
 */
export function lookupRange(p: Pick<ListParams, 'q' | 'from' | 'to' | 'rangeDefaulted'>, month: { from: string; to: string }): { from: string | undefined; to: string | undefined } {
  return p.q && rangeUntouched(p, month) ? { from: undefined, to: undefined } : { from: p.from, to: p.to };
}

/** True when the range is still the default month: none in the URL, or a form that sent the pre-filled month back unchanged. */
export function rangeUntouched(p: Pick<ListParams, 'from' | 'to' | 'rangeDefaulted'>, month: { from: string; to: string }): boolean {
  return p.rangeDefaulted || (p.from === month.from && p.to === month.to);
}

/**
 * The date range of a list filtered to OPEN work (T-737 S3: a sales-day status such as "waiting for verification"). Work that is still open must not
 * hide behind the default month, so while the range is untouched it is dropped; a range the person typed is kept.
 */
export function openWorkRange(p: Pick<ListParams, 'from' | 'to' | 'rangeDefaulted'>, month: { from: string; to: string }, openWork: boolean): { from: string | undefined; to: string | undefined } {
  return openWork && rangeUntouched(p, month) ? { from: undefined, to: undefined } : { from: p.from, to: p.to };
}

/** A business-date range as instants: `fromAt` = the start of `from` (Manila), `toAt` = the start of the day AFTER `to` (so `to` is included). Manila is UTC+8, no daylight saving. */
export function rangeInstants(range: { from: string | undefined; to: string | undefined }): { fromAt: Date | undefined; toAt: Date | undefined } {
  const toAt = range.to ? new Date(new Date(`${range.to}T00:00:00+08:00`).getTime() + 86_400_000) : undefined;
  return { fromAt: range.from ? new Date(`${range.from}T00:00:00+08:00`) : undefined, toAt };
}
