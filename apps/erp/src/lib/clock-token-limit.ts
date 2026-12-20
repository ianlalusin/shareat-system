import { createRateLimiter, type RateLimiter } from '@shareat/domain';

/**
 * T-766 S2 - the limit on a tablet's clock-token exchange: at most 10 an hour PER PAIRING (the tablet the cookie names). A tablet needs the exchange once, when its device user is signed out; ten an hour
 * is generous for a person reloading the page and nothing for a stolen cookie to hammer. In memory, per process, on `globalThis` (Next compiles route handlers into separate module graphs).
 * Every call from a known tablet counts, whatever the answer.
 */
export const CLOCK_TOKENS_PER_HOUR = 10;
/** The process-wide table's key on `globalThis` (a test deletes it to start from nothing). */
export const CLOCK_TOKEN_LIMITER_KEY = '__shareat_clock_token_limiter__';

function limiter(): RateLimiter {
  const g = globalThis as unknown as Record<string, RateLimiter | undefined>;
  return (g[CLOCK_TOKEN_LIMITER_KEY] ??= createRateLimiter({ max: CLOCK_TOKENS_PER_HOUR, windowMs: 3_600_000 }));
}

/** True when this exchange may go on. Counts one hit for the pairing. */
export function clockTokenAllowed(pairingId: string): boolean {
  return limiter().allow(pairingId);
}
