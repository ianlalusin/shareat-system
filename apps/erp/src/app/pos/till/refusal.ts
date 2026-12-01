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

/** POS-FIX: what to log for a Till load failure: null for a refusal (the plain sentence is the whole story), else the error's name and code (as pos-api.ts logs). */
export function tillLogFields(err: unknown): { route: string; errorName: string; code: string | undefined } | null {
  if (err instanceof RefusalError) return null;
  return { route: '/pos/till', errorName: err instanceof Error ? err.name : typeof err, code: (err as { code?: string } | null)?.code };
}
