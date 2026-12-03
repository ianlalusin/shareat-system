'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui';
import { isStaleActionError, STALE_ACTION_SENTENCE } from '@/lib/stale-action';

/**
 * T-217. `retry` (not `reset`) is the recovery callback on Next 16.3+ — confirmed against
 * `node_modules/next/dist/docs/.../error.md`'s own version table before writing this.
 *
 * ⛔ Does not attempt to distinguish an `AuthorizationError` (e.g. `reportScope()` refusing a
 * capability) from any other thrown error. Next replaces a Server Component error's message with a
 * generic one plus a `digest` in production specifically to stop exactly that kind of detail
 * crossing this boundary, so branching on `error.message` or `error instanceof X` here would be
 * unreliable by design, not merely untidy.
 */
export default function ErrorBoundary({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  if (isStaleActionError(error)) {
    return (
      <main className="mx-auto max-w-lg space-y-3 p-10 text-center">
        <h1 className="text-2xl font-semibold">Please reload</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">{STALE_ACTION_SENTENCE}</p>
        <div className="flex justify-center pt-2">
          <Button type="button" variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-lg space-y-3 p-10 text-center">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        The page could not load. This may be a temporary problem, or you may not have access to
        what it was trying to show.
      </p>
      {error.digest && (
        <p className="font-mono text-xs text-neutral-500 dark:text-neutral-400">
          Reference: {error.digest}
        </p>
      )}
      <div className="flex justify-center gap-4 pt-2">
        <Button type="button" variant="primary" onClick={() => retry()}>
          Try again
        </Button>
        <Link
          href="/"
          className="inline-flex min-h-11 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
        >
          Back to the dashboard
        </Link>
      </div>
    </main>
  );
}
