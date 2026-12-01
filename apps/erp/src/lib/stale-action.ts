import { unstable_isUnrecognizedActionError } from 'next/navigation';

/**
 * A page opened before a deploy posts a Server Action id the new build does not know. Next 16 throws `UnrecognizedActionError` on the client for it
 * (server text: "Failed to find Server Action ... might be from an older or newer deployment"). Nothing was saved. The error pages say so instead of "Something went wrong".
 * Matched three ways because a minified or wrapped error may lose its class: Next's own guard, the error name, and the server's message.
 */
export const STALE_ACTION_SENTENCE = 'This page is out of date because the app was updated. Reload to continue.';

export function isStaleActionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  try {
    if (unstable_isUnrecognizedActionError(error)) return true;
  } catch {
    /* server-only build of the helper: fall through to the text checks */
  }
  const e = error as { name?: unknown; message?: unknown };
  return e.name === 'UnrecognizedActionError' || (typeof e.message === 'string' && /Failed to find Server Action|Server action not found/i.test(e.message));
}
