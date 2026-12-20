import { createRateLimiter, type RateLimiter } from '@shareat/domain';

/**
 * T-766 S1 (AUDIT Q2) - the per-IP limit on the public tablet-link CLAIM: 10 claims a minute per client address.
 *
 * Same family as the customer app's public lobby limiter (`apps/customer/src/server/lobby/rate-limit.ts`, which an app may not import): the key is the address `x-real-ip` names (the header OUR
 * Caddy overwrites; `x-forwarded-for` is chosen by the caller and is never read), IPv6 is counted per /64, and - the T-760 A rule - a request with NO `x-real-ip` is NOT unlimited: every such
 * request shares ONE bucket. In memory, per process (the host is a single process), held on `globalThis` because Next compiles route handlers and actions into separate module graphs.
 * The 3-second poll is NOT counted here; only the claim is.
 */
export const TABLET_LINK_CLAIMS_PER_MINUTE = 10;
const NO_ADDRESS_BUCKET = 'no-x-real-ip';

/** `v4:` + the address, `v6:` + its first four groups (the /64), or one shared bucket for anything else. Never throws. */
export function claimBucket(realIp: string | null | undefined): string {
  const ip = (realIp ?? '').split('%')[0]!.trim().toLowerCase();
  if (ip.length === 0 || ip.length > 64) return NO_ADDRESS_BUCKET;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return `v4:${ip}`;
  const mapped = /^(?:0{0,4}:){2,5}ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return `v4:${mapped[1]}`;
  if (!ip.includes(':')) return NO_ADDRESS_BUCKET;
  const halves = ip.split('::');
  if (halves.length > 2) return NO_ADDRESS_BUCKET;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const tail = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  const groups = [...head, ...Array<string>(halves.length === 2 ? Math.max(8 - head.length - tail.length, 0) : 0).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return NO_ADDRESS_BUCKET;
  return `v6:${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}`;
}

/** The process-wide table's key on `globalThis` (a test deletes it to start from nothing). */
export const TABLET_LINK_LIMITER_KEY = '__shareat_tablet_link_claim_limiter__';
function limiter(): RateLimiter {
  const g = globalThis as unknown as Record<string, RateLimiter | undefined>;
  return (g[TABLET_LINK_LIMITER_KEY] ??= createRateLimiter({ max: TABLET_LINK_CLAIMS_PER_MINUTE, windowMs: 60_000 }));
}

/** True when this claim may go on. Counts one hit for the caller's bucket. */
export function tabletLinkClaimAllowed(realIp: string | null | undefined): boolean {
  return limiter().allow(claimBucket(realIp));
}

