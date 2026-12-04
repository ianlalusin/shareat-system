'use client';

/**
 * RowActions - the phone half of MenuRow (T-672 S3): at most 3 quick controls on a phone, then a 4th ⋯ that opens a small modal with every other action stacked.
 * A leaf client island (the sheet's open/closed state); `cell`, MenuRow and RowHead stay server-renderable in MenuRow.tsx.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Dialog } from './Dialog';

/** One control of a row, in PHONE priority order. Only the first `phoneMax` show on a phone; the rest are reached through the ⋯ sheet. */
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

/** Ask the row's own Edit window to open (the Edit button carries `data-edit-for`), so the name, the sheet and the button all do the same thing. */
export function openRowEdit(id: string): void {
  document.querySelector<HTMLElement>(`[data-edit-for="${id}"]`)?.click();
}

/** The row name: on a phone it is the way into Edit; on a laptop it stays a plain link to the item. */
export function RowNameLink({ id, href, children }: { id: string; href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="inline-flex min-h-11 items-center font-semibold underline-offset-4 hover:underline md:min-h-6"
      onClick={(e) => {
        if (window.matchMedia('(max-width: 767px)').matches) {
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
 * Phone line 2. On a laptop every control is its own grid cell (`md:contents`); under 768px only the first `phoneMax` (default 3) show, then a 4th ⋯ button opens a
 * small modal listing every `more` item stacked, one per line (Ian: "max 3 quick actions per row ... forth 1 must be 3 dots"). `children` render as given
 * (laptop-only cells that hide themselves on a phone).
 */
export function RowActions({
  controls,
  phoneMax = 3,
  more,
  moreOnLaptop,
  openMore = false,
  children,
}: {
  controls?: readonly RowControl[];
  phoneMax?: number;
  more?: { name: string; items: readonly SheetItem[] };
  /** Show the ⋯ button on a laptop too (destructive, rarely used actions live behind it). Default: phone only. */
  moreOnLaptop?: boolean;
  /** Start with the ⋯ sheet open (a refused save of an editor inside it came back with typed values, which must be visible). */
  openMore?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(openMore);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 max-md:flex-nowrap max-md:gap-x-1 md:contents">
      {children}
      {controls?.map((c, i) => (
        <div key={c.key} data-row-control={c.key} data-phone={i < phoneMax ? 'show' : 'hide'} className={i < phoneMax ? `max-md:flex max-md:min-w-0 max-md:items-center md:contents ${c.phoneClass ?? ''}` : 'max-md:hidden md:contents'}>
          {c.node}
        </div>
      ))}
      {more && more.items.length > 0 && (
        <>
          <button
            type="button"
            data-row-more
            aria-label={`More actions for ${more.name}`}
            aria-haspopup="dialog"
            className={moreOnLaptop ? 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink' : 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink md:hidden'}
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
