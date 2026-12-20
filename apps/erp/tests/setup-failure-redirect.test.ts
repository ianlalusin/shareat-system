import { describe, expect, it } from 'vitest';
import { setupFailure } from '../src/app/setup/lib';

/**
 * T-232 slice 2 — **where a failed first run sends you, and why the answer changes halfway.**
 *
 * ⛔ **The bug this exists to prevent, found by lane C's review.** `/setup`'s action clears the
 * setup cookie the moment `bootstrapOrganization` commits. If the step AFTER that — signing the
 * new owner in — then failed, the action redirected to `/setup?error=<the real reason>`, and
 * `/setup` immediately re-redirected to `/sign-in?error="Your setup window has closed…"`, because
 * its own `readSetupIdentity` found the cookie gone. **The real error was swallowed and replaced
 * by a sentence that is false**: the window had not closed, the organisation had been created.
 *
 * ⭐ The decision is extracted here, as a pure function, precisely so it can be executed. The
 * action itself needs a Next runtime and a live Postgres to run at all; this rule needs neither,
 * and a rule that can only be verified by reading is the one that regresses.
 */
describe('setupFailure — the answer changes once the organisation exists', () => {
  // T-760 S-16: the answer is now {path, error}; the action hands it to the signed flash cookie, so nothing here is a URL and nothing needs encoding.
  describe('BEFORE the transaction commits — nothing was written, so retry the form', () => {
    it('goes back to /setup carrying the real reason', () => {
      expect(setupFailure(false, 'the PIN must be exactly 6 digits.')).toEqual({ path: '/setup', error: 'the PIN must be exactly 6 digits.' });
    });

    it('keeps the form usable — the setup cookie is untouched on this path, so it is a re-submit', () => {
      // ⚠️ This asserts the ROUTE, which is what makes the re-submit possible. We do not send him through sign-in for a typo.
      expect(setupFailure(false, 'anything at all').path).toBe('/setup');
    });
  });

  describe('AFTER the transaction commits — the organisation exists, so sign in normally', () => {
    it('goes to /sign-in, says the organisation WAS created, and keeps the real reason', () => {
      const to = setupFailure(true, 'the session store is unreachable.');
      expect(to.path).toBe('/sign-in');
      // ⛔ All three, because dropping any one of them is a different bug: without the first he thinks nothing happened and retries; without the second we have hidden the cause;
      // without the third he does not know what to do next.
      expect(to.error).toContain('Your organisation was created');
      expect(to.error).toContain('the session store is unreachable.');
      expect(to.error).toContain('Sign in with your email to continue.');
    });

    it('⛔ never says the setup window closed — the false sentence this test exists to prevent', () => {
      expect(setupFailure(true, 'boom').error).not.toMatch(/window has closed/i);
    });
  });

  it('punctuates a reason that has none, so two sentences do not run together', () => {
    expect(setupFailure(true, 'connection reset').error).toContain('connection reset. Sign in');
  });

  it('T-760: the reason is carried as text in the result, never in a query string [kills: a reason put back into the address]', () => {
    const to = setupFailure(false, 'bad value: a & b #1');
    expect(to.path).not.toContain('?');
    expect(to.error).toBe('bad value: a & b #1');
    expect(setupFailure(true, 'x').path).not.toContain('?');
  });
});
