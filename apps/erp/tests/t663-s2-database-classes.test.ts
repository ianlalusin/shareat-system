/**
 * T-663 R7 + R4/R5: the database error CLASSES a person can act on, and the one line every Server Action's catch ends in.
 * Each case names the mutant it kills.
 */
import { redirect } from 'next/navigation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@shareat/core/logger';
import { RefusalError } from '@shareat/db';
import { ACTION_BUG_SENTENCE, actionErrorMessage, errorMessage } from '../src/lib/constraint-messages';

afterEach(() => vi.restoreAllMocks());

const FALLBACK = 'The database refused that change for a reason this screen cannot show. The detail is in the server log.';
const dbError = (code: string, raw = 'raw driver text select * from secret') => Object.assign(new Error(raw), { code });

describe('R7: one row per database error class', () => {
  const ROWS: Array<[string, string]> = [
    ['40001', 'Someone else changed this at the same moment. Try again.'],
    ['40P01', 'Someone else changed this at the same moment. Try again.'],
    ['57014', 'That took too long and was stopped. Try again; if it keeps happening, tell a manager.'],
    ['08000', 'The server lost its database connection. Try again in a minute.'],
    ['08006', 'The server lost its database connection. Try again in a minute.'],
    ['57P01', 'The server lost its database connection. Try again in a minute.'],
    ['57P02', 'The server lost its database connection. Try again in a minute.'],
    ['57P03', 'The server lost its database connection. Try again in a minute.'],
    ['42501', 'You are not allowed to change that here.'],
    ['55P03', 'Someone else is changing this right now. Try again in a moment.'],
    ['53000', 'The server is busy. Try again in a moment.'],
    ['53200', 'The server is busy. Try again in a moment.'],
    ['53300', 'The server is busy. Try again in a moment.'],
  ];
  for (const [code, sentence] of ROWS) {
    it(`${code} is its own sentence, and the raw text is still logged [kills: ${code} falls through to the generic fallback]`, () => {
      const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      expect(errorMessage(dbError(code))).toBe(sentence);
      expect(spy).toHaveBeenCalledTimes(1);
    });
  }

  it('any other database code keeps the generic fallback', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    for (const code of ['22P02', '42P01', '23502', '57000', '09000']) expect(errorMessage(dbError(code))).toBe(FALLBACK);
  });

  it('a mapped refusal and a P0001 sentence still win over the classes (steps 1-3 unchanged)', () => {
    expect(errorMessage(Object.assign(new Error('cash request x is not approved'), { code: 'P0001' }))).toBe('cash request x is not approved');
  });
});

describe('actionErrorMessage: the line every action catch ends in', () => {
  it('a redirect (an expired session) passes straight through, never becomes a sentence [kills: a redirect shown as an error]', () => {
    let redirected: unknown;
    try {
      redirect('/sign-in');
    } catch (e) {
      redirected = e;
    }
    expect(() => actionErrorMessage(redirected, 'someAction')).toThrow(redirected as Error);
  });

  it('a crash that is neither a refusal nor a database error is logged with the action name first', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const err = new TypeError("Cannot read properties of undefined (reading 'x')");
    actionErrorMessage(err, 'serveLineAction');
    expect(spy).toHaveBeenCalledWith({ err }, 'serveLineAction failed');
  });

  it('a codeless bug shows the fixed sentence, never its own text, and is still logged [kills: raw TypeError/ReferenceError/plain Error text on screen]', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(ACTION_BUG_SENTENCE).toBe('Something went wrong on our side. Tell your manager.');
    for (const err of [new TypeError("Cannot read properties of undefined (reading 'x')"), new ReferenceError('foo is not defined'), new Error('select * from secret_table')]) {
      expect(actionErrorMessage(err, 'serveLineAction')).toBe(ACTION_BUG_SENTENCE);
      expect(spy).toHaveBeenLastCalledWith({ err }, 'serveLineAction failed');
    }
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('a permission refusal keeps its own text, not the bug sentence [kills: Authorization/Authentication masked]', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const denied = Object.assign(new Error('You may not do that.'), { name: 'AuthorizationError' });
    expect(actionErrorMessage(denied, 'serveLineAction')).toBe('You may not do that.');
  });

  it('a refusal is the domain\'s own sentence and is NOT logged as an error', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(actionErrorMessage(new RefusalError('x', 'That line was cancelled.'), 'serveLineAction')).toBe('That line was cancelled.');
    expect(spy).not.toHaveBeenCalled();
  });

  it('a database error is logged once (by errorMessage), not twice', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(actionErrorMessage(dbError('40001'), 'serveLineAction')).toBe('Someone else changed this at the same moment. Try again.');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('actionErrorMessage: an ordinary permission refusal is not a fault', () => {
  it('an AuthorizationError with no sentence of its own is not logged as an error [kills: every refusal floods the error log]', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const denied = Object.assign(new Error("authorize: role 'staff' may not 'serve_pos_ticket'"), { name: 'AuthorizationError' });
    actionErrorMessage(denied, 'serveLineAction');
    expect(spy).not.toHaveBeenCalled();
  });
});
