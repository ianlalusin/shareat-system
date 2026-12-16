// @vitest-environment happy-dom
/**
 * T-663 R1/R2: the one sentence for a thrown action error. Each case names the mutant it kills.
 */
import { redirect, notFound } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { actionFailureSentence, isNavigating, OFFLINE_SENTENCE, SERVER_FAILED_SENTENCE } from '../src/lib/action-failure';
import { STALE_ACTION_SENTENCE } from '../src/lib/stale-action';

const thrown = (fn: () => never): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('did not throw');
};

let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('actionFailureSentence', () => {
  it('a thrown non-network error is the server sentence, never the offline one [kills: offline sentence for any throw]', () => {
    expect(actionFailureSentence(new Error('deadlock detected'))).toBe(SERVER_FAILED_SENTENCE);
    expect(actionFailureSentence('boom')).toBe(SERVER_FAILED_SENTENCE);
    expect(SERVER_FAILED_SENTENCE).not.toMatch(/internet/i);
  });

  it('a fetch-level TypeError is the offline sentence', () => {
    expect(actionFailureSentence(new TypeError('Failed to fetch'))).toBe(OFFLINE_SENTENCE);
    expect(actionFailureSentence(new TypeError('NetworkError when attempting to fetch resource.'))).toBe(OFFLINE_SENTENCE);
    expect(actionFailureSentence(new TypeError('Load failed'))).toBe(OFFLINE_SENTENCE);
  });

  it('a TypeError that merely mentions fetch/network/load is NOT offline [kills: loose regex on the message]', () => {
    expect(actionFailureSentence(new TypeError("Cannot read properties of undefined (reading 'fetchedAt')"))).toBe(SERVER_FAILED_SENTENCE);
    expect(actionFailureSentence(new TypeError('networkState is not a function'))).toBe(SERVER_FAILED_SENTENCE);
    expect(actionFailureSentence(new TypeError('Load failed for module x'))).toBe(SERVER_FAILED_SENTENCE);
  });

  it('a TypeError that is a code bug is NOT offline', () => {
    expect(actionFailureSentence(new TypeError("Cannot read properties of undefined (reading 'ok')"))).toBe(SERVER_FAILED_SENTENCE);
  });

  it('the screen\'s own online=false wins over a plain error [kills: helper ignores online === false]', () => {
    expect(actionFailureSentence(new Error('anything'), false)).toBe(OFFLINE_SENTENCE);
    expect(actionFailureSentence(new Error('anything'), true)).toBe(SERVER_FAILED_SENTENCE);
  });

  it('a browser that reports offline is offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(actionFailureSentence(new Error('anything'))).toBe(OFFLINE_SENTENCE);
  });

  it('a page from before a deploy is told to reload, even with online=false [kills: stale gets the generic sentence]', () => {
    const stale = new Error('Failed to find Server Action "abc". This request might be from an older or newer deployment.');
    expect(actionFailureSentence(stale)).toBe(STALE_ACTION_SENTENCE);
    expect(actionFailureSentence(stale, false)).toBe(STALE_ACTION_SENTENCE);
  });

  it('a raw error message is never shown', () => {
    expect(actionFailureSentence(new Error('select * from secret_table failed'))).not.toContain('secret_table');
  });

  it('logs the raw error once', () => {
    const err = new Error('x');
    actionFailureSentence(err);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('[action failed]', err);
  });

  it('a redirect (expired session) is re-thrown, never shown as an error [kills: a redirect is shown as an error]', () => {
    const redirected = thrown(() => redirect('/sign-in'));
    expect(() => actionFailureSentence(redirected)).toThrow(redirected as Error);
    expect(spy).not.toHaveBeenCalled();
  });

  it('notFound is re-thrown too', () => {
    const missing = thrown(() => notFound());
    expect(() => actionFailureSentence(missing)).toThrow(missing as Error);
  });
});

describe('isNavigating', () => {
  it('an undefined result (a navigation under way) is not an error; a real answer is not a navigation [kills: undefined shown as an error]', () => {
    expect(isNavigating(undefined)).toBe(true);
    expect(isNavigating({ ok: true })).toBe(false);
    expect(isNavigating({ ok: false, error: 'No.' })).toBe(false);
    expect(isNavigating(null)).toBe(false);
  });
});
