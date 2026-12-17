import { describe, expect, it } from 'vitest';
import { clock, refillWaitMs, remainingMs } from '../refill-wait';

/** T-738 rule 6: the refill countdown starts from the server's own sentence and is never a number written in the app. */
describe('refill wait', () => {
  it('reads the wait out of the server sentence [kills: a hard-coded cooldown]', () => {
    expect(refillWaitMs('Your next refill can be asked in 3 min.')).toBe(180_000);
    expect(refillWaitMs('Your next refill can be asked in 1 min.')).toBe(60_000);
  });
  it('gives null when the sentence names no wait [kills: a countdown from nothing]', () => {
    expect(refillWaitMs('Something went wrong.')).toBeNull();
    expect(refillWaitMs('Try again in 0 min.')).toBeNull();
  });
  it('formats m:ss and rounds up so it never shows 0:00 with time left', () => {
    expect(clock(42_000)).toBe('0:42');
    expect(clock(120_000)).toBe('2:00');
    expect(clock(41_001)).toBe('0:42');
    expect(clock(-5)).toBe('0:00');
  });
  it('counts down from a clock time and stops at zero', () => {
    expect(remainingMs(10_000, 4_000)).toBe(6_000);
    expect(remainingMs(10_000, 12_000)).toBe(0);
    expect(remainingMs(null, 12_000)).toBe(0);
  });
});
