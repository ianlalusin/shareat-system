/**
 * T-761 (C3) - what BOTH Employee ID + PIN doors (the clock and the till) do around the claimed ID's daily key, in one place so they cannot drift:
 *   - `peekIdDay`: is that ID stopped, or inside its short wait, RIGHT NOW (a read; nothing is charged or written);
 *   - `afterWrongPin`: a wrong try was just counted: stop the ID at the ceiling, else start the wait and say how many tries are left (read from the daily key only, so an unknown ID answers like a real one);
 *   - `resetIdOnSuccess`: a correct try resets that ID's own rows at that store, and nothing else.
 * It imports no domain code: the callers turn the answers into their own errors and, at the till, the manager's item is raised by the caller (the domain).
 */
import type { Tx } from '@shareat/db';
import { pinAttemptsRepo, withOrgPrincipal } from '@shareat/db';
import { PIN_DAY_MISS_CEILING, PIN_DAY_STOP_MINUTES, PIN_MISS_WAIT_SECONDS, PIN_MISS_WAIT_SENTENCE, pinDayBucketKey, wrongPinSentence } from '@shareat/core/pin-rules';
import { AuthenticationError } from './errors';

const run = <T>(tx: Tx | null, orgId: string, fn: (t: Tx) => Promise<T>): Promise<T> => (tx ? fn(tx) : withOrgPrincipal(orgId, fn));

/** The short wait is running: a try for this ID inside it is refused unchecked. A throttle (the offline relay defers such an event and retries it), never a wrong PIN. */
export class IdWaitError extends AuthenticationError {
  constructor() {
    super(PIN_MISS_WAIT_SENTENCE, { throttled: true, waitSeconds: PIN_MISS_WAIT_SECONDS });
    this.name = 'IdWaitError';
  }
}

/** A wrong Employee ID + PIN: the door's usual sentence plus the tries left (the number is also a field, for a screen that wants it). */
export const wrongPinError = (base: string, triesLeft: number): AuthenticationError => new AuthenticationError(wrongPinSentence(base, triesLeft), { triesLeft, waitSeconds: PIN_MISS_WAIT_SECONDS });

export async function peekIdDay(tx: Tx | null, orgId: string, storeId: string, number: string): Promise<{ stopped: boolean; waiting: boolean }> {
  const day = await run(tx, orgId, (t) => pinAttemptsRepo.peekThrottle(t, orgId, { store: storeId, staffCode: pinDayBucketKey(number) }, { stopAutoReopenMinutes: PIN_DAY_STOP_MINUTES }));
  return { stopped: day.stopped, waiting: day.paused };
}

export const afterWrongPin = (tx: Tx | null, orgId: string, storeId: string, number: string): Promise<{ stopped: boolean; triesLeft: number }> =>
  run(tx, orgId, (t) => pinAttemptsRepo.recordWrongPinForId(t, orgId, { store: storeId, staffCode: pinDayBucketKey(number) }, { ceiling: PIN_DAY_MISS_CEILING, stopAutoReopenMinutes: PIN_DAY_STOP_MINUTES }));

export const resetIdOnSuccess = (tx: Tx | null, orgId: string, storeId: string, number: string): Promise<void> =>
  run(tx, orgId, (t) => pinAttemptsRepo.resetEmployeeIdCounts(t, orgId, storeId, number, { stopAutoReopenMinutes: PIN_DAY_STOP_MINUTES }));
