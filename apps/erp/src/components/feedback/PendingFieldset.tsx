'use client';
/**
 * PendingFieldset - T-663 R9. Wraps controls so they are all disabled while the enclosing server-action form runs (`useFormStatus`). A disabled `<fieldset>` disables the buttons inside it
 * (they match `:disabled`). Split out so kit components that must stay server-safe (Switch: guard 10 in ui-token-discipline) can still show pending. Outside a server-action form `pending` is false.
 */
import { useFormStatus } from 'react-dom';
import type { ReactNode } from 'react';

export function PendingFieldset({ children }: { readonly children: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <fieldset disabled={pending} className="m-0 inline-flex min-w-0 border-0 p-0">
      {children}
    </fieldset>
  );
}
