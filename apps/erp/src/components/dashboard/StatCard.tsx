import Link from 'next/link';
import { TONE_CLASS, TONE_WORD, type SummaryTone } from './dash-look';

/**
 * One summary figure: label, peso amount, a muted note, the whole card linking to its report. (Moved out of `app/page.tsx` by T-692 S1 unchanged.)
 * UIUX S3 (Board look): `href` may be null (a plain box, no link) and `tone` prints its WORD under the note, so colour is never the only signal.
 */
export function StatCard({ label, value, note, href, className = '', currency = true, tone }: { label: string; value: string; note?: string; href: string | null; className?: string; currency?: boolean; tone?: SummaryTone }) {
  const body = (
    <>
      <span className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{label}</span>
      <span className="break-words font-display text-2xl font-bold leading-tight tabular-nums">
        {currency && <span className="erp-peso">₱</span>}
        {value}
      </span>
      {note ? <span className="text-sm text-muted">{note}</span> : null}
      {tone ? <span className={`text-sm font-bold ${TONE_CLASS[tone]}`}>{TONE_WORD[tone]}</span> : null}
    </>
  );
  return (
    // The caller's borders sit on a wrapper so the Link's own className stays static for the T-262 control sweep.
    <div className={`border-surface-border ${className}`}>
      {href ? (
        <Link href={href} className="dash-rise flex h-full min-h-11 min-w-0 flex-col gap-1 px-4 py-2 motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset hover:bg-canvas">
          {body}
        </Link>
      ) : (
        <div className="dash-rise flex h-full min-h-11 min-w-0 flex-col gap-1 px-4 py-2">{body}</div>
      )}
    </div>
  );
}
