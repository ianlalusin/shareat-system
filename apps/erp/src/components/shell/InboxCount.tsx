'use client';
/**
 * T-665 S0b - the unanswered count beside the sidebar's Inbox link, on every ERP page, refreshed every 30 s (or from the inbox page's own 10 s answer when that is mounted) while the tab is visible. Rendered only where the Inbox link is (the link
 * itself is shown only to a person who may answer for a store), and it says nothing when no conversation waits.
 * shortcut: polling every 10 s on the inbox screens, 30 s here; upgrade to server-sent events or the Firestore mirror only if the request load shows up in the performance feed.
 */
import { useEffect, useState } from 'react';
import { createPulsePoller, fetchPulseShared } from '../../app/inbox/pulse-poller';

export const SIDEBAR_POLL_MS = 30_000;

export function InboxCount() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const poller = createPulsePoller({
      fetchPulse: fetchPulseShared,
      intervalMs: SIDEBAR_POLL_MS,
      isVisible: () => document.visibilityState === 'visible',
      onPulse: (p) => setN(p.unanswered),
    });
    const wake = () => void poller.tick();
    document.addEventListener('visibilitychange', wake);
    poller.start();
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  if (n <= 0) return null;
  return (
    <span className="ml-2 rounded-full bg-brand px-2 text-xs font-medium text-white" aria-label={`${n} waiting for an answer`}>
      {n}
    </span>
  );
}
