'use client';

/**
 * T-742 - "Ask manager": the cashier cannot approve a refund / deposit settle herself, so instead of a PIN she asks a manager to approve it in the ERP (from any device). The dialog shows
 * "Waiting for a manager" and polls /api/pos/approval-requests every 5 s while it is open (the poll stops when the dialog closes or the state resets); an approval shows "Complete", which
 * the caller turns into the ORIGINAL refund / close with `remote: true` and the SAME request / event id; a decline shows the manager's reason and the dialog stays editable. The PIN path
 * beside it is untouched. Nothing here decides: the server checks the request against the document, and answers in its own sentences.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { actionFailureSentence } from '@/lib/action-failure';
import { statusSentence } from '@/lib/http-failure';
import { Banner } from '@/components/ui';

export type RemoteKind = 'refund' | 'deposit_refund' | 'deposit_keep';
export type RemoteState = 'idle' | 'asking' | 'waiting' | 'approved' | 'declined';
export const REMOTE_POLL_MS = 5000;

// Plain literals: the touch-target census reads them.
const PRIMARY = 'min-h-16 inline-flex w-full items-center justify-center rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export interface RemoteApprovalControl {
  state: RemoteState;
  declineReason: string | null;
  error: string | null;
  /** Sends the request; the caller names the document's own id (refund requestId / deposit eventId) and the body the document would send. */
  ask: (kind: RemoteKind, requestId: string, input: Record<string, unknown>) => Promise<void>;
  reset: () => void;
}

export function useRemoteApproval(online: boolean): RemoteApprovalControl {
  const [state, setState] = useState<RemoteState>('idle');
  const [declineReason, setDeclineReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<{ kind: RemoteKind; requestId: string } | null>(null);

  const reset = useCallback(() => {
    key.current = null;
    setState('idle');
    setDeclineReason(null);
    setError(null);
  }, []);

  const ask = useCallback(
    async (kind: RemoteKind, requestId: string, input: Record<string, unknown>) => {
      setError(null);
      setDeclineReason(null);
      setState('asking');
      try {
        const res = await fetch('/api/pos/approval-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, input }), cache: 'no-store' });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (json.ok === true) {
          key.current = { kind, requestId };
          setState('waiting');
        } else {
          setError(typeof json.error === 'string' && json.error !== '' ? json.error : (statusSentence(res.status) ?? 'The request could not be sent. Try again.'));
          setState('idle');
        }
      } catch (err) {
        setError(actionFailureSentence(err, online));
        setState('idle');
      }
    },
    [online],
  );

  // Poll while waiting; the cleanup stops it when the dialog closes (reset / unmount) or the answer arrives.
  useEffect(() => {
    if (state !== 'waiting') return;
    const k = key.current;
    if (!k) return;
    let live = true;
    const tick = async () => {
      try {
        const res = await fetch(`/api/pos/approval-requests?kind=${encodeURIComponent(k.kind)}&requestId=${encodeURIComponent(k.requestId)}`, { cache: 'no-store' });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: string; declineReason?: string | null };
        if (!live || json.ok !== true) return;
        if (json.status === 'approved' || json.status === 'declined') {
          if (json.status === 'declined') setDeclineReason(typeof json.declineReason === 'string' ? json.declineReason : '');
          setState(json.status);
        }
      } catch {
        // a missed poll is not an answer: try again in 5 seconds
      }
    };
    void tick();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tick();
    };
    const timer = setInterval(onVisible, REMOTE_POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [state]);

  return { state, declineReason, error, ask, reset };
}

/** The "Ask manager" button, the waiting note, a decline's reason, and the "Complete" button that follows an approval. */
export function RemoteApprovalField({ remote, canAsk, busy, onAsk, onComplete }: { remote: RemoteApprovalControl; canAsk: boolean; busy: boolean; onAsk: () => void; onComplete: () => void }) {
  return (
    <div className="space-y-2" role="group" aria-label="Manager approval from the office">
      {remote.state === 'waiting' ? (
        <p role="status" className="text-base font-semibold text-ink">
          Waiting for a manager
        </p>
      ) : null}
      {remote.state === 'declined' ? <Banner full tone="warning">A manager declined this{remote.declineReason ? `: ${remote.declineReason}` : '.'}</Banner> : null}
      {remote.error ? <Banner full tone="error">{remote.error}</Banner> : null}
      {remote.state === 'approved' ? (
        <>
          <Banner full tone="success">A manager approved this.</Banner>
          <button type="button" data-erp-size="free" className={PRIMARY} disabled={busy} aria-disabled={busy} onClick={onComplete}>
            {busy ? 'Saving…' : 'Complete'}
          </button>
        </>
      ) : remote.state === 'waiting' ? null : (
        <button type="button" data-erp-size="free" className={SECONDARY} disabled={!canAsk || busy || remote.state === 'asking'} aria-disabled={!canAsk || busy || remote.state === 'asking'} onClick={onAsk}>
          {remote.state === 'asking' ? 'Asking…' : 'Ask manager'}
        </button>
      )}
    </div>
  );
}
