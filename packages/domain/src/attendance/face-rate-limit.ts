/**
 * A per-terminal request limit for the face clock's two online calls (T-659 S4, BOSS ruling H1: "per-terminal-token request limit on /api/clock/face/begin").
 * The PIN throttle already bounds how many WRONG passcodes count; this bounds how many requests a single tablet token may make at all, so a stolen token cannot hammer the
 * scrypt check as fast as the network allows. In-memory, per server process: the production host is a single process (CLAUDE.md), and a second process would only
 * double the bound. Held on `globalThis` because Next compiles route handlers into separate module graphs (the storage-driver lesson in `files/driver.ts`).
 */
export interface RateLimiter {
  /** Records one request for `key` and returns false when it is over the limit (the request must be refused, and is not counted twice). */
  allow(key: string, nowMs?: number): boolean;
  reset(): void;
}

export function createRateLimiter(opts: { max: number; windowMs: number }): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    allow(key, nowMs = Date.now()) {
      const recent = (hits.get(key) ?? []).filter((t) => nowMs - t < opts.windowMs);
      if (recent.length >= opts.max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(nowMs);
      hits.set(key, recent);
      // Bounded memory: forget keys that went quiet.
      if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => nowMs - t >= opts.windowMs)) hits.delete(k);
      return true;
    },
    reset() {
      hits.clear();
    },
  };
}

/** How many calls of each kind one tablet token may make per minute. A busy shift change is a handful a minute; this is generous for people and fatal for a script. */
export const FACE_REQUESTS_PER_MINUTE = 30;

const GLOBAL_KEY = '__shareat_face_rate_limiters__';
type Registry = Record<'begin' | 'punch' | 'enrol', RateLimiter>;
export function faceRateLimiters(): Registry {
  const g = globalThis as unknown as Record<string, Registry | undefined>;
  return (g[GLOBAL_KEY] ??= {
    begin: createRateLimiter({ max: FACE_REQUESTS_PER_MINUTE, windowMs: 60_000 }),
    punch: createRateLimiter({ max: FACE_REQUESTS_PER_MINUTE, windowMs: 60_000 }),
    enrol: createRateLimiter({ max: FACE_REQUESTS_PER_MINUTE, windowMs: 60_000 }),
  });
}

/**
 * T-760 (S-20, S-22): two more in-memory limits built from the same limiter. The Meta webhook allows one address 120 requests a minute (Meta's real deliveries come from a few addresses and
 * are far fewer; this only has to stop a flood reaching the database), and a cashier gets 30 member look-ups a minute, keyed by the signed-in person.
 */
export const WEBHOOK_REQUESTS_PER_MINUTE = 120;
export const MEMBER_LOOKUPS_PER_MINUTE = 30;

const EXTRA_KEY = '__shareat_t760_rate_limiters__';
type Extra = Record<'metaWebhook' | 'memberLookup', RateLimiter>;
export function t760RateLimiters(): Extra {
  const g = globalThis as unknown as Record<string, Extra | undefined>;
  return (g[EXTRA_KEY] ??= {
    metaWebhook: createRateLimiter({ max: WEBHOOK_REQUESTS_PER_MINUTE, windowMs: 60_000 }),
    memberLookup: createRateLimiter({ max: MEMBER_LOOKUPS_PER_MINUTE, windowMs: 60_000 }),
  });
}
