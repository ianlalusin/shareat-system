/**
 * DataTable - the T-674 kit's list. Compact (~52px) rows, group header rows, a sticky header, row hover, numeric columns right-aligned with tabular numbers,
 * and three states said in words: loading, error, empty. On a phone each row is stacked: every cell on its own line with its column name in front.
 * Server-renderable (no hooks); cells are render functions, so use it from a server page or a client component, not across the boundary.
 */
import type { ReactNode } from 'react';

export interface DataColumn<Row> {
  readonly key: string;
  readonly header: string;
  /** A number column: right-aligned, tabular figures. */
  readonly numeric?: boolean;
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
}

const MESSAGE = 'rounded-[20px] border border-surface-border bg-surface px-4 py-6 text-sm text-muted';
const MESSAGE_ERROR = 'rounded-[20px] border border-surface-border bg-surface px-4 py-6 text-sm text-danger';

export function DataTable<Row>({ label, columns, rows, rowKey, groupBy, state = 'ready', emptyWords, loadingWords = 'Loading...', errorWords = 'This list did not load. Refresh the page to try again.' }: DataTableProps<Row>) {
  if (state === 'loading') return <p role="status" data-table-state="loading" className={MESSAGE}>{loadingWords}</p>;
  if (state === 'error') return <p role="alert" data-table-state="error" className={MESSAGE_ERROR}>{errorWords}</p>;
  if (rows.length === 0) return <p data-table-state="empty" className={MESSAGE}>{emptyWords}</p>;
  let lastGroup: string | null = null;
  return (
    <div className="rounded-[20px] border border-surface-border bg-surface">
      <table aria-label={label} className="w-full border-collapse text-sm text-ink max-md:block">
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
          {rows.flatMap((row) => {
            const out: ReactNode[] = [];
            const g = groupBy ? groupBy(row) : null;
            if (g !== null && g !== lastGroup) {
              lastGroup = g;
              out.push(
                <tr key={`group-${g}`} data-group-row className="max-md:block">
                  <th colSpan={columns.length} scope="colgroup" className="border-t border-surface-border bg-canvas px-3 py-1.5 text-left text-xs font-semibold text-muted max-md:block">
                    {g}
                  </th>
                </tr>,
              );
            }
            out.push(
              <tr key={rowKey(row)} className="hover:bg-canvas max-md:block max-md:border-t max-md:border-surface-border max-md:py-1 md:h-[52px]">
                {columns.map((c) => (
                  <td
                    key={c.key}
                    data-label={c.header}
                    className={`px-3 py-1 max-md:flex max-md:items-center max-md:justify-between max-md:gap-3 max-md:before:text-xs max-md:before:text-muted max-md:before:content-[attr(data-label)] md:border-t md:border-surface-border ${c.numeric ? 'tabular-nums md:text-right' : ''}`}
                  >
                    {c.cell(row)}
                  </td>
                ))}
              </tr>,
            );
            return out;
          })}
        </tbody>
      </table>
    </div>
  );
}
