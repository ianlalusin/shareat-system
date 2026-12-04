'use client';

/**
 * PagedTable - the client half of DataTable (T-675). It receives the rows already rendered (cells are ReactNodes, never functions), so a server page can use
 * DataTable and the table still pages in the browser. Paging state lives in the URL (`?page=`, `?size=`; with a `prefix`, `<prefix>_page` / `<prefix>_size`),
 * so a reload or a shared link lands on the same page. Group header rows are drawn for the group of each page's first row and are not counted as rows.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

export const PAGE_SIZES = [10, 20, 30, 50] as const;
export const DEFAULT_PAGE_SIZE = 10;

export interface PagedColumn {
  readonly key: string;
  readonly header: string;
  readonly numeric?: boolean;
  readonly phoneRight?: boolean;
  readonly phoneBare?: boolean;
  readonly phoneClass?: string;
}

export interface PagedItem {
  readonly key: string;
  readonly group: string | null;
  readonly cells: readonly ReactNode[];
}

export function paramNames(prefix?: string): { page: string; size: string } {
  return prefix ? { page: `${prefix}_page`, size: `${prefix}_size` } : { page: 'page', size: 'size' };
}

/** What the URL asks for, made safe: a size outside the list is the default; a page outside the range is the nearest page. */
export function readPaging(rawPage: string | null, rawSize: string | null, total: number): { size: number; page: number; pages: number } {
  const asked = Number(rawSize);
  const size = (PAGE_SIZES as readonly number[]).includes(asked) ? asked : DEFAULT_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.floor(Number(rawPage));
  const page = Number.isFinite(p) && p >= 1 ? Math.min(p, pages) : 1;
  return { size, page, pages };
}

const BTN = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-field-border px-3 text-sm font-semibold hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-50';

export function PagedTable({ label, columns, items, prefix }: { readonly label: string; readonly columns: readonly PagedColumn[]; readonly items: readonly PagedItem[]; readonly prefix?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const names = paramNames(prefix);
  const { size, page, pages } = readPaging(sp.get(names.page), sp.get(names.size), items.length);

  // A search or filter changed (any parameter that is not a paging one): back to page 1. Paging parameters, ours or another table's, are not "a change".
  const others = [...sp.entries()].filter(([k]) => !/(^|_)(page|size)$/.test(k)).map(([k, v]) => `${k}=${v}`).sort().join('&');
  const lastOthers = useRef(others);
  useEffect(() => {
    if (lastOthers.current !== others) {
      lastOthers.current = others;
      if (sp.get(names.page) !== null) go({ [names.page]: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [others]);

  function go(change: Record<string, string | null>) {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(change)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const q = next.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  }

  const from = (page - 1) * size;
  const shown = items.slice(from, from + size);
  const hidePager = items.length <= DEFAULT_PAGE_SIZE && size === DEFAULT_PAGE_SIZE;
  let lastGroup: string | null = null;
  return (
    <div className="rounded-[20px] border border-surface-border bg-surface max-md:overflow-hidden">
      <table aria-label={label} data-phone-own className="w-full border-collapse text-sm text-ink max-md:block">
        <thead className="max-md:sr-only">
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`sticky top-0 z-10 bg-canvas px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted md:top-14 ${c.numeric ? 'text-right' : 'text-left'}`}>
                {c.header}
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
                  <th colSpan={columns.length} scope="colgroup" className="border-t border-surface-border bg-canvas px-3 py-1.5 text-left text-xs font-semibold text-muted max-md:block max-md:py-1">
                    {item.group}
                  </th>
                </tr>,
              );
            }
            out.push(
              <tr key={item.key} data-phone-row className="hover:bg-canvas max-md:flex max-md:!h-auto max-md:flex-wrap max-md:items-baseline max-md:gap-x-3 max-md:border-t max-md:border-surface-border max-md:px-3 max-md:py-1.5 max-md:after:order-1 max-md:after:basis-full max-md:after:content-[''] md:h-[52px]">
                {columns.map((c, i) => {
                  const phone = i === 0 ? 'max-md:min-w-0 max-md:flex-1 max-md:font-medium' : c.phoneRight ? 'max-md:shrink-0' : c.phoneBare ? 'max-md:order-2 max-md:ml-auto max-md:shrink-0' : 'max-md:order-2 max-md:inline-flex max-md:items-baseline max-md:gap-1 max-md:text-xs max-md:before:text-muted max-md:before:content-[attr(data-label)]';
                  return (
                    <td key={c.key} data-label={c.header} className={`px-3 py-1 max-md:px-0 max-md:py-0 ${phone} ${c.phoneClass ?? ''} md:border-t md:border-surface-border ${c.numeric ? 'tabular-nums md:text-right' : ''}`}>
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
      {!hidePager && (
        <nav aria-label={`${label} pages`} data-table-pager className="flex flex-wrap items-center justify-between gap-3 border-t border-surface-border px-3 py-2 text-sm">
          <label className="flex items-center gap-2 text-muted">
            <span>Rows per page</span>
            <select value={size} onChange={(e) => go({ [names.size]: e.target.value === String(DEFAULT_PAGE_SIZE) ? null : e.target.value, [names.page]: null })} className="min-h-11 rounded-[12px] border border-field-border bg-field px-3 font-semibold text-ink">
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span aria-live="polite" data-table-range className="tabular-nums text-muted">{`${from + 1}–${Math.min(from + size, items.length)} of ${items.length}`}</span>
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
    </div>
  );
}
