'use client';

/**
 * StatusBadge - the T-674 kit's row status: Ready / Needs attention (with a hover list that links to each fix) / Off. It was the menu's "Needs setup" badge (T-672 S3).
 * With `lines` and no `status` it is the attention badge, as before. The list shows on hover, on keyboard focus, and - because a phone has no hover - when the
 * badge is TAPPED (the button toggles it; Escape closes it).
 */
import Link from 'next/link';
import { useId, useState } from 'react';
import { Badge } from './Badge';

export interface SetupLine {
  readonly words: string;
  /** null = no Fix link (the row carries its own action). */
  readonly fixHref: string | null;
}

// A 44px tap height on a phone, the small inline height on a laptop.
const FIX_LINK = 'inline-flex min-h-11 items-center font-semibold underline underline-offset-4 md:min-h-6';

export type StatusKind = 'ready' | 'attention' | 'off';

export function StatusBadge({ lines = [], status }: { lines?: readonly SetupLine[]; status?: StatusKind }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const kind: StatusKind = status ?? 'attention';
  if (kind === 'ready') return <Badge tone="success" label="Ready" />;
  if (kind === 'off') return <Badge tone="closed" label="Off" />;
  return (
    <span className="group relative inline-block" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)} className="inline-flex min-h-11 items-center" aria-label={`Needs setup, ${lines.length} to fix. Show the list.`}>
        <Badge tone="warning" label={`Needs setup · ${lines.length}`} />
      </button>
      <span id={listId} role="dialog" aria-label="What needs setup" className={`absolute right-0 top-full z-20 w-72 rounded-[12px] border border-surface-border bg-surface p-4 text-left text-xs shadow-lg group-focus-within:visible group-hover:visible ${open ? 'visible' : 'invisible'}`}>
        <span className="block font-semibold text-ink">{`${lines.length === 1 ? 'This is' : 'These are'} missing:`}</span>
        <ul className="mt-1 list-disc space-y-1 pl-4 text-ink">
          {lines.map((p, i) => (
            <li key={`${i}-${p.words}`}>
              {p.words}
              {p.fixHref ? (
                <>
                  {' '}
                  <Link href={p.fixHref} className={FIX_LINK}>
                    Fix
                  </Link>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </span>
    </span>
  );
}
