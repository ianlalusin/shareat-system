/**
 * Segmented - T-672 S3. A small either/or choice drawn as joined buttons (Meat | Side). Presentational: the caller owns what picking does. Each segment is a
 * 44px radio-style button; the chosen one is filled.
 */
export interface SegmentedProps<V extends string> {
  readonly label: string;
  readonly value: V;
  readonly options: readonly { value: V; label: string }[];
  readonly onPick: (v: V) => void;
  readonly blockedBecause?: string | null;
  readonly busy?: boolean;
}

export function Segmented<V extends string>({ label, value, options, onPick, blockedBecause = null, busy = false }: SegmentedProps<V>) {
  return (
    <div role="radiogroup" aria-label={label} title={blockedBecause ?? undefined} className="inline-flex overflow-hidden rounded-full border border-field-border max-sm:text-xs">
      {options.map((o) => {
        const chosen = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            disabled={blockedBecause !== null || busy}
            onClick={() => {
              if (!chosen) onPick(o.value);
            }}
            className={`inline-flex min-h-11 items-center px-2.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-60 ${chosen ? 'bg-ink text-surface' : 'bg-surface text-ink hover:bg-canvas'}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
