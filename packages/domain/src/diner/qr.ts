/**
 * T-721 / T-805 - the join link a QR carries: `{base}/join?t=<the table's 6-character code><8 characters of signature>`, keyed by DINER_JOIN_SECRET. Pure: the caller passes the secret.
 * The signature only says the link is ours, so a genuine one is not slowed by other people's wrong tries; everything else (the code's life, the open table, the seat limit,
 * the switches) is judged by the database when the code is looked up. The link is short so the QR has few squares and a phone reads it fast. A new code ends the old link.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DINER_CODE_ALPHABET, DINER_CODE_LENGTH, DINER_QR_SIG_CHARS, DINER_SECRET_MIN_LENGTH } from './constants';

export interface JoinLinkDeps {
  /** DINER_JOIN_SECRET; null or shorter than the minimum = not configured. */
  readonly secret: string | null;
  /** DINER_BASE_URL, e.g. https://app.example.com ; no trailing slash needed. */
  readonly baseUrl: string | null;
}

const TOKEN_LENGTH = DINER_CODE_LENGTH + DINER_QR_SIG_CHARS;
const TOKEN_SHAPE = new RegExp(`^[${DINER_CODE_ALPHABET}]{${TOKEN_LENGTH}}$`);

/** The first 40 bits of the HMAC, five bits a character. */
function signatureOf(code: string, secret: string): string {
  const bits = createHmac('sha256', secret).update(`diner-join-qr2:${code}`).digest().readUIntBE(0, 5);
  let out = '';
  for (let i = DINER_QR_SIG_CHARS - 1; i >= 0; i--) out += DINER_CODE_ALPHABET[Math.floor(bits / 32 ** i) % 32];
  return out;
}

export const secretUsable = (secret: string | null | undefined): secret is string => typeof secret === 'string' && secret.length >= DINER_SECRET_MIN_LENGTH;

export function signJoinToken(code: string, secret: string): string {
  return `${code}${signatureOf(code, secret)}`;
}

/** The table's code when the token is well formed and its signature is right; null for anything else (never throws). */
export function verifyJoinToken(token: unknown, secret: string): string | null {
  if (typeof token !== 'string' || !TOKEN_SHAPE.test(token) || !secretUsable(secret)) return null;
  const code = token.slice(0, DINER_CODE_LENGTH);
  return timingSafeEqual(Buffer.from(token.slice(DINER_CODE_LENGTH)), Buffer.from(signatureOf(code, secret))) ? code : null;
}

/** The full link, or null when the secret or the base address is not configured. Production requires https:// so bearer join tokens are never sent in plaintext. */
export function joinUrlFor(table: { code: string }, deps: JoinLinkDeps): string | null {
  const base = (deps.baseUrl ?? '').trim().replace(/\/+$/, '');
  const schemeOk = process.env.NODE_ENV === 'production' ? /^https:\/\//i.test(base) : /^https?:\/\//i.test(base);
  if (!secretUsable(deps.secret) || base.length === 0 || !schemeOk) return null;
  return `${base}/join?t=${signJoinToken(table.code, deps.secret)}`;
}
