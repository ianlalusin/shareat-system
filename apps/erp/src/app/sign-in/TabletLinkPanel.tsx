'use client';

/**
 * T-766 S1 - the "this tablet is not set up" screen's way in by QR: Scan code, then "Waiting for approval" with the 4-digit match code (large), asking the server every 3 seconds.
 *
 * ⛔ The scanned string goes to the server action in the request BODY and is never kept here. The match code is shown on this tablet only (the server hands it to the cookie's own device);
 * the manager types it. Approved -> `/sign-in` (the tablet's cookie is now a paired tablet's). Declined, cancelled, contested or timed out -> the cookie is forgotten by the server and ONE
 * sentence is shown, with Scan code to try again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { CodeScanner } from './CodeScanner';
import { claimTabletLinkAction, pollTabletLinkAction } from './tablet-link-actions';
import { TABLET_LINK_NOT_APPROVED_SENTENCE } from './tablet-copy';

/** How often a waiting tablet asks whether it was approved. */
export const WAITING_POLL_MS = 3000;

export type LinkStart = { readonly kind: 'idle' } | { readonly kind: 'waiting'; readonly matchCode: string } | { readonly kind: 'declined' };

type View =
  | { readonly kind: 'idle'; readonly message: string | null }
  | { readonly kind: 'scanning' }
  | { readonly kind: 'claiming' }
  | { readonly kind: 'waiting'; readonly matchCode: string }
  | { readonly kind: 'approved' };

/** `go` is where an approved tablet goes; a test passes its own so no real navigation happens. */
export function TabletLinkPanel({ start, go = (to) => window.location.assign(to) }: { start: LinkStart; go?: (to: string) => void }) {
  const [view, setView] = useState<View>(
    start.kind === 'waiting' ? { kind: 'waiting', matchCode: start.matchCode } : { kind: 'idle', message: start.kind === 'declined' ? TABLET_LINK_NOT_APPROVED_SENTENCE : null },
  );
  const asking = useRef(false);

  // A page that opens already knowing the request was declined forgets the cookie once (the poll action does it) - no loop, no waiting.
  useEffect(() => {
    if (start.kind === 'declined') void pollTabletLinkAction();
  }, [start.kind]);

  const waiting = view.kind === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (asking.current) return;
      asking.current = true;
      void pollTabletLinkAction()
        .then((r) => {
          if (r.state === 'approved') {
            setView({ kind: 'approved' });
            go('/sign-in');
          } else if (r.state === 'declined') setView({ kind: 'idle', message: TABLET_LINK_NOT_APPROVED_SENTENCE });
        })
        .finally(() => {
          asking.current = false;
        });
    }, WAITING_POLL_MS);
    return () => clearInterval(t);
  }, [waiting, go]);

  const onCode = useCallback(async (scanned: string) => {
    setView({ kind: 'claiming' });
    const r = await claimTabletLinkAction(scanned);
    setView(r.ok ? { kind: 'waiting', matchCode: r.matchCode } : { kind: 'idle', message: r.message });
  }, []);

  if (view.kind === 'scanning') return <CodeScanner onCode={(s) => void onCode(s)} onCancel={() => setView({ kind: 'idle', message: null })} />;

  if (view.kind === 'waiting' || view.kind === 'approved') {
    return (
      <div data-link-waiting className="space-y-2 border border-surface-border p-4 text-center">
        <p className="text-xl font-semibold">{view.kind === 'approved' ? 'Approved' : 'Waiting for approval'}</p>
        {view.kind === 'waiting' ? (
          <>
            <p aria-label={`Your code is ${view.matchCode.split('').join(' ')}`} data-match-code className="text-5xl font-semibold tabular-nums tracking-widest">
              {view.matchCode}
            </p>
            <p className="text-sm text-muted">Tell the manager these 4 digits. They type them to approve this tablet.</p>
          </>
        ) : null}
      </div>
    );
  }

  const busy = view.kind === 'claiming';
  return (
    <div className="space-y-2">
      {view.kind === 'idle' && view.message ? (
        <p role="status" className="text-sm font-semibold text-warning-ink">
          {view.message}
        </p>
      ) : null}
      <Button variant="primary" icon={null} className="w-full justify-center" disabled={busy} onClick={() => setView({ kind: 'scanning' })}>
        Scan code
      </Button>
    </div>
  );
}
