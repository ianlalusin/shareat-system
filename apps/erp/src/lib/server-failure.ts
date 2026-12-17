import { rethrowNextControlFlow } from './next-control-flow';

/**
 * T-663: the server-safe half of `action-failure.ts`. A SERVER component cannot import that file (it pulls `next/navigation`'s client-only stale-action guard). A page that
 * catches a failed read has no browser to be offline and no old page to be stale, so its sentence is the server one.
 */
export const SERVER_FAILED_SENTENCE = 'Something went wrong on our side. Try again; if it keeps happening, tell a manager.';

/** The sentence for an error a server page caught. A Next redirect / not-found is re-thrown; the raw message is never shown; logs once. */
export function serverFailureSentence(err: unknown): string {
  rethrowNextControlFlow(err);
  console.error('[action failed]', err);
  return SERVER_FAILED_SENTENCE;
}
