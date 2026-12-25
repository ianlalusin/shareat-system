'use client';

/**
 * RowActions - the action half of MenuRow (T-672 S3, T-767 S2): at most `max` (3) controls in the row on EVERY width (a button, a switch, a select and an in-place cell all count),
 * then a ⋯ button that opens a small modal with every other action stacked. A control past `max` is NOT rendered in the row: the caller lists it in `more.items`.
 * A leaf client island (the sheet's open/closed state); `cell`, MenuRow and RowHead stay server-renderable in MenuRow.tsx.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Dialog } from './Dialog';
import { ROW_LINK_STRETCH } from './Table';

/** One control of a row, in priority order. Only the first `max` render; the rest must be reached through the ⋯ sheet (`more.items`). */
export interface RowControl {
  readonly key: string;
  readonly node: ReactNode;
  /** Classes for the control's phone box (flex-1, ml-auto ...). */
  readonly phoneClass?: string;
}
/** One stacked line of the ⋯ sheet: an optional "label: value" line above the control itself (a select, a segmented choice, or a button that carries its own words). */
export interface SheetItem {
  readonly key: string;
  readonly label?: string;
  readonly value?: string;
  readonly node: ReactNode;
}

const SheetClose = createContext<() => void>(() => undefined);

const editButton = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-edit-for="${id}"]`);

/** Ask the row's own Edit window to open (the Edit button carries `data-edit-for`), so the name, the sheet and the button all do the same thing. */
export function openRowEdit(id: string): void {
  editButton(id)?.click();
}

/** The row name, stretched over its MenuRow: on a phone it is the way into Edit (the item page when this viewer has no Edit); on a laptop it stays a link to the item. */
export function RowNameLink({ id, href, children }: { id: string; href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      data-row-link=""
      className={`inline-flex min-h-11 items-center font-semibold underline-offset-4 hover:underline md:min-h-6 ${ROW_LINK_STRETCH}`}
      onClick={(e) => {
        if (window.matchMedia('(max-width: 767px)').matches && editButton(id)) {
          e.preventDefault();
          openRowEdit(id);
        }
      }}
    >
      {children}
    </a>
  );
}

/** A sheet line whose whole job is to open the row's Edit window (the sheet closes first, so two modals are never stacked). */
export function SheetEditButton({ id, label }: { id: string; label: string }) {
  const close = useContext(SheetClose);
  return (
    <button
      type="button"
      className="inline-flex min-h-11 w-full items-center rounded-[8px] px-2 text-left text-sm hover:bg-canvas"
      onClick={() => {
        close();
        setTimeout(() => openRowEdit(id), 0);
      }}
    >
      {label}
    </button>
  );
}

function DotsIcon() {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="5" cy="12" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="19" cy="12" r="1.75" />
    </svg>
  );
}

/**
 * Line 2 of a MenuRow. On a laptop every control is its own grid cell (`md:contents`); on every width only the first `max` (default 3) render, then the ⋯ button
 * (44 px, named, with a "More" tip) opens a small modal listing every `more` item stacked, one per line. Put Delete / Void / Reverse / Archive LAST in `more.items`.
 * `moreOrder` places the ⋯ in a grid column (the n of `cell(n)`). `children` render as given (read-only cells).
 */
export function RowActions({
  controls,
  max = 3,
  more,
  moreOrder,
  openMore = false,
  children,
}: {
  controls?: readonly RowControl[];
  max?: number;
  more?: { name: string; items: readonly SheetItem[] };
  /** The ⋯ button's grid column on a laptop (the same number `cell(n)` takes). On a phone it is last whatever the number. */
  moreOrder?: number;
  /** Start with the ⋯ sheet open (a refused save of an editor inside it came back with typed values, which must be visible). */
  openMore?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(openMore);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 max-md:flex-nowrap max-md:gap-x-1 md:contents">
      {children}
      {controls?.slice(0, max).map((c) => (
        <div key={c.key} data-row-control={c.key} className={`max-md:flex max-md:min-w-0 max-md:items-center md:contents ${c.phoneClass ?? ''}`}>
          {c.node}
        </div>
      ))}
      {more && more.items.length > 0 && (
        <>
          <button
            type="button"
            data-row-more
            data-tip="More"
            aria-label={`More actions for ${more.name}`}
            aria-haspopup="dialog"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
            style={moreOrder ? { order: moreOrder } : undefined}
            onClick={() => setOpen(true)}
          >
            <DotsIcon />
          </button>
          {(() => {
            const list = (
              <SheetClose.Provider value={() => setOpen(false)}>
                <ul {...(open ? { 'data-row-sheet': '' } : {})} className="flex flex-col gap-1">
                  {more.items.map((it) => (
                    <li key={it.key} className="flex flex-col gap-0.5">
                      {it.label && (
                        <span className="text-xs text-muted">
                          {it.label}
                          {it.value ? `: ${it.value}` : ''}
                        </span>
                      )}
                      {it.node}
                    </li>
                  ))}
                </ul>
              </SheetClose.Provider>
            );
            // The items always exist in the page, in exactly one place: inside the sheet while it is open, otherwise in a hidden
            // holder - so the server HTML carries each form (no-JS and typed values survive) and no id/name is ever duplicated.
            return open ? (
              <Dialog open onClose={() => setOpen(false)} size="sheet" title={more.name}>
                {list}
              </Dialog>
            ) : (
              <div hidden data-row-sheet-closed>
                {list}
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}
