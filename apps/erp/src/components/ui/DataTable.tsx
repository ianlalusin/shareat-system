/**
 * DataTable - the T-674 kit's list. Compact (~52px) rows, group header rows, a sticky header, row hover, numeric columns right-aligned with tabular numbers,
 * and three states said in words: loading, error, empty. On a phone each row is stacked: every cell on its own line with its column name in front.
 * T-675: it pages itself - 10 rows by default, a "Rows per page" selector (10/20/30/50), Previous/Next and the range, all in the URL (`?page=` / `?size=`, or
 * `<pagePrefix>_page` / `<pagePrefix>_size` when a page has two tables). Cells are rendered here, for every row, and handed to the client PagedTable, so a
 * server page can still use it. Server-renderable (no hooks); cells are render functions, so use it from a server page or a client component, not across the boundary.
 */
import { Suspense, type ReactNode } from 'react';
import { PagedTable } from './PagedTable';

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
}

const MESSAGE = 'rounded-[20px] border border-surface-border bg-surface px-4 py-6 text-sm text-muted';
const MESSAGE_ERROR = 'rounded-[20px] border border-surface-border bg-surface px-4 py-6 text-sm text-danger';

export function DataTable<Row>({ label, columns, rows, rowKey, groupBy, state = 'ready', emptyWords, loadingWords = 'Loading...', errorWords = 'This list did not load. Refresh the page to try again.', pagePrefix }: DataTableProps<Row>) {
  if (state === 'loading') return <p role="status" data-table-state="loading" className={MESSAGE}>{loadingWords}</p>;
  if (state === 'error') return <p role="alert" data-table-state="error" className={MESSAGE_ERROR}>{errorWords}</p>;
  if (rows.length === 0) return <p data-table-state="empty" className={MESSAGE}>{emptyWords}</p>;
  const items = rows.map((row) => ({ key: rowKey(row), group: groupBy ? groupBy(row) : null, cells: columns.map((c) => c.cell(row)) }));
  const cols = columns.map(({ key, header, numeric, phoneRight, phoneBare, phoneClass }) => ({ key, header, numeric, phoneRight, phoneBare, phoneClass }));
  return (
    <Suspense fallback={null}>
      <PagedTable label={label} columns={cols} items={items} prefix={pagePrefix} />
    </Suspense>
  );
}
