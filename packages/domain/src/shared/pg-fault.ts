/**
 * T-663 S-01 / S-05 - telling a database fault that WILL pass (a dropped connection, a deadlock, a full disk, a
 * lock that was busy) from one that will fail the same way every time (a bad value, a missing row).
 *
 * drizzle wraps the driver's error ("Failed query: ..."); the SQLSTATE lives on the nearest `cause` that has one.
 */

/** The SQLSTATE (5 characters) of the nearest error in the cause chain that carries one, else null. */
export function sqlStateOf(err: unknown): string | null {
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** postgres.js raises these with a NAME as `code` (not a SQLSTATE): the socket was closed, reset or refused. They are the connection dropping, so they pass. */
const TRANSIENT_DRIVER_CODES = new Set(['CONNECTION_CLOSED', 'CONNECTION_DESTROYED', 'CONNECTION_ENDED', 'ECONNRESET', 'ECONNREFUSED']);

/** SQLSTATEs inside a retryable CLASS that are nevertheless a verdict on the data or the wire: 40002 (integrity violation at commit) and 08P01 (protocol violation) fail identically every time. */
const DETERMINISTIC_STATES = new Set(['40002', '08P01']);

function driverCodeOf(err: unknown): string | null {
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_DRIVER_CODES.has(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Transient = worth trying again unchanged: class 08 (connection), 40 (rollback: serialization, deadlock), 53 (out of
 * resources), 57 (operator intervention: cancelled, shutting down), 55P03 (lock not available), and postgres.js's own
 * CONNECTION_CLOSED / ECONNRESET / ECONNREFUSED. Not 40002 or 08P01: those are deterministic.
 */
export function isTransientDbFault(err: unknown): boolean {
  const state = sqlStateOf(err);
  if (state) {
    if (DETERMINISTIC_STATES.has(state)) return false;
    if (state === '55P03' || ['08', '40', '53', '57'].includes(state.slice(0, 2))) return true;
  }
  return driverCodeOf(err) !== null;
}

/** The real reason, for a log line or a quarantine row: the deepest message, with its SQLSTATE. Never the query text or its parameters. */
export function realReasonOf(err: unknown): string {
  let deepest: unknown = err;
  for (let depth = 0; depth < 6; depth++) {
    const next = deepest && typeof deepest === 'object' ? (deepest as { cause?: unknown }).cause : undefined;
    if (!next) break;
    deepest = next;
  }
  const message = deepest instanceof Error ? deepest.message : String(deepest);
  const state = sqlStateOf(err);
  return `${state ? `[${state}] ` : ''}${message}`.slice(0, 500);
}

/** A database fault that will fail the same way every time (a SQLSTATE that is not a transient one). Retrying it is noise. */
export function isDeterministicDbFault(err: unknown): boolean {
  return sqlStateOf(err) !== null && !isTransientDbFault(err);
}
