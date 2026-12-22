/**
 * DEF-1079 / T-769: the migrate step's failure text. The repository and its Actions logs are
 * public, so a failure must never echo a connection string or host. Only the error's class,
 * its SQLSTATE `code` and a scrubbed message are printed.
 */
export function scrubConnectionDetails(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/\S*/gi, '[redacted]')
    .replace(/\bhost=\S+/gi, 'host=[redacted]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[redacted]')
    .replace(/\S+@\S+/g, '[redacted]');
}

/** drizzle-orm >= 0.44 wraps every failed query in a DrizzleQueryError whose message is the whole SQL text; the SQLSTATE and the real message are on `cause`. */
function unwrapDrizzle(error: unknown): unknown {
  let cur = error;
  for (let i = 0; i < 4 && cur instanceof Error && cur.constructor.name === 'DrizzleQueryError' && (cur as { cause?: unknown }).cause != null; i++) {
    cur = (cur as { cause?: unknown }).cause;
  }
  return cur;
}

export function formatMigrationError(raw: unknown): string {
  const error = unwrapDrizzle(raw);
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const codePart = typeof code === 'string' || typeof code === 'number' ? ` code=${String(code)}` : '';
    return `${error.constructor.name}${codePart}: ${scrubConnectionDetails(error.message)}`;
  }
  return `Non-Error thrown: ${scrubConnectionDetails(String(error))}`;
}
