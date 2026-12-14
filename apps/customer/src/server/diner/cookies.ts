import 'server-only';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DINER_DEVICE_COOKIE_MAX_SECONDS, DINER_SESSION_COOKIE_MAX_SECONDS } from '@shareat/domain';

/**
 * T-721 - the diner's two cookies, both HttpOnly, Secure, SameSite=Lax and scoped to /api/diner (no Domain).
 * `diner_dev`: 32 random bytes, base64url; the server keeps only its HMAC (the participant's device hash).
 * `diner_sess`: the signed pass of ONE joined table: session id, participant id, code version, expiry (epoch seconds). Signed, not encrypted: it carries ids, no name.
 * Every later diner call still re-checks the database (participant not revoked, version current, table open); the cookie only says who the phone claims to be.
 */
export const DEVICE_COOKIE = 'diner_dev';
export const SESSION_COOKIE = 'diner_sess';
const DEVICE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const newDeviceCookie = (): string => randomBytes(32).toString('base64url');

function readNamed(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    return part.slice(eq + 1).trim();
  }
  return null;
}

export function readDeviceCookie(req: Request): string | null {
  const v = readNamed(req, DEVICE_COOKIE);
  return v !== null && DEVICE_SHAPE.test(v) ? v : null;
}

export const deviceSetCookie = (value: string): string => `${DEVICE_COOKIE}=${value}; Max-Age=${DINER_DEVICE_COOKIE_MAX_SECONDS}; Path=/api/diner; HttpOnly; Secure; SameSite=Lax`;

export interface SessionPass {
  readonly sessionId: string;
  readonly participantId: string;
  readonly version: number;
  /** Epoch seconds. */
  readonly exp: number;
}

const sign = (secret: string, body: string): string => createHmac('sha256', secret).update(`diner-session:${body}`).digest('base64url');

export function sessionSetCookie(pass: SessionPass, secret: string, nowSeconds: number): string {
  const body = Buffer.from(JSON.stringify(pass), 'utf8').toString('base64url');
  const maxAge = Math.max(0, Math.min(DINER_SESSION_COOKIE_MAX_SECONDS, pass.exp - nowSeconds));
  return `${SESSION_COOKIE}=${body}.${sign(secret, body)}; Max-Age=${maxAge}; Path=/api/diner; HttpOnly; Secure; SameSite=Lax`;
}

export function readSessionPass(req: Request, secret: string, nowSeconds: number): SessionPass | null {
  const raw = readNamed(req, SESSION_COOKIE);
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const body = raw.slice(0, dot);
  const given = Buffer.from(raw.slice(dot + 1));
  const want = Buffer.from(sign(secret, body));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof p.sessionId !== 'string' || typeof p.participantId !== 'string' || typeof p.version !== 'number' || typeof p.exp !== 'number' || p.exp <= nowSeconds) return null;
    return { sessionId: p.sessionId, participantId: p.participantId, version: p.version, exp: p.exp };
  } catch {
    return null;
  }
}
