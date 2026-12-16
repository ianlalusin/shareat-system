'use client';

/**
 * T-563 R5 (audit P-004) - the friendly guard: while THIS browser's device outbox still holds unsent till actions, the Pair and Un-pair controls inside
 * the fence are disabled and one sentence says why. The outbox is IndexedDB, which the server cannot see, so the server's own rule (a batch is taken
 * only under a pairing of the same store, T-563 R3) is the backstop; this only stops a manager making the mistake by accident.
 * Any pending row counts: order and stand actions change tables that a sale closes, so all ten kinds are money events.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { countPending } from '@/lib/pos-device';
import { PENDING_UNREADABLE_SENTENCE, pendingSalesSentence } from './pending-sales';

/** The fence as drawn for a count: `null` = not read yet (or unreadable), which leaves the controls usable. */
export function FenceView({ count, unreadable = false, children }: { count: number | null; unreadable?: boolean; children: ReactNode }) {
  const blocked = count !== null && count > 0;
  return (
    <fieldset disabled={blocked} className="m-0 min-w-0 space-y-4 border-0 p-0">
      {blocked ? (
        <p role="alert" className="text-sm text-warning-ink">
          {pendingSalesSentence(count)}
        </p>
      ) : unreadable ? (
        <p role="alert" className="text-sm text-warning-ink">
          {PENDING_UNREADABLE_SENTENCE}
        </p>
      ) : null}
      {children}
    </fieldset>
  );
}

export function PendingSalesFence({ children }: { children: ReactNode }) {
  const [count, setCount] = useState<number | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  useEffect(() => {
    let alive = true;
    countPending()
      .then((n) => alive && setCount(n))
      .catch((err: unknown) => {
        // T-663 S-17: unreadable is not "nothing waiting": the screen says it could not read, and it is logged.
        console.warn('pos tablet: could not read the waiting sales', err instanceof Error ? err.name : typeof err);
        if (alive) setUnreadable(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  return <FenceView count={count} unreadable={unreadable}>{children}</FenceView>;
}
