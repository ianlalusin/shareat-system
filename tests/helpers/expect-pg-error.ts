import { expect } from 'vitest';
import { pgErrorOf } from '../../packages/db/src/pg-error';

export interface PgWant {
  code?: string;
  constraint?: string;
  /** Matched against the DATABASE's message (the wrapped `cause`), never the SQL dump drizzle puts on the wrapper. */
  message?: RegExp | string;
}

/**
 * drizzle >= 0.44 wraps a failed query in a DrizzleQueryError (message = the SQL; code, constraint_name and the real message on `cause`).
 * `await expectPgError(promiseOrFn, { code: '23505', constraint: 'x_key', message: /duplicate/ })` asserts on the Postgres error itself.
 */
export async function expectPgError(run: Promise<unknown> | (() => unknown), want: PgWant, label?: string): Promise<void> {
  let thrown: unknown;
  let threw = false;
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (err) {
    threw = true;
    thrown = err;
  }
  expect(threw, `${label ? `${label}: ` : ''}expected the call to throw a Postgres error, but it resolved`).toBe(true);
  const pg = pgErrorOf(thrown);
  expect(pg, `${label ? `${label}: ` : ''}expected a Postgres error (SQLSTATE) in the cause chain, got: ${String(thrown).slice(0, 160)}`).toBeDefined();
  if (want.code !== undefined) expect(pg!.code).toBe(want.code);
  if (want.constraint !== undefined) expect(pg!.constraint_name).toBe(want.constraint);
  if (want.message !== undefined) {
    if (typeof want.message === 'string') expect(pg!.message).toContain(want.message);
    else expect(pg!.message).toMatch(want.message);
  }
}
