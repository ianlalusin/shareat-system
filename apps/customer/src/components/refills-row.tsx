'use client';

import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * T-738 rules 9 and 10 - the one collapsed "Refills xN" row that closes the Done list (and the bill's line list). Count only, no price, 44px or taller, a chevron icon. A tap opens the per-item totals
 * ("Pork x5") with a 200 ms fade (the kit's motion-backdrop), a second tap closes them. Nothing to show (count 0) renders nothing.
 */
export function RefillsRow({ count, totals }: { count: number; totals: readonly { name: string; qty: number }[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (count <= 0) return null;
  return (
    <div className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        title="Free package refills, counted"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-[52px] w-full items-center gap-2 font-display text-base font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>Refills</span>
        <span className="tabular-nums text-muted-foreground">{`×${count}`}</span>
        <span className={`ml-auto flex h-11 w-11 items-center justify-center transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}>
          <ChevronDown className="h-5 w-5" aria-hidden="true" />
        </span>
      </button>
      {open ? (
        <ul id={id} className="motion-backdrop space-y-2 pb-2 text-sm">
          {totals.map((t) => (
            <li key={t.name} className="flex justify-between gap-4">
              <span>{t.name}</span>
              <span className="tabular-nums text-muted-foreground">{`×${t.qty}`}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
