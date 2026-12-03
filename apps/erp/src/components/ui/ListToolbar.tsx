/**
 * ListToolbar - T-672 S3. The search + filter row above a list tab. On a laptop: a search box, the filter chips and an "add" link. On a phone it is ONE row:
 * the search box, a small filter select and the add link as an icon button (chips would not fit). A plain GET form, so it works without scripts: the select
 * submits with Search. Presentational, no hooks.
 */
import Link from 'next/link';
import { ActionIcon } from './action-icons';
import { Input } from './Input';
import { Select } from './Select';

export interface ListToolbarProps {
  readonly hidden: Record<string, string>;
  readonly q: string;
  readonly noun: string;
  readonly show: string;
  readonly chips: readonly { key: string; label: string; href: string }[];
  readonly addHref?: string;
  readonly addLabel?: string;
}

export function ListToolbar({ hidden, q, noun, show, chips, addHref, addLabel }: ListToolbarProps) {
  return (
    <div className="flex items-center gap-2">
      <form method="get" className="flex min-w-0 flex-1 items-center gap-2 md:max-w-md">
        {Object.entries(hidden).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <Input type="search" name="q" defaultValue={q} placeholder={`Search ${noun}`} aria-label={`Search ${noun}`} className="min-w-0 flex-1 max-sm:!w-auto md:min-w-48 md:flex-1" />
        <Select name="show" defaultValue={show} aria-label="Show" className="shrink-0 max-sm:!w-24 md:hidden">
          {chips.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </Select>
        <button type="submit" aria-label="Search" className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-surface-border text-sm font-semibold hover:bg-canvas">
          <ActionIcon name="search" size={18} />
        </button>
      </form>
      <nav aria-label="Show" className="hidden flex-wrap gap-1 text-sm md:flex">
        {chips.map((c) => (
          <Link key={c.key} href={c.href} aria-current={c.key === show ? 'true' : undefined} className={`inline-flex min-h-11 items-center rounded-full border px-3 font-semibold ${c.key === show ? 'border-ink bg-ink text-surface' : 'border-surface-border hover:bg-canvas'}`}>
            {c.label}
          </Link>
        ))}
      </nav>
      {addHref && addLabel && (
        <Link href={addHref} aria-label={addLabel} title={addLabel} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-ink text-lg font-semibold text-surface md:ml-auto md:px-4">
          <ActionIcon name="plus" size={18} />
          <span className="sr-only md:not-sr-only md:ml-2 md:text-sm">{addLabel}</span>
        </Link>
      )}
    </div>
  );
}
