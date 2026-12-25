'use client';
/** T-779 / WO-16 - run one checklist action: the server's own words on a refusal; the offline sentence only when the device is offline. */
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';

export type ActionResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export function useSend() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<ActionResult>, done: () => void) => {
    setError(null);
    start(async () => {
      try {
        const result = await action();
        if (isNavigating(result)) return;
        if (result.ok) {
          done();
          router.refresh();
        } else setError(result.error);
      } catch (err) {
        setError(actionFailureSentence(err));
      }
    });
  };

  return { run, pending, error };
}
