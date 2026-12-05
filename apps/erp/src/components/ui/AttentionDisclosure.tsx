import type { ReactNode } from 'react';

/**
 * AttentionDisclosure - the T-675 kit's way to keep a blocking yellow card out of the way (Ian, 4 Dec 2026): a compact warning button "! 1 unresolved remittance
 * variance" that opens the full card in place. Native <details>, so the form inside stays mounted and opening works without JavaScript.
 * Start it open (`open`) only when the page came back with a flash for a form inside it that carries typed values: the person is still typing there.
 */
export function AttentionDisclosure({ id, count, what, open, children }: {
  readonly id: string;
  readonly count: number;
  /** What the count counts, e.g. "unresolved remittance variance" - the button reads "! 1 unresolved remittance variance". */
  readonly what: string;
  readonly open?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <details id={id} open={open} data-attention-disclosure className="group">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg border border-warning bg-warning-soft px-4 text-sm font-semibold text-warning-ink [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-warning text-xs font-bold">!</span>
        <span>{`${count} ${what}`}</span>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90"><path d="M7 5l5 5-5 5" /></svg>
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
