'use server';

/**
 * T-766 S1 - the tablet's two server actions for linking by QR. Neither needs a session: the code (claim) or the tablet's own cookie (poll) is the proof.
 *
 * `claimTabletLinkAction(scanned)`: the scanned string arrives in the request BODY (never an address). Order: refuse a browser that is already a live tablet; the SHAPE check (in
 * `claimTabletLink`, before any database read - done here first too so a junk QR costs nothing); the per-IP limit (10 a minute, `x-real-ip`, no header = one shared bucket); then the claim.
 * On a win the cookie (same name and attributes as a paired tablet's) is set; it opens nothing until a manager approves.
 * `pollTabletLinkAction()`: cookie-authenticated, read-only, NOT counted against the claim limit; returns only waiting / approved / declined, and a declined tablet forgets its cookie.
 */
import { headers } from 'next/headers';
import { claimTabletLink, parseTabletLinkCode, resolvePosTabletState, resolveTabletLinkStatus, TABLET_LINK_ALREADY_USED, TABLET_LINK_INVALID } from '@shareat/auth';
import { clearPosTabletCookie, readPosTabletToken, setPosTabletCookie } from '../../lib/session';
import { tabletLinkClaimAllowed } from '../../lib/tablet-link-limit';

export type ClaimActionResult = { readonly ok: true; readonly matchCode: string } | { readonly ok: false; readonly message: string };
export type PollActionResult = { readonly state: 'waiting' } | { readonly state: 'approved' } | { readonly state: 'declined' };

const TOO_MANY = 'Too many tries. Wait a minute, then scan again.';
const ALREADY_LINKED = 'This tablet is already linked. Remove it on the Tablets page first.';

export async function claimTabletLinkAction(scanned: string): Promise<ClaimActionResult> {
  if (!parseTabletLinkCode(scanned)) return { ok: false, message: TABLET_LINK_INVALID };
  const h = await headers();
  if (!tabletLinkClaimAllowed(h.get('x-real-ip'))) return { ok: false, message: TOO_MANY };
  const current = await readPosTabletToken();
  if (current && (await resolvePosTabletState(null, current))?.kind === 'live') return { ok: false, message: ALREADY_LINKED };
  const r = await claimTabletLink(null, { scanned, userAgent: h.get('user-agent'), currentCookie: current });
  if (r.kind === 'invalid') return { ok: false, message: TABLET_LINK_INVALID };
  if (r.kind === 'used') return { ok: false, message: TABLET_LINK_ALREADY_USED };
  if (r.deviceToken) await setPosTabletCookie(r.deviceToken);
  return { ok: true, matchCode: r.matchCode };
}

export async function pollTabletLinkAction(): Promise<PollActionResult> {
  const status = await resolveTabletLinkStatus(null, await readPosTabletToken());
  if (status?.state === 'waiting') return { state: 'waiting' };
  if (status?.state === 'approved') return { state: 'approved' };
  // A cookie that names no request: if it names a LIVE tablet the link is done; anything else is forgotten. A live tablet's cookie is never cleared here.
  const cookie = await readPosTabletToken();
  if (!status && cookie && (await resolvePosTabletState(null, cookie))?.kind === 'live') return { state: 'approved' };
  await clearPosTabletCookie();
  return { state: 'declined' };
}
