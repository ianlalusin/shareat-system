import type { ReactNode } from 'react';
import { SignalIcon } from './SignalIcon';

/**
 * SignalCount - T-767 S1. The count chip for a title with several warnings: the signal icon and the number only ("! 2"); the full words
 * ("2 requests out over 7 days") are its aria-label and tip. Same <details> pattern as AttentionDisclosure (the form inside stays
 * mounted, opening works without JavaScript). Start it `open` only when a typed flash is waiting for a form inside it.
 */
export function SignalCount({ kind, count, what, open, children }: {
  readonly kind: 'warning' | 'error';
  readonly count: number;
  /** What the count counts: the chip's accessible name reads "<count> <what>". */
  readonly what: string;
  readonly open?: boolean;
  readonly children?: ReactNode;
}) {
  const words = `${count} ${what}`;
  return (
    <details open={open} data-signal-count={kind} className="group">
      <summary
        aria-label={words}
        data-tip={words}
        className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden"
      >
        <SignalIcon kind={kind} size={20} />
        <span aria-hidden="true">{count}</span>
      </summary>
      {children ? <div className="mt-2">{children}</div> : null}
    </details>
  );
}
