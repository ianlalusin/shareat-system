import 'server-only';
import { randomBytes } from 'node:crypto';
/**
 * T-455 S3 - the diner's device cookie. The only thing that identifies a diner: 32 random bytes, base64url (43 chars). The server keeps
 * only its HMAC. Path-scoped to /api/lobby, no Domain, Secure always (Caddy terminates TLS), HttpOnly, SameSite=Lax.
 */

export const COOKIE_NAME = 'lobby_dev';
const COOKIE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function newCookieValue(): string {
  return randomBytes(32).toString('base64url');
}

/** The cookie value if the request carries a well-formed one; anything else counts as absent. */
export function readCookie(req: Request): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== COOKIE_NAME) continue;
    const value = part.slice(eq + 1).trim();
    return COOKIE_SHAPE.test(value) ? value : null;
  }
  return null;
}

/** `maxAgeSeconds` is the store's wait limit (`lobby_stores.entry_ttl_hours` x 3600, T-741 S2): the cookie lives as long as a waiting party is kept. */
export function setCookieHeader(value: string, maxAgeSeconds: number): string {
  return `${COOKIE_NAME}=${value}; Max-Age=${maxAgeSeconds}; Path=/api/lobby; HttpOnly; Secure; SameSite=Lax`;
}
