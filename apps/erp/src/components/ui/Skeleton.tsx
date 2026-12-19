/**
 * Skeleton outlines - UIUX Dec-19 S1. Server-safe (no hooks, no `'use client'`).
 *
 * Bars only: no names, amounts or statuses, so nothing here can be mistaken for data. The shimmer is
 * `.skeleton-sheen` in globals.css, inside the no-preference block; under reduced motion the bars are still.
 * Every outline is `aria-hidden` by itself; the caller (`app/loading.tsx`) owns the `role="status"` wrapper.
 */
const BAR = 'skeleton-sheen bg-surface-border';

/** One bar. Size it with `className` (`h-3 w-1/2`). */
export function SkeletonBlock({ className = 'h-3 w-full' }: { readonly className?: string }) {
  return <div className={`${BAR} ${className}`} />;
}

/** The widths cycle so a column of bars does not read as a solid slab. */
const CELL_WIDTHS = ['w-2/3', 'w-1/2', 'w-3/4', 'w-1/3', 'w-1/2'];

/** A header row plus `rows` body rows of `cols` cells. Past the second column the cells drop out on a phone (tables become cards there). */
export function SkeletonTable({ rows = 8, cols = 5 }: { readonly rows?: number; readonly cols?: number }) {
  const lines = Array.from({ length: rows + 1 }, (_, r) => r);
  const cells = Array.from({ length: cols }, (_, c) => c);
  return (
    <div className="min-w-0 border border-surface-border">
      {lines.map((r) => (
        <div
          key={r}
          data-skeleton-row
          className={`flex h-11 items-center gap-4 px-4 ${r === lines.length - 1 ? '' : 'border-b border-surface-border'}`}
        >
          {cells.map((c) => (
            <div key={c} data-skeleton-cell className={`min-w-0 flex-1 ${c > 1 ? 'hidden md:block' : ''}`}>
              <SkeletonBlock className={`${r === 0 ? 'h-2' : 'h-3'} ${CELL_WIDTHS[(r + c) % CELL_WIDTHS.length]}`} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** A neutral outline for full-screen tools (POS, clock, sign-in, setup): three plain blocks, no table or sidebar shape. */
export function SkeletonPlain() {
  return (
    <div className="min-w-0 space-y-4">
      <SkeletonBlock className="h-11 w-full" />
      <SkeletonBlock className="h-32 w-full" />
      <SkeletonBlock className="h-11 w-1/2" />
    </div>
  );
}

function LabelAndField() {
  return (
    <div data-skeleton-field className="min-w-0 space-y-2">
      <SkeletonBlock className="h-2 w-1/4" />
      <SkeletonBlock className="h-11 w-full" />
    </div>
  );
}

/** A title, a two-column field grid, one short table. */
export function SkeletonRecord() {
  return (
    <div className="min-w-0 space-y-4">
      <SkeletonBlock className="h-6 w-1/2" />
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1, 2, 3, 4, 5].map((k) => (
          <div key={k} className="min-w-0 space-y-2">
            <SkeletonBlock className="h-2 w-1/4" />
            <SkeletonBlock className="h-3 w-2/3" />
          </div>
        ))}
      </div>
      <SkeletonTable rows={4} cols={4} />
    </div>
  );
}

/** Six label+field pairs and one button bar. */
export function SkeletonForm() {
  return (
    <div className="min-w-0 space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1, 2, 3, 4, 5].map((k) => (
          <LabelAndField key={k} />
        ))}
      </div>
      <div data-skeleton-button>
        <SkeletonBlock className="h-11 w-32" />
      </div>
    </div>
  );
}

function Panel() {
  return (
    <div data-skeleton-panel className="min-w-0 space-y-2 border border-surface-border p-4">
      <SkeletonBlock className="h-3 w-1/3" />
      <SkeletonBlock className="h-3 w-full" />
      <SkeletonBlock className="h-3 w-3/4" />
      <SkeletonBlock className="h-3 w-1/2" />
    </div>
  );
}

/** One hero block, a 4-up number strip, two panels. */
export function SkeletonDashboard() {
  return (
    <div className="min-w-0 space-y-4">
      <div data-skeleton-hero className="min-w-0 space-y-2 border border-surface-border p-4">
        <SkeletonBlock className="h-3 w-1/4" />
        <SkeletonBlock className="h-8 w-1/2" />
        <SkeletonBlock className="h-3 w-2/3" />
      </div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[0, 1, 2, 3].map((k) => (
          <div key={k} data-skeleton-stat className="min-w-0 space-y-2 border border-surface-border p-4">
            <SkeletonBlock className="h-2 w-1/2" />
            <SkeletonBlock className="h-6 w-2/3" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel />
        <Panel />
      </div>
    </div>
  );
}
