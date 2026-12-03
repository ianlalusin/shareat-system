'use client';

/**
 * BulkBar - the T-674 kit's "do one thing to the ticked rows" bar. It shows only while something is ticked: how many, a preview line saying exactly what
 * will happen, one action button, and Clear. It sticks to the bottom of the screen so it is in reach on a phone. The caller owns the ticking and the action.
 */
import { Button } from './Button';

export interface BulkBarProps {
  readonly count: number;
  /** What the rows are, e.g. "item". */
  readonly noun: string;
  readonly nounPlural?: string;
  readonly actionLabel: string;
  /** One line of what will happen, e.g. "Switch on at Lipa. Prices stay as they are." */
  readonly preview: string;
  readonly onApply: () => void;
  readonly onClear: () => void;
  readonly busy?: boolean;
}

export function BulkBar({ count, noun, nounPlural, actionLabel, preview, onApply, onClear, busy = false }: BulkBarProps) {
  if (count <= 0) return null;
  const plural = nounPlural ?? `${noun}s`;
  return (
    <section aria-label="Bulk action" data-bulk-bar className="sticky bottom-0 z-20 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[20px] border border-surface-border bg-surface px-4 py-2 shadow-lg">
      <p className="text-sm font-semibold tabular-nums">{`${count} ${count === 1 ? noun : plural} ticked`}</p>
      <p data-bulk-preview className="min-w-0 flex-1 text-sm text-muted">
        {preview}
      </p>
      <Button type="button" variant="ghost" icon={null} onClick={onClear} disabled={busy}>
        Clear
      </Button>
      <Button type="button" variant="primary" icon={null} onClick={onApply} disabled={busy}>
        {busy ? 'Working...' : actionLabel}
      </Button>
    </section>
  );
}
