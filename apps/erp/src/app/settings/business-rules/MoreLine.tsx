'use client';

/**
 * MoreLine - T-674 batch 1 (look only). One muted line of a rule's explanation, cut to one line, with a "More" toggle that opens the whole text (and the
 * rule's scheduled changes and history, passed as children) in place. The children are always in the page (hidden until opened), so nothing is lost.
 */
import { useId, useState, type ReactNode } from 'react';

const MORE_BTN = 'inline-flex min-h-11 shrink-0 items-center rounded-full px-2 text-sm font-semibold text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink md:min-h-8';

export function MoreLine({ text, children }: { text: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <p id={id} data-more-text data-open={open ? 'true' : 'false'} className={open ? 'min-w-0 flex-1 text-sm text-muted' : 'min-w-0 flex-1 truncate text-sm text-muted'}>
          {text}
        </p>
        <button type="button" className={MORE_BTN} aria-expanded={open} aria-controls={`${id}-more`} onClick={() => setOpen((o) => !o)}>
          {open ? 'Less' : 'More'}
        </button>
      </div>
      <div id={`${id}-more`} hidden={!open} className="mt-2 space-y-3">
        {children}
      </div>
    </div>
  );
}
