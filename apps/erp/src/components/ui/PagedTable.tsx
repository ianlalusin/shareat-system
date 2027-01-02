'use client';

/**
 * PagedTable - the client half of DataTable (T-675). It receives the rows already rendered (cells are ReactNodes, never functions), so a server page can use
 * DataTable and the table still pages, searches, filters and sorts in the browser. All state lives in the URL, so a reload or a shared link lands on the same rows:
 * `?page=` `?size=` · `?q=` · `?sort=<column>&dir=desc` · `?f_<column>=<value>`; with a `prefix` every name is `<prefix>_<name>` (two tables on one page).
 * Group header rows are drawn for the group of each page's first row and are not counted as rows.
 * S2 (Ian, 4 Dec 2026): ONE control row above the table - search, a chip per value of each enum column (with counts), the count at the right; on a phone a full
 * width search and a "Filter" and a "Sort" button that open bottom sheets. A table of six rows or fewer with nothing active shows none of it.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Dialog } from './Dialog';
import { Input } from './Input';

export const PAGE_SIZES = [10, 20, 30, 50] as const;
export const DEFAULT_PAGE_SIZE = 10;
/** A table of this many rows or fewer, with no search or filter active, shows no control row and no pager: controls on six rows are noise. */
export const NOISE_ROWS = 6;
export const SEARCH_DEBOUNCE_MS = 150;

export interface PagedColumn {
  readonly key: string;
  readonly header: string;
  readonly numeric?: boolean;
  readonly phoneRight?: boolean;
  readonly phoneBare?: boolean;
  readonly phoneClass?: string;
  readonly sortable?: boolean;
  readonly filter?: 'values';
}

export interface PagedItem {
  readonly key: string;
  readonly group: string | null;
  readonly cells: readonly ReactNode[];
  /** Per column: the words the search matches (empty for a column that is not searched). */
  readonly texts?: readonly string[];
  /** Per column: the raw value the header sorts by. */
  readonly sorts?: readonly (number | string | null)[];
  /** Per column: the enum value a filter chip matches (null for a column with no chips). */
  readonly filters?: readonly (string | null)[];
}

export interface TableParams {
  page: string;
  size: string;
  q: string;
  sort: string;
  dir: string;
  f: string;
}

/** URL parameter names. With a `prefix` (two tables on one page) every name is `<prefix>_<name>`, so the tables never share state. */
export function paramNames(prefix?: string): TableParams {
  const p = prefix ? `${prefix}_` : '';
  return { page: `${p}page`, size: `${p}size`, q: `${p}q`, sort: `${p}sort`, dir: `${p}dir`, f: `${p}f_` };
}

/** What the URL asks for, made safe: a size outside the list is the default; a page outside the range is the nearest page. */
export function readPaging(rawPage: string | null, rawSize: string | null, total: number): { size: number; page: number; pages: number } {
  const asked = Number(rawSize);
  const size = (PAGE_SIZES as readonly number[]).includes(asked) ? asked : DEFAULT_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.floor(Number(rawPage));
  // No relational comparison on a value read from a string (T-371): NaN || 1 is 1, and min/max keep the page inside 1..pages.
  const page = Math.min(Math.max(1, p || 1), pages);
  return { size, page, pages };
}

/** Case- and accent-insensitive: "Café" and "cafe" are the same word. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Numbers by value, text by locale, an empty value last whichever way the column is sorted. */
export function compareRaw(a: number | string | null | undefined, b: number | string | null | undefined, dir: 'asc' | 'desc'): number {
  const an = a === null || a === undefined || a === '';
  const bn = b === null || b === undefined || b === '';
  if (an || bn) return an && bn ? 0 : an ? 1 : -1;
  const c = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
  return dir === 'desc' ? -c : c;
}

const BTN = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-field-border px-4 text-sm font-semibold hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-50';
const CHIP_ON = 'inline-flex min-h-11 items-center gap-2 rounded-full border border-ink bg-ink px-4 text-sm font-semibold text-surface';
const CHIP_OFF = 'inline-flex min-h-11 items-center gap-2 rounded-full border border-surface-border px-4 text-sm font-semibold hover:bg-canvas';

