import { rethrowNextControlFlow } from './next-control-flow';
import { isStaleActionError, STALE_ACTION_SENTENCE } from './stale-action';

/**
 * T-663 R1: the ONE sentence a screen shows when a server action (or an API call) THROWS instead of answering. Before, every such catch said "Check the internet"
 * whatever failed (a crash, an expired page, a deadlock) and staff fixed their Wi-Fi instead of telling a manager. A refusal the action RETURNS (`{ ok: false, error }`)
 * is not handled here: it is shown as it is (R3).
 */
export const OFFLINE_SENTENCE = 'That did not send. Check the internet and try again.';
export const SERVER_FAILED_SENTENCE = 'Something went wrong on our side. Try again; if it keeps happening, tell a manager.';

/** R2: some actions answer with a navigation (a redirect to sign-in). The screen has nothing to show: it is leaving. Use as `if (isNavigating(r)) return;` right after the await. */
export function isNavigating(result: unknown): result is undefined {
  return result === undefined;
}

/** The exact messages browsers give a fetch that never got an answer (Chrome, Firefox, Safari). A code-bug TypeError that merely mentions "fetch" is NOT offline. */
const FETCH_FAILURE_MESSAGES = new Set(['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed']);

/**
 * The sentence for a caught error. First match wins: a Next redirect / not-found is RE-THROWN (never shown, R2); a page from before a deploy; offline (the screen's own `online`,
 * the browser, or a fetch-level failure); anything else is the server's fault. The raw message is never shown (production masks it; in dev it can carry SQL). Logs once.
 */
export function actionFailureSentence(err: unknown, online?: boolean): string {
  rethrowNextControlFlow(err);
  console.error('[action failed]', err);
  if (isStaleActionError(err)) return STALE_ACTION_SENTENCE;
  const offline = online === false || (typeof navigator !== 'undefined' && navigator.onLine === false) || (err instanceof TypeError && FETCH_FAILURE_MESSAGES.has(err.message));
  return offline ? OFFLINE_SENTENCE : SERVER_FAILED_SENTENCE;
}
