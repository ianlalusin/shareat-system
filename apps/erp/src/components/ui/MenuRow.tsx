/**
 * MenuRow - T-672 S3 (standing rule: all UI compact, minimal white space). One list row that is a grid on a laptop and TWO LINES on a phone:
 *   line 1  the name block (with its small muted sub-line) and the status badge on the right;
 *   line 2  the controls (price, station, switch, Edit, more) inline, wrapping only if they must.
 * `RowHead` and `RowControls` are `md:contents`, so on a laptop their children are the grid cells themselves; put `md:order-N` (use `cell(N)`) on every child to
 * pick its column. Presentational, no hooks - T-674 reuses it for the rest of the ERP.
 */
import type { ReactNode } from 'react';

const ORDER = ['md:order-1', 'md:order-2', 'md:order-3', 'md:order-4', 'md:order-5', 'md:order-6', 'md:order-7', 'md:order-8', 'md:order-9'] as const;
/** The laptop column of a child (1 = first). */
export const cell = (n: number): string => ORDER[n - 1] ?? '';

export function MenuRow({ id, grid, muted, children }: { id?: string; grid: string; muted?: boolean; children: ReactNode }) {
  return (
    <li id={id} className={`flex flex-col gap-1 py-2 text-sm md:gap-0 ${grid} ${muted ? 'text-muted' : ''}`}>
      {children}
    </li>
  );
}

/** Phone line 1: name on the left, status on the right. */
export function RowHead({ children }: { children: ReactNode }) {
  return <div className="flex items-start justify-between gap-2 md:contents">{children}</div>;
}

/** Phone line 2: the controls inline. */
export function RowControls({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 max-sm:flex-nowrap max-sm:gap-x-1 md:contents">{children}</div>;
}
