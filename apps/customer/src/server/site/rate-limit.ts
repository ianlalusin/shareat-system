import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import {
  SITE_ORDER_WINDOW_MS,
  SITE_PHOTO_LIMIT,
  SITE_PHOTO_WINDOW_MS,
  SITE_QUOTE_LIMIT,
  SITE_QUOTE_WINDOW_MS,
  SITE_READ_LIMIT,
  SITE_READ_WINDOW_MS,
} from '@shareat/core/site-limits';
import { addressBucket, createFixedWindowLimiter } from '../lobby/rate-limit';

/**
 * T-778 WO-3 — in-process fixed-window limiters for public `/api/site/*` routes.
 *
 * Reuses `createFixedWindowLimiter` and `addressBucket` from `../lobby/rate-limit`:
 *   - Reads ONLY `x-real-ip` (set by Caddy; `x-forwarded-for` is never trusted).
 *   - IPv6 is bucketed by /64, IPv4 by exact address; missing/empty/>64 shares one `noaddr:shared`
 *     bucket and is never unlimited.
 *   - Separate tables for read (`GET`) vs quote (`POST`), keyed with a random per-process HMAC key
 *     so distinct client addresses never share a count and raw IPs are never stored in memory.
 */
const MAX_KEYS = 10_000;

let processKey = randomBytes(32);
let readLimiter = createFixedWindowLimiter({ limit: SITE_READ_LIMIT, windowMs: SITE_READ_WINDOW_MS, maxKeys: MAX_KEYS, now: Date.now });
let photoLimiter = createFixedWindowLimiter({ limit: SITE_PHOTO_LIMIT, windowMs: SITE_PHOTO_WINDOW_MS, maxKeys: MAX_KEYS, now: Date.now });
let quoteLimiter = createFixedWindowLimiter({ limit: SITE_QUOTE_LIMIT, windowMs: SITE_QUOTE_WINDOW_MS, maxKeys: MAX_KEYS, now: Date.now });

function requestKey(req: Request, prefix: string): string {
  const ip = (req.headers.get('x-real-ip') ?? '').trim();
  const bucket = ip.length === 0 || ip.length > 64 ? 'noaddr:shared' : addressBucket(ip);
  return `${prefix}:${createHmac('sha256', processKey).update(bucket).digest('hex')}`;
}

export function siteReadAllowed(req: Request): boolean {
  return readLimiter.hit(requestKey(req, 'site-read'));
}

export function sitePhotoAllowed(req: Request): boolean {
  return photoLimiter.hit(requestKey(req, 'site-photo'));
}

export function siteQuoteAllowed(req: Request): boolean {
  return quoteLimiter.hit(requestKey(req, 'site-quote'));
}

let clock: () => number = Date.now;
let orderLimiter: { readonly limit: number; readonly hits: ReturnType<typeof createFixedWindowLimiter> } | null = null;

/** Counts one order about to be written; the limit is a business rule, so a changed value starts a new table. */
export function siteOrderAllowed(req: Request, limit: number): boolean {
  if (orderLimiter?.limit !== limit) {
    orderLimiter = { limit, hits: createFixedWindowLimiter({ limit, windowMs: SITE_ORDER_WINDOW_MS, maxKeys: MAX_KEYS, now: () => clock() }) };
  }
  return orderLimiter.hits.hit(requestKey(req, 'site-order'));
}

/** Tests only: fresh tables and key (optional custom clock). */
function resetSiteRateLimiters(now: () => number = Date.now): void {
  clock = now;
  orderLimiter = null;
  processKey = randomBytes(32);
  readLimiter = createFixedWindowLimiter({ limit: SITE_READ_LIMIT, windowMs: SITE_READ_WINDOW_MS, maxKeys: MAX_KEYS, now });
  photoLimiter = createFixedWindowLimiter({ limit: SITE_PHOTO_LIMIT, windowMs: SITE_PHOTO_WINDOW_MS, maxKeys: MAX_KEYS, now });
  quoteLimiter = createFixedWindowLimiter({ limit: SITE_QUOTE_LIMIT, windowMs: SITE_QUOTE_WINDOW_MS, maxKeys: MAX_KEYS, now });
}

export const siteRateLimitTestControl = { reset: resetSiteRateLimiters };
