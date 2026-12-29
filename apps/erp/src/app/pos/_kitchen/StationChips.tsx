'use client';

/**
 * T-529 R1 + kitchen station tabs - the station tabs across the top of the Kitchen screen: All, then each station of the menu,
 * with live active line counts and late counts per station (matching v1's kitchenLocations tabs). Desktop/tablet renders a tab bar;
 * phones render a compact select dropdown. aria-pressed marks the chosen button for keyboard/screen-reader parity.
 */
import type { StationCounts } from './cards';

const CHIP = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border px-5 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const SELECT = 'min-h-12 w-full rounded-xl border border-surface-border bg-surface px-4 text-base font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const ALL_VALUE = '__all__';

export function StationChips({
  chips,
  selected,
  onSelect,
  counts,
}: {
  chips: { id: string | null; label: string }[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  counts?: ReadonlyMap<string | null, StationCounts>;
}) {
  const formatOption = (c: { id: string | null; label: string }) => {
    const stat = counts?.get(c.id);
    if (!stat || stat.count === 0) return c.label;
    return stat.late > 0 ? `${c.label} (${stat.count}) · ${stat.late} late` : `${c.label} (${stat.count})`;
  };

  return (
    <div className="w-full sm:w-auto">
      <div className="sm:hidden">
        <select
          aria-label="Station"
          value={selected ?? ALL_VALUE}
          onChange={(e) => onSelect(e.target.value === ALL_VALUE ? null : e.target.value)}
          className={SELECT}
        >
          {chips.map((c) => (
            <option key={c.id ?? 'all'} value={c.id ?? ALL_VALUE}>
              {formatOption(c)}
            </option>
          ))}
        </select>
      </div>
      <div role="group" aria-label="Station" className="hidden flex-wrap gap-2 sm:flex">
        {chips.map((c) => {
          const on = c.id === selected;
          const stat = counts?.get(c.id);
          return (
            <button
              key={c.id ?? 'all'}
              type="button"
              data-erp-size="free"
              aria-pressed={on}
              aria-label={formatOption(c)}
              className={`${CHIP} ${on ? 'border-transparent bg-ink text-canvas' : 'border-surface-border bg-surface text-ink hover:bg-canvas'}`}
              onClick={() => onSelect(c.id)}
            >
              <span>{c.label}</span>
              {stat && stat.count > 0 ? (
                <span data-station-count className="rounded-full bg-brand px-2 py-0.5 text-xs font-bold tabular-nums text-white">{/* spacing-ok: badge interior */}
                  {stat.count}
                </span>
              ) : null}
              {stat && stat.late > 0 ? (
                <span data-station-late className="rounded-full border border-danger bg-danger-surface px-2 py-0.5 text-xs font-semibold tabular-nums text-danger">{/* spacing-ok: badge interior */}
                  {stat.late} late
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
