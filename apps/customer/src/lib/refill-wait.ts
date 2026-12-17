/**
 * T-738 rule 6 - the live refill countdown. The wait itself is the STORE's rule (ERP refill timings, enforced by the server in packages/domain/src/diner/orders.ts): it is never
 * written down here. What the phone has is the server's `retryAfterMs` on a too-soon refill refusal (T-738 S4), so the countdown starts from
 * THAT answer and runs on the button until it reaches zero. No answer yet means no countdown (the server stays the judge). Pure; no clock inside, so it is easy to test.
 */

/** "0:42", "2:00". Rounds up so the clock never shows 0:00 while a second is still left. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Milliseconds left until `until` (a clock time), never negative; 0 when there is no wait. */
export function remainingMs(until: number | null, nowMs: number): number {
  return until === null ? 0 : Math.max(0, until - nowMs);
}
