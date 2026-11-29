'use client';
/**
 * T-654 S2 - the "⋯" control of a menu tile or a refill row: opens a small panel with "Sold out today" (and "Available again") for the whole item and, when it has several sizes, for each size.
 * Tablet-first: every control is 48 px, there is no hover, and the panel closes by itself once an answer comes back. Only offered to a person who holds `record_sale` on a paired tablet that is
 * online (a sold-out mark is the store's shared truth, so it is never queued offline). The server judges all of it again.
 */
import { useState } from 'react';
import { markState, postSoldOut, type SoldOutMarkLike } from './sold-out-client';
import { POS_STATE_REFRESH_EVENT } from './use-pos-state';

const MORE = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-xl font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const ROW = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export interface SoldOutControlProps {
  readonly itemId: string;
  readonly itemName: string;
  /** The item's sizes when it has more than one; omit for a single-size item or a refill. */
  readonly sizes?: readonly { id: string; label: string }[];
  readonly marks: readonly SoldOutMarkLike[];
  /** Said after an answer (the picker's note line, or the refill screen's problem line). */
  readonly onNote: (text: string) => void;
  /** Open from outside (the tile's long press). */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

export function SoldOutControl({ itemId, itemName, sizes, marks, onNote, open: openProp, onOpenChange }: SoldOutControlProps) {
  const [openState, setOpenState] = useState(false);
  const [busy, setBusy] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (v: boolean) => (onOpenChange ? onOpenChange(v) : setOpenState(v));
  const targets: { variantId: string | null; label: string }[] = [{ variantId: null, label: sizes && sizes.length > 1 ? 'All sizes' : itemName }, ...(sizes && sizes.length > 1 ? sizes.map((s) => ({ variantId: s.id, label: s.label })) : [])];

  const ask = async (variantId: string | null, soldOut: boolean, label: string) => {
    setBusy(true);
    const r = await postSoldOut((...a) => fetch(...a), { menuItemId: itemId, variantId, soldOut });
    setBusy(false);
    if (r.ok) {
      setOpen(false);
      onNote(soldOut ? `${variantId === null ? itemName : `${itemName} ${label}`} is marked sold out for today. Every tablet will show it within seconds.` : `${variantId === null ? itemName : `${itemName} ${label}`} is available again.`);
      // the poll answers at once instead of waiting for its next beat
      const waits: Promise<unknown>[] = [];
      document.dispatchEvent(new CustomEvent(POS_STATE_REFRESH_EVENT, { detail: { waits } }));
      await Promise.all(waits);
    } else {
      onNote(r.error);
    }
  };

  return (
    <div className="relative">
      <button type="button" data-erp-size="free" className={MORE} aria-label={`Sold out options for ${itemName}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open ? (
        <div role="group" aria-label={`Sold out today: ${itemName}`} className="absolute right-0 z-10 mt-1 flex w-60 flex-col gap-2 rounded-2xl border border-surface-border bg-surface p-3 shadow-lg">
          {targets.map((t) => {
            const state = markState(marks, itemId, t.variantId);
            const sold = state === 'whole' || (t.variantId !== null && state === 'size');
            // a size cannot be put back while the WHOLE item is marked: the whole-item row is the one that clears it
            const locked = t.variantId !== null && markState(marks, itemId, null) === 'whole';
            return (
              <button key={t.variantId ?? 'whole'} type="button" data-erp-size="free" className={ROW} disabled={busy || locked} onClick={() => void ask(t.variantId, !sold, t.label)}>
                {sold ? `${t.label}: Available again` : `${t.label}: Sold out today`}
              </button>
            );
          })}
          <button type="button" data-erp-size="free" className={ROW} onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      ) : null}
    </div>
  );
}
