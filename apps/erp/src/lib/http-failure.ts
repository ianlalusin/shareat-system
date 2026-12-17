import { SERVER_FAILED_SENTENCE } from './action-failure';

/**
 * C-12 / C-17: the sentence for a POST that got an ANSWER with a bad status and no `{ error }` of its own. Before, a screen folded all of them into one line
 * ("could not reach", "session ended") and staff re-signed-in for a server crash. null = no special sentence: the caller keeps its own fallback.
 */
export const SIGNED_OUT_SENTENCE = 'Your sign-in ended. Sign in again, then try again.';
export const TOO_LARGE_SENTENCE = 'That is too large to send. Use a smaller file or fewer items.';
export const FORBIDDEN_SENTENCE = 'You are not allowed to do that here. Ask a manager.';

export const CONFLICT_SENTENCE = 'This changed on another device. Refresh the page, check it, then try again.';

export function statusSentence(status: number): string | null {
  if (status === 401) return SIGNED_OUT_SENTENCE;
  if (status === 403) return FORBIDDEN_SENTENCE;
  if (status === 409) return CONFLICT_SENTENCE;
  if (status === 413) return TOO_LARGE_SENTENCE;
  if (status >= 500) return SERVER_FAILED_SENTENCE;
  return null;
}
