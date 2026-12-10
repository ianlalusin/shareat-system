import Link from 'next/link';

/** One summary figure: label, peso amount, a muted note, the whole card linking to its report. (Moved out of `app/page.tsx` by T-692 S1 unchanged.) */
export function StatCard({ label, value, note, href, className = '', currency = true }: { label: string; value: string; note: string; href: string; className?: string; currency?: boolean }) {
  return (
    // The caller's borders sit on a wrapper so the Link's own className stays static for the T-262 control sweep.
    <div className={`border-surface-border ${className}`}>
      <Link href={href} className="dash-rise flex h-full min-h-11 min-w-0 flex-col gap-1 px-4 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset hover:bg-canvas">
        <span className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{label}</span>
        <span className="break-words font-display text-2xl font-bold leading-tight tabular-nums">
          {currency && <span className="mr-0.5 text-[0.5em] text-muted">₱</span>}
          {value}
        </span>
        <span className="text-sm text-muted">{note}</span>
      </Link>
    </div>
  );
}
