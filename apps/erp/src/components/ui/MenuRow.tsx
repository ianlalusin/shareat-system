/**
 * MenuRow - T-672 S3 (standing rule: all UI compact, minimal white space). One list row that is a grid on a laptop and TWO LINES on a phone:
 *   line 1  the name block (with its small muted sub-line) and the status badge on the right;
 *   line 2  (see RowActions.tsx, the one client island) AT MOST three controls (every button, switch, select and in-place cell counts) and a 4th ⋯ button that opens a small modal with every other action stacked, on EVERY width (Ian, 3 Dec 2026; board 5 = B, 20 Dec).
 * `RowHead` and `RowActions` are `md:contents`, so on a laptop their children are the grid cells themselves; put `md:order-N` (use `cell(N)`) on every child to
 * pick its column. T-674 reuses it for the rest of the ERP.
 * T-788: the row is the containing block of its one stretched link (RowNameLink); globals.css lifts every control in a `data-menu-row` above it.
 */
import type { ReactNode } from 'react';

const ORDER = ['md:order-1', 'md:order-2', 'md:order-3', 'md:order-4', 'md:order-5', 'md:order-6', 'md:order-7', 'md:order-8', 'md:order-9', 'md:order-10', 'md:order-11', 'md:order-12'] as const;
/** The laptop column of a child (1 = first). */
export const cell = (n: number): string => ORDER[n - 1] ?? '';

/** What makes a row one tap target: the containing block of its stretched link, with hover and focus only where there is a link. */
export const MENU_ROW_TAP = 'relative has-[[data-row-link]]:hover:bg-canvas has-[[data-row-link]]:focus-within:bg-canvas';

export function MenuRow({ id, grid, muted, children }: { id?: string; grid: string; muted?: boolean; children: ReactNode }) {
  return (
    <li id={id} data-menu-row="" className={`${MENU_ROW_TAP} flex flex-col gap-1 py-2 text-sm md:gap-0 ${grid} ${muted ? 'text-muted' : ''}`}>
      {children}
    </li>
  );
}

/** Phone line 1: name on the left, status on the right. */
export function RowHead({ children }: { children: ReactNode }) {
  return <div className="flex items-start justify-between gap-2 md:contents">{children}</div>;
}

/** A closed gate keeps its column: an empty laptop cell (never rendered on a phone), so later cells stay under their own headers. */
export function Gap({ n }: { n: number }) {
  return <span aria-hidden="true" data-gap={n} className={`max-md:hidden ${cell(n)}`} />;
}
