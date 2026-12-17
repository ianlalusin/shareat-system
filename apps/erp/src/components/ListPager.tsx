/**
 * T-737: the pager of a list that pages in the database (the look of PagedTable's pager, but each page is a link, because the next
 * page is a new server read). Nothing is drawn when everything fits on one page. Server-renderable, no hooks.
 *
 * `hrefFor(page)` builds the link, normally `(p) => listHref('/items', { q, kind }, p)` from `@/lib/list-params`.
 */
import Link from 'next/link';

const BTN = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-field-border px-4 text-sm font-semibold hover:bg-canvas';
const OFF = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-field-border px-4 text-sm font-semibold opacity-50';

export function ListPager({
  label,
  page,
  pageSize,
  total,
  hrefFor,
}: {
  readonly label: string;
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly hrefFor: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <nav aria-label={`${label} pages`} data-list-pager className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span aria-live="polite" data-list-range className="tabular-nums text-muted">{`${from}–${to} of ${total}`}</span>
      <span className="flex gap-2">
        {page > 1 ? (
          <Link href={hrefFor(page - 1)} className={BTN}>
            Previous
          </Link>
        ) : (
          <span aria-disabled="true" className={OFF}>
            Previous
          </span>
        )}
        {page < pages ? (
          <Link href={hrefFor(page + 1)} className={BTN}>
            Next
          </Link>
        ) : (
          <span aria-disabled="true" className={OFF}>
            Next
          </span>
        )}
      </span>
    </nav>
  );
}
