import { describe, expect, it } from 'vitest';
import { isUniqueViolation, pgErrorOf, pgMessageOf, uniqueConstraintOf } from '../src/pg-error';

/** What drizzle-orm >= 0.44 throws: the message is the SQL, the Postgres error is on `cause`. */
function wrapped(pg: Record<string, unknown>, message = 'boom'): Error {
  const cause = Object.assign(new Error(message), pg);
  return new Error('Failed query: insert into "t" ("a") values ($1)\nparams: secret', { cause });
}

describe('pgErrorOf', () => {
  it('finds the SQLSTATE error under a wrapper (the mutant that does not walk `cause` fails here)', () => {
    const err = wrapped({ code: '23505', constraint_name: 'x_key' }, 'duplicate key value violates unique constraint "x_key"');
    expect(pgErrorOf(err)?.code).toBe('23505');
    expect(pgErrorOf(err)?.constraint_name).toBe('x_key');
  });

  it('finds it on the error itself, and through two wrappers', () => {
    expect(pgErrorOf(Object.assign(new Error('x'), { code: '42501' }))?.code).toBe('42501');
    expect(pgErrorOf(new Error('outer', { cause: wrapped({ code: '23514' }) }))?.code).toBe('23514');
  });

  it('ignores a code that is not a SQLSTATE (a domain error code, a driver name) and non-errors', () => {
    expect(pgErrorOf(Object.assign(new Error('x'), { code: 'DINER_NO_MATCH' }))).toBeUndefined();
    expect(pgErrorOf(Object.assign(new Error('x'), { code: 'CONNECTION_CLOSED' }))).toBeUndefined();
    expect(pgErrorOf(null)).toBeUndefined();
    expect(pgErrorOf('23505')).toBeUndefined();
  });

  it('stops on a cycle', () => {
    const a: { cause?: unknown } = {};
    a.cause = a;
    expect(pgErrorOf(a)).toBeUndefined();
  });
});

describe('pgMessageOf / isUniqueViolation / uniqueConstraintOf', () => {
  it('shows the database message, never the SQL', () => {
    const err = wrapped({ code: '23505', constraint_name: 'x_key' }, 'duplicate key');
    expect(pgMessageOf(err)).toBe('duplicate key');
    expect(pgMessageOf(new Error('plain'))).toBe('plain');
    expect(pgMessageOf('text')).toBe('text');
  });

  it('classifies a wrapped unique violation, optionally by constraint', () => {
    const err = wrapped({ code: '23505', constraint_name: 'x_key' });
    expect(isUniqueViolation(err)).toBe(true);
    expect(isUniqueViolation(err, 'x_key')).toBe(true);
    expect(isUniqueViolation(err, 'other_key')).toBe(false);
    expect(uniqueConstraintOf(err)).toBe('x_key');
    expect(isUniqueViolation(wrapped({ code: '23514', constraint_name: 'x_key' }))).toBe(false);
    expect(uniqueConstraintOf(wrapped({ code: '23514', constraint_name: 'x_key' }))).toBeUndefined();
  });
});
