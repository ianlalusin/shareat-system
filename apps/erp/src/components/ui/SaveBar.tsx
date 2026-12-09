import type { ReactNode } from 'react';

/**
 * The sticky bottom bar of a long form: the save stays on screen while the form scrolls under it.
 * T-691 S3, ACTION ROW: right-aligned, the primary rightmost (a secondary to its left), full width on a phone
 * (`[data-save-bar]` shares the phone rules of the dialog action band, globals.css).
 */
export function SaveBar({ children }: { readonly children: ReactNode }) {
  return <div data-save-bar className="sticky bottom-0 z-10 -mx-2 flex flex-wrap items-center justify-end gap-2 border-t border-surface-border bg-canvas/95 px-2 py-2 backdrop-blur">{children}</div>;
}
