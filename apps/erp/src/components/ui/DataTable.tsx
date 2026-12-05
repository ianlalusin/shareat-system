/**
 * DataTable - the T-674 kit's list. Compact (~52px) rows, group header rows, a sticky header, row hover, numeric columns right-aligned with tabular numbers,
 * and three states said in words: loading, error, empty. On a phone each row is stacked: every cell on its own line with its column name in front.
 * T-675: it pages itself - 10 rows by default, a "Rows per page" selector (10/20/30/50), Previous/Next and the range, all in the URL (`?page=` / `?size=`, or
 * `<pagePrefix>_page` / `<pagePrefix>_size` when a page has two tables). Cells are rendered here, for every row, and handed to the client PagedTable, so a
 * server page can still use it. Server-renderable (no hooks); cells are render functions, so use it from a server page or a client component, not across the boundary.
 */
import { Suspense, isValidElement, type ReactNode } from 'react';
import { PagedTable } from './PagedTable';

/** The words in a rendered cell: strings, numbers, and the children / `label` of elements. A component the server has not expanded contributes only its props. */
export function wordsOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(wordsOf).join(' ');
  if (isValidElement(node)) {
    const p = node.props as { children?: ReactNode; label?: unknown; 'aria-hidden'?: unknown; hidden?: unknown };
    if (p['aria-hidden'] === true || p['aria-hidden'] === 'true' || p.hidden) return '';
    return [typeof p.label === 'string' ? p.label : '', wordsOf(p.children)].filter(Boolean).join(' ');
  }
  return '';
}

export interface DataColumn<Row> {
  readonly key: string;
  readonly header: string;
  /** A number column: right-aligned, tabular figures. */
  readonly numeric?: boolean;
  /** On a phone this cell sits at the right of line 1, beside the name (the first column): a status badge. Other columns go on line 2. */
  readonly phoneRight?: boolean;
  /** On a phone this cell has no column name in front of it (an actions cell) and sits at the right of its line. */
  readonly phoneBare?: boolean;
  /** Extra classes for this cell on a phone only (with the max-md: prefix), e.g. to let a one-line value grow and truncate. */
  readonly phoneClass?: string;
  readonly cell: (row: Row) => ReactNode;
  /** T-675 S2: searched by the search box (default true; an actions column - `phoneBare` - is never searched). Text is `searchText(row)`, else the words found in the cell. */
  readonly searchable?: boolean;
  readonly searchText?: (row: Row) => string;
  /** Sortable by clicking the header (default true; an actions column is not). Numbers, money and dates give their RAW value here so they sort as numbers and dates; without it the cell's words sort by locale. */
  readonly sortable?: boolean;
  readonly sortValue?: (row: Row) => number | string | null;
  /** `'values'`: an enum column (status, kind, store, category) - the control row gets one chip per distinct value, with counts. The value is `filterValue(row)`, else the cell's words. */
  readonly filter?: 'values';
  readonly filterValue?: (row: Row) => string;
}

export type DataTableState = 'ready' | 'loading' | 'error';

export interface DataTableProps<Row> {
  readonly label: string;
  readonly columns: readonly DataColumn<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  /** Rows must already be in group order; a header row is drawn each time the group changes. */
  readonly groupBy?: (row: Row) => string;
  readonly state?: DataTableState;
  /** Said when `rows` is empty, e.g. "No packages yet. Add one to start selling." */
  readonly emptyWords: string;
  readonly loadingWords?: string;
  readonly errorWords?: string;
  /** Two tables on one page: each gets its own URL parameters, `<pagePrefix>_page` and `<pagePrefix>_size`. */
  readonly pagePrefix?: string;
  /** What a row is called in the control row: "Search <noun>" and "84 <noun>". Default "records". */
  readonly noun?: string;
  /** The page already has a server-side Toolbar that searches and filters THIS list: no second search box here (sorting, the count and the column chips stay). */
  readonly toolbar?: boolean;
}

const MESSAGE = 'rounded-[20px] border border-surface-border bg-surface px-4 py-4 text-sm text-muted';
const MESSAGE_ERROR = 'rounded-[20px] border border-surface-border bg-surface px-4 py-4 text-sm text-danger';

export function DataTable<Row>({ label, columns, rows, rowKey, groupBy, state = 'ready', emptyWords, loadingWords = 'Loading...', errorWords = 'This list did not load. Refresh the page to try again.', pagePrefix, noun = 'records', toolbar = false }: DataTableProps<Row>) {
  if (state === 'loading') return <p role="status" data-table-state="loading" className={MESSAGE}>{loadingWords}</p>;
  if (state === 'error') return <p role="alert" data-table-state="error" className={MESSAGE_ERROR}>{errorWords}</p>;
  if (rows.length === 0) return <p data-table-state="empty" className={MESSAGE}>{emptyWords}</p>;
  const cells = (row: Row) => columns.map((c) => c.cell(row));
  const items = rows.map((row) => {
    const cs = cells(row);
    return {
      key: rowKey(row),
      group: groupBy ? groupBy(row) : null,
      cells: cs,
      texts: columns.map((c, i) => (c.searchable === false || c.phoneBare ? '' : c.searchText ? c.searchText(row) : wordsOf(cs[i]))),
      sorts: columns.map((c, i) => (c.sortValue ? c.sortValue(row) : wordsOf(cs[i]))),
      filters: columns.map((c, i) => (c.filter === 'values' ? (c.filterValue ? c.filterValue(row) : wordsOf(cs[i])).replace(/\s+/g, ' ').trim() : null)),
    };
  });
  const cols = columns.map(({ key, header, numeric, phoneRight, phoneBare, phoneClass, sortable, filter }) => ({ key, header, numeric, phoneRight, phoneBare, phoneClass, sortable: sortable !== false && !phoneBare, filter }));
  return (
    <Suspense fallback={null}>
      <PagedTable label={label} columns={cols} items={items} prefix={pagePrefix} noun={noun} toolbar={toolbar} />
    </Suspense>
  );
}
