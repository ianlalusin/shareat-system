import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@shareat/core/logger';
import { CONSTRAINT_MESSAGES, actionErrorMessage, errorMessage } from '../src/lib/constraint-messages';
import { isUnfitForAStranger } from '../src/lib/pre-session-message';

afterEach(() => vi.restoreAllMocks());

/** What drizzle-orm >= 0.44 throws: the message is the SQL, the Postgres error is on `cause`. */
const SQL = 'Failed query: insert into "money_accounts" ("name") values ($1)\nparams: Till 1';
function wrapped(pg: Record<string, unknown>, message: string): Error {
  return new Error(SQL, { cause: Object.assign(new Error(message), pg) });
}

describe('errorMessage reads the database error under drizzle\'s DrizzleQueryError wrapper', () => {
  it('a hand-authored RAISE (P0001) keeps its sentence, never the SQL', () => {
    const msg = errorMessage(wrapped({ code: 'P0001' }, 'cannot move stock into a closed period.'));
    expect(msg).toBe('cannot move stock into a closed period.');
    expect(msg).not.toMatch(/Failed query|insert into/);
  });

  it('a mapped constraint violation gets its mapped sentence', () => {
    const [constraint, sentence] = Object.entries(CONSTRAINT_MESSAGES)[0]!;
    const msg = errorMessage(wrapped({ code: '23514', constraint_name: constraint }, `new row violates check constraint "${constraint}"`));
    expect(msg).toBe(sentence);
  });

  it('a SQLSTATE class is said in a sentence (42501), and the SQL never reaches the screen', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const msg = errorMessage(wrapped({ code: '42501' }, 'permission denied for table stores'));
    expect(msg).toBe('You are not allowed to change that here.');
  });

  it('a driver connection error (no SQLSTATE) under the wrapper is still a database fault, not shown as text', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const msg = errorMessage(wrapped({ code: 'ECONNREFUSED' }, 'write ECONNREFUSED 10.0.0.1:5432'));
    expect(msg).not.toMatch(/Failed query|insert into|ECONNREFUSED|10\.0\.0\.1/);
    expect(isUnfitForAStranger(wrapped({ code: 'ECONNREFUSED' }, 'write ECONNREFUSED 10.0.0.1:5432'), 'whatever')).toBe(true);
  });

  it('actionErrorMessage does not call a wrapped database refusal "a bug on our side"', () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(actionErrorMessage(wrapped({ code: '42501' }, 'permission denied'), 'saveThingAction')).toBe('You are not allowed to change that here.');
  });
});
