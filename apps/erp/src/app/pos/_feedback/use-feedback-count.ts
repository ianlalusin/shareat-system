'use client';

/**
 * T-731 S3 - the shell-level count of waiting feedback alerts (the Feedback tab's badge). Runs on every tab, but only for a person who holds `manage_diner_feedback`,
 * online, with a store chosen. A failed read keeps the last number; it never raises an error on the till.
 */
import { useEffect, useState } from 'react';
import { feedbackAlertCountAction } from '../feedback/actions';

export const FEEDBACK_COUNT_POLL_MS = 30_000;

export function useFeedbackCount({ enabled, storeId, signalCount = null }: { enabled: boolean; storeId: string | null; signalCount?: number | null }): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled || !storeId || signalCount !== null) return;
    let live = true;
    const poll = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const r = await feedbackAlertCountAction({ storeId });
        if (live && r.ok) setCount(r.count);
      } catch (err) {
        console.error('[feedback count read failed]', err); // keep the last number; the badge must not shout
      }
    };
    void poll();
    const t = setInterval(() => void poll(), FEEDBACK_COUNT_POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [enabled, storeId, signalCount]);
  return signalCount !== null ? signalCount : count;
}
