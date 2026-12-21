/**
 * T-721 - the join link a QR carries: `{base}/join?t=<b64url(JSON{s,i,v,e})>.<HMAC-SHA256 first 16 bytes, b64url>`, keyed by DINER_JOIN_SECRET.
 * `s` the store, `i` the table session, `v` the code version, `e` the expiry in epoch seconds. Pure: the caller passes the secret and the clock.
 * A link is a bearer token for ONE table until the code ends, which is why it expires with the code and why a re-issue (a higher `v`) kills the old one.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DINER_QR_MAC_BYTES, DINER_QR_TOKEN_MAX, DINER_SECRET_MIN_LENGTH } from './constants';

export interface JoinTokenPayload {
  readonly s: string;
  readonly i: string;
  readonly v: number;
  readonly e: number;
}

export interface JoinLinkDeps {
  /** DINER_JOIN_SECRET; null or shorter than the minimum = not configured. */
  readonly secret: string | null;
  /** DINER_BASE_URL, e.g. https://app.example.com ; no trailing slash needed. */
  readonly baseUrl: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const mac = (secret: string, body: string): Buffer => createHmac('sha256', secret).update(`diner-join-qr:${body}`).digest().subarray(0, DINER_QR_MAC_BYTES);

export const secretUsable = (secret: string | null | undefined): secret is string => typeof secret === 'string' && secret.length >= DINER_SECRET_MIN_LENGTH;

export function signJoinToken(payload: JoinTokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify({ s: payload.s, i: payload.i, v: payload.v, e: payload.e }), 'utf8').toString('base64url');
  return `${body}.${mac(secret, body).toString('base64url')}`;
}

/** The payload when the token is well formed and its MAC is right; null for anything else (never throws). Expiry is the caller's to judge against the database clock. */
export function verifyJoinToken(token: unknown, secret: string): JoinTokenPayload | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > DINER_QR_TOKEN_MAX || !secretUsable(secret)) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'base64url');
  const want = mac(secret, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof p.s !== 'string' || typeof p.i !== 'string' || !UUID.test(p.s) || !UUID.test(p.i)) return null;
    if (typeof p.v !== 'number' || !Number.isInteger(p.v) || p.v < 1 || typeof p.e !== 'number' || !Number.isInteger(p.e) || p.e < 1) return null;
    return { s: p.s.toLowerCase(), i: p.i.toLowerCase(), v: p.v, e: p.e };
  } catch {
    return null;
  }
}

/** The full link, or null when the secret or the base address is not configured. Production requires https:// so bearer join tokens are never sent in plaintext. */
export function joinUrlFor(payload: { storeId: string; sessionId: string; version: number; expiresAt: Date }, deps: JoinLinkDeps): string | null {
  const base = (deps.baseUrl ?? '').trim().replace(/\/+$/, '');
  const schemeOk = process.env.NODE_ENV === 'production' ? /^https:\/\//i.test(base) : /^https?:\/\//i.test(base);
  if (!secretUsable(deps.secret) || base.length === 0 || !schemeOk) return null;
  const token = signJoinToken({ s: payload.storeId, i: payload.sessionId, v: payload.version, e: Math.floor(payload.expiresAt.getTime() / 1000) }, deps.secret);
  return `${base}/join?t=${token}`;
}
