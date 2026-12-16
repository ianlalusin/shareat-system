/**
 * Next signals a redirect / notFound / forbidden by THROWING an error whose `digest` starts `NEXT_REDIRECT` or `NEXT_HTTP_ERROR_FALLBACK`. A catch that turns every throw into a
 * sentence would replace a working navigation (an expired session, a successful sign-in) with a false error. Matched on the documented digest prefix, deliberately narrow, rather than
 * `unstable_rethrow` from 'next/navigation': that one works in the browser too, but dozens of screen tests mock 'next/navigation' without it, and the digest is all it checks for these.
 */
export function isNextControlFlow(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { digest } = err as { digest?: unknown };
  return typeof digest === 'string' && /^NEXT_(REDIRECT|HTTP_ERROR_FALLBACK)/.test(digest);
}

/** First line of every catch that would otherwise show or swallow a thrown error: a Next navigation passes straight through. */
export function rethrowNextControlFlow(err: unknown): void {
  if (isNextControlFlow(err)) throw err;
}
