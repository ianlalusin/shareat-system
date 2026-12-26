/**
 * T-778 WO-4 - the website's signed tokens (`base64url(JSON).base64url(HMAC-SHA256)`, the format its code sender already uses) and the public
 * order token derived from them. Times are epoch milliseconds. No raw token is stored or logged.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { RefusalError } from '@shareat/db';
import { normalizePhone } from '../loyalty/codes';

const CODE_TOKEN_LIFE_MS = 15 * 60_000;
// The sender reads the clock twice.
const CLOCK_SLACK_MS = 1000;
const SESSION_TOKEN_LIFE_MS = 30 * 24 * 60 * 60_000;

export const EXPIRED_SENTENCE = 'Your verification expired. Please verify again.';

/** A refusal with the HTTP status the public route answers with. */
export class SiteRefusal extends RefusalError {
  constructor(readonly status: number, message: string, userMessage: string) {
    super(message, userMessage);
  }
}

export const tokenRefusal = (why: string): SiteRefusal => new SiteRefusal(401, `site token: ${why}`, EXPIRED_SENTENCE);

export interface CheckoutToken {
  readonly jti: string;
  readonly dest: string;
  readonly channel: string | null;
  readonly iat: number;
  readonly exp: number;
  readonly v2: boolean;
}

const signatureOf = (body: string, secret: string): string => createHmac('sha256', secret).update(body).digest('base64url');

export function verifyCheckoutToken(token: unknown, secret: string, now: number = Date.now()): CheckoutToken | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts as [string, string];
  const given = Buffer.from(signature);
  const want = Buffer.from(signatureOf(body, secret));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  let p: Record<string, unknown> | null;
  try {
    p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!p || typeof p !== 'object') return null;
  const { jti, dest, iat, exp } = p;
  if (typeof jti !== 'string' || jti.trim() === '' || jti.length > 200) return null;
  if (typeof dest !== 'string' || dest.trim() === '' || dest.length > 254) return null;
  if (typeof iat !== 'number' || typeof exp !== 'number' || !Number.isFinite(iat) || !Number.isFinite(exp) || exp <= now) return null;
  return { jti, dest, channel: typeof p.channel === 'string' ? p.channel : null, iat, exp, v2: p.v2 === true };
}

/** The phone this token proves, or null: it does not prove the phone. */
export function provenPhoneOf(t: CheckoutToken): string | null {
  if (t.channel !== 'sms') return null;
  if (!t.v2 && t.exp - t.iat > CODE_TOKEN_LIFE_MS + CLOCK_SLACK_MS) return null;
  return normalizePhone(t.dest);
}

export function signSessionToken(phone: string, secret: string, now: number = Date.now()): string {
  const body = Buffer.from(
    JSON.stringify({ dest: phone, channel: 'sms', iat: now, exp: now + SESSION_TOKEN_LIFE_MS, jti: randomUUID(), v2: true }),
  ).toString('base64url');
  return `${body}.${signatureOf(body, secret)}`;
}

/** The same checkout token and phone always give the same order token, so a repeated post can find its order. */
export function orderTokenOf(jti: string, phone: string, secret: string): string {
  return signatureOf(`order:${jti}:${phone}`, secret);
}

export const orderTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
