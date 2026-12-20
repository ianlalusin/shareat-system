'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useClampedPop } from './clamp-pop';
import { SignalIcon } from './SignalIcon';

/**
 * SignalCount - T-767 S1. The count chip for a title with several warnings: the signal icon and the number only ("! 2"); the full words
 * ("2 requests out over 7 days") are its aria-label and tip. Render fix: the list opens as an overlay (`position: fixed`, kept inside the
 * screen by clamp-pop.ts), so opening never pushes the page; Esc (focus goes back to the chip) and a click elsewhere close it. The list stays
 * mounted while closed (hidden), so a form inside keeps its state. Start it `open` only when a typed flash is waiting for a form inside it.
 */
export function SignalCount({ kind, count, what, open = false, children }: {
  readonly kind: 'warning' | 'error';
  readonly count: number;
  /** What the count counts: the chip's accessible name reads "<count> <what>". */
  readonly what: string;
  readonly open?: boolean;
  readonly children?: ReactNode;
}) {
  const words = `${count} ${what}`;
  const id = useId();
  const [shown, setShown] = useState(open);
  const wrap = useRef<HTMLSpanElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useClampedPop(shown, chip, pop);

  useEffect(() => {
    if (!shown) return;
    const away = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setShown(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setShown(false);
      chip.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [shown]);

  return (
    <span ref={wrap} data-signal-count={kind} className="relative inline-block">
      <button
        ref={chip}
        type="button"
        aria-label={words}
        aria-expanded={children ? shown : undefined}
        aria-controls={children ? id : undefined}
        data-tip={words}
        onClick={() => setShown((s) => !s)}
        className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        <SignalIcon kind={kind} size={20} />
        <span aria-hidden="true">{count}</span>
      </button>
      {children ? (
        <div
          ref={pop}
          id={id}
          hidden={!shown}
          className="fixed left-0 top-0 z-40 w-max max-w-[min(24rem,calc(100vw-16px))] rounded-[14px] border border-surface-border bg-surface p-4 shadow-lg"
        >
          {children}
        </div>
      ) : null}
    </span>
  );
}
