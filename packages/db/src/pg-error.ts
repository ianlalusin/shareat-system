/**
 * The Postgres error behind a failed query. drizzle-orm >= 0.44 wraps every driver failure in a
 * `DrizzleQueryError` whose `.message` is the whole SQL text and whose `.code` / `.constraint_name` /
 * `.table_name` / real message live on `.cause`. Every catch site that reads one of those fields goes
 * through here, so the wrapper is unwrapped in ONE place (never `err.code` directly).
 */
export type PgError = Error & {
  code: string;
  constraint_name?: string;
  table_name?: string;
  column_name?: string;
  schema_name?: string;
  severity?: string;
  detail?: string;
  hint?: string;
};

const SQLSTATE = /^[0-9A-Z]{5}$/;
const MAX_DEPTH = 6;

/** The nearest error in the `cause` chain (the error itself first) whose `code` is a 5-character SQLSTATE; `undefined` if none. */
export function pgErrorOf(err: unknown): PgError | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < MAX_DEPTH && cur !== null && typeof cur === 'object'; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string' && SQLSTATE.test(code)) return cur as PgError;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The nearest error in the chain (the error itself first) with ANY string `code`: a SQLSTATE, or a driver's own name
 * (postgres.js: `ECONNREFUSED`, `CONNECTION_CLOSED`). Looser than `pgErrorOf`: for "is this a database/driver fault at all".
 */
export function driverErrorOf(err: unknown): (Error & { code: string }) | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < MAX_DEPTH && cur !== null && typeof cur === 'object'; depth++) {
    if (typeof (cur as { code?: unknown }).code === 'string') return cur as Error & { code: string };
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** What a person may be shown: the database's own message, never the SQL dump drizzle puts on the wrapper. */
export function pgMessageOf(err: unknown): string {
  const db = pgErrorOf(err) ?? driverErrorOf(err);
  return db?.message ?? (err instanceof Error ? err.message : String(err));
}

/** The constraint a unique violation (23505) names, else `undefined`. */
export function uniqueConstraintOf(err: unknown): string | undefined {
  const pg = pgErrorOf(err);
  return pg?.code === '23505' ? pg.constraint_name : undefined;
}

/** Is this a unique violation (23505), optionally on the named constraint/index? */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const pg = pgErrorOf(err);
  return pg?.code === '23505' && (constraint === undefined || pg.constraint_name === constraint);
}
