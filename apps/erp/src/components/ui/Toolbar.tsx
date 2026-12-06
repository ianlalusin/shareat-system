/**
 * Toolbar - T-672 S3. The search + filter row above a list tab. On a laptop: a search box, the filter chips and an "add" link. On a phone it is ONE row:
 * the search box, a small filter select and the add link as an icon button (chips would not fit). A plain GET form, so it works without scripts: the select
 * submits with Search. Presentational, no hooks.
 */
import Link from 'next/link';
import { ActionIcon } from './action-icons';
import { Input } from './Input';
import { Select } from './Select';

export interface ToolbarProps {
  readonly hidden: Record<string, string>;
  readonly q: string;
  readonly noun: string;
  readonly show: string;
  readonly chips: readonly { key: string; label: string; href: string }[];
  readonly addHref?: string;
  readonly addLabel?: string;
  /** Query parameter the phone filter select posts (default "show"); a page whose own filter is `?status=` passes "status". */
  readonly param?: string;
}

export function Toolbar({ hidden, q, noun, show, chips, addHref, addLabel, param = 'show' }: ToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 md:flex-nowrap">
      <form method="get" data-toolbar-form className="contents md:flex md:min-w-0 md:max-w-md md:flex-1 md:items-center md:gap-2">
        {Object.entries(hidden).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <Input type="search" name="q" defaultValue={q} placeholder={`Search ${noun}`} aria-label={`Search ${noun}`} className="min-w-0 max-md:order-1 max-md:!w-full max-md:basis-full md:min-w-48 md:flex-1" />
        {chips.length > 0 && (
          <Select name={param} defaultValue={show} aria-label="Show" className="shrink-0 max-md:order-2 max-md:!w-auto max-md:flex-1 md:hidden">
            {chips.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </Select>
        )}
        <button type="submit" aria-label="Search" className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-surface-border max-md:order-3 text-sm font-semibold hover:bg-canvas">
          <ActionIcon name="search" size={18} />
        </button>
      </form>
      {chips.length > 0 && (
        <nav aria-label="Show" className="hidden flex-wrap gap-1 text-sm md:flex">
          {chips.map((c) => (
            <Link key={c.key} href={c.href} aria-current={c.key === show ? 'true' : undefined} className={`inline-flex min-h-11 items-center rounded-full border px-4 font-semibold ${c.key === show ? 'border-ink bg-ink text-surface' : 'border-surface-border hover:bg-canvas'}`}>
              {c.label}
            </Link>
          ))}
        </nav>
      )}
      {addHref && addLabel && (
        <Link href={addHref} aria-label={addLabel} title={addLabel} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-ink text-lg font-semibold text-surface max-md:order-4 md:ml-auto md:px-4">
          <ActionIcon name="plus" size={18} />
          <span className="sr-only md:not-sr-only md:ml-2 md:text-sm">{addLabel}</span>
        </Link>
      )}
    </div>
  );
}