function Chevron({ state }: { readonly state: 'asc' | 'desc' | 'none' }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={`h-3.5 w-3.5 shrink-0 ${state === 'none' ? 'opacity-30' : ''}`}>
      <path d={state === 'desc' ? 'M5 8l5 5 5-5' : state === 'asc' ? 'M5 12l5-5 5 5' : 'M6 8l4-4 4 4M6 12l4 4 4-4'} />
    </svg>
  );
}

export function PagedTable({ label, columns, items, prefix, noun = 'records', toolbar = false }: { readonly label: string; readonly columns: readonly PagedColumn[]; readonly items: readonly PagedItem[]; readonly prefix?: string; readonly noun?: string; readonly toolbar?: boolean }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const names = paramNames(prefix);

  // What this table's own controls say. A server-side Toolbar (`toolbar`) owns the search of its list, so `?q=` is not ours to apply and there is no second search box (the chips of a column the Toolbar does not offer stay).
  const urlQ = sp.get(names.q) ?? '';
  const q = toolbar ? '' : urlQ;
  const filterCols = columns.map((c, i) => ({ c, i })).filter(({ c }) => c.filter === 'values');
  const active = new Map<number, string>();
  for (const { c, i } of filterCols) {
    const v = sp.get(names.f + c.key);
    if (v) active.set(i, v);
  }
  const sortIdx = columns.findIndex((c) => c.key === sp.get(names.sort) && c.sortable);
  const dir: 'asc' | 'desc' = sp.get(names.dir) === 'desc' ? 'desc' : 'asc';

  const tokens = fold(q).split(/\s+/).filter(Boolean);
  const matchesSearch = (it: PagedItem) => {
    if (tokens.length === 0) return true;
    const hay = fold((it.texts ?? []).join(' \n '));
    return tokens.every((t) => hay.includes(t));
  };
  const passes = (it: PagedItem, except = -1) => [...active].every(([i, v]) => i === except || it.filters?.[i] === v);

  const view = useMemo(() => {
    const kept = items.map((it, n) => ({ it, n })).filter(({ it }) => matchesSearch(it) && passes(it));
    if (sortIdx >= 0) {
      // Group order stays the page's own; the sort is inside each group.
      const rank = new Map<string, number>();
      kept.forEach(({ it }) => {
        if (it.group !== null && !rank.has(it.group)) rank.set(it.group, rank.size);
      });
      kept.sort((a, b) => (rank.get(a.it.group ?? '') ?? 0) - (rank.get(b.it.group ?? '') ?? 0) || compareRaw(a.it.sorts?.[sortIdx], b.it.sorts?.[sortIdx], dir) || a.n - b.n);
    }
    return kept.map(({ it }) => it);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, q, sp.toString(), sortIdx, dir]);

  const { size, page, pages } = readPaging(sp.get(names.page), sp.get(names.size), view.length);

  // A search, filter or sort of THIS table changed from outside (back button, a link): back to page 1. Paging parameters, and another table's, are not "a change".
  const own = [...sp.entries()].filter(([k]) => k === names.q || k === names.sort || k === names.dir || k.startsWith(names.f)).map(([k, v]) => `${k}=${v}`).sort().join('&');
  const lastOwn = useRef(own);
  useEffect(() => {
    if (lastOwn.current !== own) {
      lastOwn.current = own;
      if (sp.get(names.page) !== null) go({ [names.page]: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [own]);

  // shortcut: paging, sorting, filtering and search all run in the browser over the rows already loaded, so the URL is updated with history.replaceState (Next
  // keeps useSearchParams in sync) and the server page does NOT re-run its queries. Rows on other pages are unmounted, not hidden - they are not in the DOM.
  function go(change: Record<string, string | null>) {
    // A pending debounced search is flushed into this change, so a chip, sort or size click never loses what was typed and the timer cannot fire later.
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
      if (!(names.q in change)) {
        pushed.current = text.trim();
        change = { [names.q]: text.trim() || null, ...change };
      }
    }
    // Live parameters, never the ones this render captured: two quick changes must not undo each other.
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(change)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const out = next.toString();
    // null, never window.history.state: Next ignores a call that carries its own mark, and the table would not change.
    window.history.replaceState(null, '', out ? `${pathname}?${out}` : pathname);
  }

  // The search box: typing is debounced; the URL is the state.
  const [text, setText] = useState(urlQ);
  const pushed = useRef(urlQ);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (urlQ !== pushed.current) {
      pushed.current = urlQ;
      setText(urlQ);
    }
  }, [urlQ]);
  useEffect(() => () => clearTimeout(timer.current), []);
  function type(value: string) {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      pushed.current = value.trim();
      go({ [names.q]: value.trim() || null, [names.page]: null });
    }, SEARCH_DEBOUNCE_MS);
  }
  function setFilter(key: string, value: string | null) {
    go({ [names.f + key]: value, [names.page]: null });
  }
  function setSort(key: string | null, d: 'asc' | 'desc' | null) {
    go({ [names.sort]: key, [names.dir]: key && d === 'desc' ? 'desc' : null, [names.page]: null });
  }
  /** Header click: ascending, then descending, then the page's own order. */
  function cycle(key: string, idx: number) {
    if (sortIdx !== idx) setSort(key, 'asc');
    else if (dir === 'asc') setSort(key, 'desc');
    else setSort(null, null);
  }
  function clearAll() {
    clearTimeout(timer.current);
    timer.current = undefined;
    pushed.current = '';
    setText('');
    go({ [names.q]: null, [names.page]: null, ...Object.fromEntries(filterCols.map(({ c }) => [names.f + c.key, null])) });
  }

  const [sheet, setSheet] = useState<'filter' | 'sort' | null>(null);
  const searching = q !== '' || text.trim() !== '' || active.size > 0;
  const quiet = items.length <= NOISE_ROWS && !searching;
  const sortWord = sortIdx >= 0 ? `${columns[sortIdx]!.header} ${dir === 'asc' ? '↑' : '↓'}` : 'Default';
  const sortable = columns.map((c, i) => ({ c, i })).filter(({ c }) => c.sortable);
  /** Every value of an enum column, in the order first met, with how many rows each would show now (the search and the OTHER chips applied). */
  const optionsOf = (idx: number) => {
    const m = new Map<string, number>();
    for (const it of items) {
      const v = it.filters?.[idx];
      if (v && !m.has(v)) m.set(v, 0);
    }
    for (const it of items) {
      const v = it.filters?.[idx];
      if (v && matchesSearch(it) && passes(it, idx)) m.set(v, (m.get(v) ?? 0) + 1);
    }
    return [...m];
  };
  const chipGroups = filterCols.map(({ c, i }) => ({ c, i, opts: optionsOf(i) }));
  const noMatch = view.length === 0;
  const total = items.length;

  const from = (page - 1) * size;
  const shown = view.slice(from, from + size);
  const hidePager = view.length <= DEFAULT_PAGE_SIZE && size === DEFAULT_PAGE_SIZE;
  let lastGroup: string | null = null;

  const chipGroup = (g: (typeof chipGroups)[number], stacked?: boolean) => {
    const current = active.get(g.i) ?? null;
    return (
      <div key={g.c.key} role="group" aria-label={`Filter ${g.c.header}`} className={stacked ? 'flex flex-col gap-2' : 'flex flex-wrap gap-1'}>
        <button type="button" aria-pressed={current === null} onClick={() => setFilter(g.c.key, null)} className={current === null ? CHIP_ON : CHIP_OFF}>
          {chipGroups.length > 1 ? `All ${g.c.header.toLowerCase()}` : 'All'}
        </button>
        {g.opts.map(([value, n]) => (
          <button key={value} type="button" aria-pressed={current === value} onClick={() => setFilter(g.c.key, current === value ? null : value)} className={current === value ? CHIP_ON : CHIP_OFF}>
            <span>{value}</span>
            <span data-chip-count className="tabular-nums opacity-70">{n}</span>
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="rounded-[20px] border border-surface-border bg-surface max-md:overflow-hidden">
      {!quiet && (
        <div data-table-controls className="flex flex-wrap items-center gap-2 border-b border-surface-border px-4 py-2 md:flex-nowrap">
          {!toolbar && (
            <Input type="search" value={text} onChange={(e) => type(e.target.value)} placeholder={`Search ${noun}`} aria-label={`Search ${noun}`} className="min-w-0 max-md:!w-full max-md:basis-full md:min-w-48 md:flex-1" />
          )}
          {chipGroups.length > 0 && (
            <>
              <div data-table-chips className="hidden min-w-0 flex-wrap items-center gap-x-2 gap-y-1 md:flex">
                {chipGroups.map((g) => chipGroup(g))}
              </div>
              <button type="button" data-open-sheet="filter" onClick={() => setSheet('filter')} className={`${BTN} md:hidden`}>
                {active.size > 0 ? `Filter · ${active.size}` : 'Filter'}
              </button>
            </>
          )}
          {sortable.length > 0 && (
            <button type="button" data-open-sheet="sort" onClick={() => setSheet('sort')} className={`${BTN} md:hidden`}>
              {`Sort: ${sortWord}`}
            </button>
          )}
          <span data-table-count aria-live="polite" className="ml-auto whitespace-nowrap text-sm tabular-nums text-muted">
            {view.length === total ? `${total} ${noun}` : `${view.length} of ${total}`}
          </span>
        </div>
      )}
      {noMatch ? (
        <p data-table-state="no-match" className="px-4 py-4 text-sm text-muted">
          {q !== '' ? `No ${noun} match "${q}". ` : `No ${noun} match these filters. `}
          <button type="button" onClick={clearAll} className="inline-flex min-h-11 items-center font-semibold text-ink underline underline-offset-2">
            {q !== '' ? 'Clear search' : 'Clear filters'}
          </button>
        </p>
      ) : (
        // overflow-x-auto: a wide table scrolls inside its own box instead of widening the page (the globals.css freeze-header rule already targets this class + shape)
        <div className="relative overflow-x-auto">
        <table aria-label={label} data-phone-own className="w-full border-collapse text-sm text-ink max-md:block">
          <thead className="max-md:sr-only">
            <tr>
              {columns.map((c, i) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={c.sortable ? (sortIdx === i ? (dir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}
                  className={`sticky top-0 z-10 bg-canvas px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted ${c.numeric ? 'text-right' : 'text-left'}`}
                >
                  {c.sortable ? (
                    <>
                      {/* Below md the header is sr-only and the Sort sheet replaces these buttons: they are display:none there (out of the tab order), the words stay for a screen reader. */}
                      <span className="md:hidden">{c.header}</span>
                      {/* Desktop: the look is a 32px row, the tap area is 44px (the ::before reaches 6px past the button above and below). */}
                      <button type="button" onClick={() => cycle(c.key, i)} data-sort-button className={`relative min-h-11 items-center gap-1 uppercase tracking-wide hover:text-ink max-md:hidden md:inline-flex md:min-h-8 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] ${c.numeric ? 'flex-row-reverse' : ''}`}>
                        <span>{c.header}</span>
                        <Chevron state={sortIdx === i ? dir : 'none'} />
                      </button>
                    </>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="max-md:block">
            {shown.flatMap((item) => {
              const out: ReactNode[] = [];
              if (item.group !== null && item.group !== lastGroup) {
                lastGroup = item.group;
                out.push(
                  <tr key={`group-${item.group}`} data-group-row className="max-md:block max-md:!h-auto">
                    <th colSpan={columns.length} scope="colgroup" className="border-t border-surface-border bg-canvas px-4 py-2 text-left text-xs font-semibold text-muted max-md:block max-md:py-1">
                      {item.group}
                    </th>
                  </tr>,
                );
              }
              out.push(
                <tr key={item.key} data-phone-row className="relative hover:bg-canvas max-md:flex max-md:!h-auto max-md:flex-wrap max-md:items-baseline max-md:gap-x-2 max-md:border-t max-md:border-surface-border max-md:px-4 max-md:py-2 max-md:after:order-1 max-md:after:basis-full max-md:after:content-[''] md:h-[52px]">
                  {columns.map((c, i) => {
                    const phone = i === 0 ? 'max-md:min-w-0 max-md:flex-1 max-md:font-medium' : c.phoneRight ? 'max-md:shrink-0' : c.phoneBare ? 'max-md:order-2 max-md:ml-auto max-md:shrink-0' : 'max-md:order-2 max-md:inline-flex max-md:items-baseline max-md:gap-1 max-md:text-xs max-md:before:text-muted max-md:before:content-[attr(data-label)]';
                    return (
                      <td key={c.key} data-label={c.header} className={`px-4 py-1 max-md:px-0 max-md:py-0 ${phone} ${c.phoneClass ?? ''} md:border-t md:border-surface-border ${c.numeric ? 'tabular-nums md:text-right' : ''}`}>
                        {item.cells[i]}
                      </td>
                    );
                  })}
                </tr>,
              );
              return out;
            })}
          </tbody>
        </table>
        </div>
      )}
      {!hidePager && !noMatch && (
        <nav aria-label={`${label} pages`} data-table-pager className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-border px-4 py-2 text-sm">
          <label className="flex items-center gap-2 text-muted">
            <span>Rows per page</span>
            <select value={size} onChange={(e) => go({ [names.size]: e.target.value === String(DEFAULT_PAGE_SIZE) ? null : e.target.value, [names.page]: null })} className="min-h-11 rounded-[12px] border border-field-border bg-field px-4 font-semibold text-ink">
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span aria-live="polite" data-table-range className="tabular-nums text-muted">{`${from + 1}–${Math.min(from + size, view.length)} of ${view.length}`}</span>
          <span className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => go({ [names.page]: page - 1 <= 1 ? null : String(page - 1) })} className={BTN}>
              Previous
            </button>
            <button type="button" disabled={page >= pages} onClick={() => go({ [names.page]: String(page + 1) })} className={BTN}>
              Next
            </button>
          </span>
        </nav>
      )}
      {sheet === 'filter' && (
        <Dialog open onClose={() => setSheet(null)} size="sheet" title="Filter">
          <div data-filter-sheet className="flex flex-col gap-4">
            {chipGroups.map((g) => (
              <div key={g.c.key} className="flex flex-col gap-2">
                {chipGroups.length > 1 && <p className="text-xs font-semibold uppercase tracking-wide text-muted">{g.c.header}</p>}
                {chipGroup(g, true)}
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                clearAll();
                setSheet(null);
              }}
              className={BTN}
            >
              Clear filters
            </button>
          </div>
        </Dialog>
      )}
      {sheet === 'sort' && (
        <Dialog open onClose={() => setSheet(null)} size="sheet" title="Sort">
          <ul data-sort-sheet className="flex flex-col gap-1">
            <li>
              <button
                type="button"
                aria-pressed={sortIdx < 0}
                onClick={() => {
                  setSort(null, null);
                  setSheet(null);
                }}
                className={`${BTN} w-full justify-start ${sortIdx < 0 ? 'bg-canvas' : ''}`}
              >
                Default order
              </button>
            </li>
            {sortable.flatMap(({ c, i }) =>
              (['asc', 'desc'] as const).map((d) => (
                <li key={`${c.key}-${d}`}>
                  <button
                    type="button"
                    aria-pressed={sortIdx === i && dir === d}
                    onClick={() => {
                      setSort(c.key, d);
                      setSheet(null);
                    }}
                    className={`${BTN} w-full justify-start ${sortIdx === i && dir === d ? 'bg-canvas' : ''}`}
                  >
                    {`${c.header} ${d === 'asc' ? '↑' : '↓'}`}
                  </button>
                </li>
              )),
            )}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
