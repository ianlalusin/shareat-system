'use client';

/**
 * T-529 R1 + T-668 - the Kitchen tab as it is drawn (kitchen-dark.png): one card per table, oldest first. Each line shows what is STILL TO SERVE and two buttons, ✓ Serve and
 * ✗ Cancel (no progress bar: Ian, 30 Nov 2026; T-800: a package order has no Cancel, the server always refuses it). Presentational: the cards arrive built (`cards.ts`) and every tap leaves as a callback (the Kitchen decides whether a quantity
 * dialog opens). Without `canServe` NO Serve, Cancel or Mark all served button is drawn at all (read-only). Tokens only, so the dark theme (row 433)
 * and the light one both read. A late card is told by treatment as well as colour: a tinted header, "Late" in words, and a solid All out button.
 */
import type { KitchenCard } from './cards';

const SERVE = 'min-h-12 min-w-12 shrink-0 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const CANCEL = 'min-h-12 min-w-12 shrink-0 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-3 text-sm font-semibold text-danger hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const ALL_OUT = 'min-h-12 w-full inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const ALL_OUT_LATE = 'min-h-12 w-full inline-flex items-center justify-center gap-2 rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

function Cross() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function Check() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** A take-out card has no stand, so two of them read the same. The last four characters of the table's id tell them apart, by eye and by screen reader. */
export const ticketTag = (sessionId: string): string => sessionId.slice(-4).toUpperCase();

/** What a button is about, for a screen reader: `2 × Pork Belly, table 4` (or the take-out ticket). */
const what = (c: KitchenCard, l: KitchenCard['lines'][number]): string => `${l.qtyShown ? `${l.qty} × ` : ''}${l.name}, ${c.takeOut ? `take-out ${ticketTag(c.sessionId)}` : c.title.toLowerCase()}`;

export function KitchenBoard({ cards, canServe, onServe, onCancel, onAllOut }: { cards: KitchenCard[]; canServe: boolean; onServe: (lineId: string) => void; onCancel: (lineId: string) => void; onAllOut: (lineIds: string[]) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((c) => (
        <section key={c.sessionId} data-session={c.sessionId} data-late={c.late ? 'true' : 'false'} aria-label={c.takeOut ? `Take-out, ticket ${ticketTag(c.sessionId)}` : c.title} className="flex flex-col overflow-hidden rounded-2xl border border-surface-border bg-surface">
          <header className={`flex items-baseline justify-between gap-3 px-4 py-3 ${c.late ? 'bg-danger-surface' : 'bg-closed-soft'}`}>
            <h2 className={`font-display text-2xl font-bold ${c.late ? 'text-danger' : 'text-ink'}`}>{c.title}
              {c.takeOut ? <span className="ml-2 text-sm font-semibold text-muted">#{ticketTag(c.sessionId)}</span> : null}
            </h2>
            <p className={`text-sm font-semibold tabular-nums ${c.late ? 'text-danger' : 'text-muted'}`}>
              {c.late ? 'Late · ' : ''}
              {c.ageLabel}
            </p>
          </header>
          {c.seating ? (
            <div data-seating className="space-y-2 border-b border-surface-border px-4 py-2">
              {c.seating.map((line) => (
                <p key={line} className="text-base font-semibold break-words">{line}</p>
              ))}
            </div>
          ) : null}
          <ul className="flex-1 space-y-1 px-4 py-3">
            {c.lines.map((l) => (
              <li key={l.lineId} data-line={l.lineId} className="flex items-start gap-3">
                {l.qtyShown ? <span className="w-8 shrink-0 pt-3 text-lg font-bold tabular-nums">{l.qty}</span> : null}
                <div className="min-w-0 flex-1 py-3">
                  <p className="text-base">
                    {l.name}
                    {l.tag ? <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs font-semibold text-info">{l.tag}</span> : null}
                  </p>
                  {l.note ? <p className="mt-1 inline-block rounded-lg bg-warning-soft px-2 py-1 text-sm text-warning-ink">{l.note}</p> : null}
                </div>
                {canServe ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" data-erp-size="free" className={SERVE} aria-label={`Serve: ${what(c, l)}`} onClick={() => onServe(l.lineId)}>
                      <Check />
                    </button>
                    {l.lineIds ? null : (
                      <button type="button" data-erp-size="free" className={CANCEL} aria-label={`Cancel: ${what(c, l)}`} onClick={() => onCancel(l.lineId)}>
                        <Cross />
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          {canServe ? (
            <div className="px-4 pb-4">
              <button type="button" data-erp-size="free" className={c.late ? ALL_OUT_LATE : ALL_OUT} onClick={() => onAllOut(c.lines.flatMap((l) => l.lineIds ?? [l.lineId]))}>
                <Check />
                Mark all served
              </button>
            </div>
          ) : null}
        </section>
      ))}
    </div>
  );
}
