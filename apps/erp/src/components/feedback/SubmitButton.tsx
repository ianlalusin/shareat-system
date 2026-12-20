'use client';

/**
 * SubmitButton — T-387 S2. The kit `Button` (primary, type=submit) that disables itself and shows a
 * spinner and a pending label while its form's server action runs.
 *
 * ⭐ `useFormStatus` from `react-dom`. ⚠️ The workspace's `react-dom` package is 18.3.1, where the hook
 * does not exist, and that is what Vitest (node) loads. **The App Router does not use it:** Next
 * 16.3.2 runs its own bundled React (`next/dist/compiled/react-dom`, 19.3.0-canary), where the hook
 * exists. Verified 2026-10-10 by reading the bundled version. `app/setup/SubmitButton.tsx`'s claim
 * that the hook is unavailable "here" was measured in node, not in the app.
 *
 * Why the hook and not a `submit` listener (the first S2 build): React owns the action's lifecycle,
 * so `pending` ends when the action settles: a redirect back to the same page with an error flash,
 * a thrown error, or a client `onSubmit` that calls `preventDefault()`. A listener cannot see any of
 * those, and the button stays stuck on "Saving…" (S2 audit findings 1 and 3). It needs a server-action
 * form (`<form action={fn}>`), which is 91 of the app's 95 forms. Outside one, `pending` is always
 * false and this is a plain submit button.
 */
import { useFormStatus } from 'react-dom';
import { useContext, useEffect, type ReactNode } from 'react';
import { CheckContext } from '@/components/forms/context';
import { Button } from '@/components/ui/Button';
import type { ButtonVariant } from '@/components/ui/Button';
import { actionIconFor } from '@/components/ui/action-icons';
import { submitButtonState } from './submit-button-state';
import { submitWordOf } from '@/components/forms/check-state';

export interface SubmitButtonProps {
  /** Words: a string, or strings and values side by side (`Pay {name}`). The pending label replaces them while the action runs. */
  readonly children: ReactNode;
  readonly pendingLabel?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  /** `primary` by default. A Save repeated on one view (one per row or per category) is `secondary`:
   *  ADR-013 allows one brand-red primary per view. */
  readonly variant?: ButtonVariant;
  /** Passed to the button as-is: a form with two submit buttons tells them apart by `name`/`value`; an icon-only one needs its `aria-label`. */
  readonly name?: string | undefined;
  readonly value?: string | undefined;
  readonly 'aria-label'?: string | undefined;
  /** Hover text: the full name when the visible words are one or two (Ian 16 Dec). */
  readonly title?: string | undefined;
  /** A second action on the same form (`formAction`): this button posts there instead. Pending reads the same form status. */
  readonly formAction?: (formData: FormData) => void | Promise<void>;
  /** `null` keeps the words instead of the round icon the words would pick (T-511 S6d: "Post settlement" stays text). */
  readonly icon?: null;
}

function Spinner(): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      className="h-4 w-4 animate-spin"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}

export function SubmitButton({ children, pendingLabel, className, disabled, variant = 'primary', icon, name, value, formAction, 'aria-label': ariaLabel, title }: SubmitButtonProps) {
  const { pending } = useFormStatus();
  // T-440: inside a checked form, a failing rule makes Save truly `disabled`. It must be read here, not set imperatively:
  // this button re-renders when `pending` ends and would otherwise undo an imperative change. No provider = unchanged.
  const check = useContext(CheckContext);
  const blocked = check?.blocked === true;
  const words = Array.isArray(children) ? children.filter((c) => typeof c === 'string' || typeof c === 'number').join('') : typeof children === 'string' ? children : '';
  const setWord = check?.setSubmitWord;
  useEffect(() => {
    if (words) setWord?.(submitWordOf(words));
  }, [setWord, words]);
  const state = submitButtonState({ pending, label: words, pendingLabel });
  const shown = pending ? state.label : children;
  const resolvedIcon = icon === null ? null : actionIconFor(words);

  return (
    <Button
      type="submit"
      variant={variant}
      className={className}
      name={name}
      value={value}
      formAction={formAction}
      aria-label={ariaLabel}
      // A blocked checked form says why on the button's own tip (an icon-only Save stays focusable, see Button).
      title={title ?? (blocked ? (check?.summary ?? undefined) : undefined)}
      disabled={state.disabled || disabled || blocked}
      data-check-aware="true"
      aria-busy={state.ariaBusy ? 'true' : undefined}
      // T-448: the icon comes from the resting words ("Save"), so "Saving…" keeps the same round button, spinning.
      icon={resolvedIcon}
      busyIcon={pending ? <Spinner /> : undefined}
    >
      {resolvedIcon ? shown : (
        <>
          {pending ? <Spinner /> : null}
          {shown}
        </>
      )}
    </Button>
  );
}
