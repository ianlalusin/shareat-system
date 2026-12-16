'use client';
/**
 * Pending controls - T-663 leftovers. Two small pieces for the places `SubmitButton` cannot reach, all reading the enclosing server-action form's status
 * (`useFormStatus`) so a second press is refused while the action runs.
 *
 *  - `PendingFormMirror` sits INSIDE a form and disables the button that points at the form by id (`<button form="id">` outside it), which `useFormStatus` cannot see.
 *  - `PendingReport`    sits inside a form with no button (the drag-reorder form) and tells its owner when the form is running.
 */
import { useEffect, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';

/** Disables `button[form="<forId>"]` (outside the form) while the form's action runs. */
export function PendingFormMirror({ forId, pendingLabel = 'Receiving…' }: { readonly forId: string; readonly pendingLabel?: string }) {
  const { pending } = useFormStatus();
  useEffect(() => {
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(`button[form="${forId}"]`));
    const resting = buttons.map((b) => b.textContent);
    if (pending) {
      for (const b of buttons) {
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        b.textContent = pendingLabel;
      }
    }
    return () => {
      if (!pending) return;
      buttons.forEach((b, i) => {
        b.disabled = false;
        b.removeAttribute('aria-busy');
        b.textContent = resting[i] ?? b.textContent;
      });
    };
  }, [pending, forId, pendingLabel]);
  return null;
}

export function PendingReport({ onPending }: { readonly onPending: (pending: boolean) => void }) {
  const { pending } = useFormStatus();
  useEffect(() => {
    onPending(pending);
  }, [pending, onPending]);
  return null;
}
