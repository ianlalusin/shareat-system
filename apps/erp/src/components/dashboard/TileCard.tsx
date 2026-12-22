import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * T-692: the card every NEW dashboard tile uses (the T-387 tiles keep their own components). A kicker, one big figure, a line of words, and, when
 * the figure has a screen behind it, ONE 44px link with words. Spacing is the 8/16/32 scale: 16px padding, 8px between rows.
 */
export function TileCard({
  id,
  kicker,
  value,
  line,
  href,
  action,
  children,
}: {
  id: string;
  kicker: string;
  value?: string;
  line?: string;
  href?: string | null;
  action?: string;
  children?: ReactNode;
}) {
  return (
    <section aria-label={kicker} data-tile={id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-surface-border p-4 text-ink">
      <p className="m-0 text-xs font-bold uppercase tracking-[0.14em] text-muted">{kicker}</p>
      {value !== undefined ? <p className="m-0 break-words font-display text-3xl font-bold leading-tight tabular-nums">{value}</p> : null}
      {line ? <p className="m-0 text-sm text-muted">{line}</p> : null}
      {children}
      {href && action ? (
        <Link href={href} className="mt-auto inline-flex min-h-11 w-fit items-center rounded-full border border-surface-border px-4 text-sm font-medium motion-safe:transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
          {action}
        </Link>
      ) : null}
    </section>
  );
}

/** A visible tile with nothing in it: one quiet line, never an empty box and never hidden (a hidden zero looks like a missing permission). */
export function NothingWaiting({ id, kicker, line = 'Nothing waiting' }: { id: string; kicker: string; line?: string }) {
  return <TileCard id={id} kicker={kicker} line={line} />;
}

/** A tile whose loader threw: a small card, the rest of the page still renders. */
export function CouldNotLoad({ id, kicker }: { id: string; kicker: string }) {
  return <TileCard id={id} kicker={kicker} line="Could not load" />;
}
