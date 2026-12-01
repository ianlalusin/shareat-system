import { RefusalError } from '@shareat/db';

export const TILL_NO_REGISTER = 'This tablet has no cash register yet. Ask a manager to open Settings ▸ POS tablets.';
export const TILL_COULD_NOT_LOAD = 'The Till could not load. Wait a moment and open it again; if it keeps happening, ask a manager.';

/**
 * POS-FIX: the Till tab must never crash the page. A refusal from the domain becomes ONE plain sentence with what to do; anything else
 * becomes a generic sentence (the caller logs the error). The "not set up as a till" refusal is the one a freshly set-up tablet can hit.
 */
export function tillSentenceFor(err: unknown): string {
  if (err instanceof RefusalError) {
    return /not set up as a till|no till number/i.test(err.userMessage) ? TILL_NO_REGISTER : err.userMessage;
  }
  return TILL_COULD_NOT_LOAD;
}
