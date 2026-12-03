/**
 * NeedsSetupBadge - T-672 S3 (moved up from the Packages tab so Refills uses the same one). A warning badge "Needs setup · N" whose hover/focus list names each
 * missing thing with a Fix link. Presentational, no hooks (the list shows by CSS group-hover/focus-within).
 */
import Link from 'next/link';
import { Badge } from './Badge';

export interface SetupLine {
  readonly words: string;
  readonly fixHref: string;
}

const FIX_LINK = 'inline-flex min-h-6 items-center font-semibold underline underline-offset-4';

export function NeedsSetupBadge({ lines }: { lines: readonly SetupLine[] }) {
  return (
    <span className="group relative inline-block">
      <button type="button" className="inline-flex min-h-11 items-center" aria-label={`Needs setup, ${lines.length} to fix. Show the list.`}>
        <Badge tone="warning" label={`Needs setup · ${lines.length}`} />
      </button>
      <span role="tooltip" className="invisible absolute right-0 top-full z-20 w-72 rounded-[12px] border border-surface-border bg-surface p-3 text-left text-xs shadow-lg group-focus-within:visible group-hover:visible">
        <span className="block font-semibold text-ink">{`${lines.length === 1 ? 'This is' : 'These are'} missing:`}</span>
        <ul className="mt-1 list-disc space-y-1 pl-4 text-ink">
          {lines.map((p, i) => (
            <li key={`${i}-${p.words}`}>
              {p.words}{' '}
              <Link href={p.fixHref} className={FIX_LINK}>
                Fix
              </Link>
            </li>
          ))}
        </ul>
      </span>
    </span>
  );
}
