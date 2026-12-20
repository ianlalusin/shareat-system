/**
 * T-766 S1 - the pure half of linking a tablet by QR: the three security constants, the shape of the QR's string, the 4-digit match code and the device note.
 * No database here. The claim and the poll (which run before anyone knows the org) are in `sessions.ts` beside `resolvePosTablet`; the manager's half (make, approve,
 * decline) is in `packages/domain/src/pos/tablet-link.ts`.
 *
 * The QR holds an opaque string `shareat-tablet:<request id>.<32 random bytes, base64url>` - NOT a URL, so a phone camera opens nothing and the secret never rides in an address.
 */
import { randomInt } from 'node:crypto';

/** How long the QR works (it is hidden on the ERP page at the same moment). */
export const TABLET_LINK_CODE_SECONDS = 300;
/** How long after a tablet claims a code the manager has to approve it. */
export const TABLET_LINK_APPROVE_SECONDS = 600;
/** Wrong match codes typed on Approve before the request is cancelled. */
export const TABLET_LINK_WRONG_CODE_LIMIT = 3;
/** The device note is tablet-supplied text: this many characters at most. */
export const TABLET_LINK_NOTE_MAX = 80;

const PREFIX = 'shareat-tablet:';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SHAPE = new RegExp(`^${PREFIX}(${UUID})\\.([A-Za-z0-9_-]{43})$`, 'i');

/** What the QR holds. */
export function tabletLinkQrString(requestId: string, secret: string): string {
  return `${PREFIX}${requestId}.${secret}`;
}

/**
 * The shape check, FIRST and before any database read: prefix, a uuid, a dot, 43 base64url characters. Anything else is refused unread (null).
 * The string is never echoed, logged or stored by the caller.
 */
export function parseTabletLinkCode(scanned: unknown): { requestId: string; secret: string } | null {
  if (typeof scanned !== 'string' || scanned.length > 120) return null;
  const m = SHAPE.exec(scanned);
  return m ? { requestId: m[1]!.toLowerCase(), secret: m[2]! } : null;
}

/** Four random digits ("0042" is allowed). Not a secret on its own: a wrong guess at Approve is counted and three cancel the request. */
export function newMatchCode(): string {
  return String(randomInt(0, 10_000)).padStart(4, '0');
}

/** The typed digits, normalised (digits only, exactly 4) or null. */
export function normaliseMatchCode(typed: unknown): string | null {
  if (typeof typed !== 'string') return null;
  const d = typed.replace(/\s+/g, '');
  return /^[0-9]{4}$/.test(d) ? d : null;
}

/**
 * "Chrome on Android" - a trimmed browser family and system from the user-agent header, for the manager to recognise the tablet. Tablet-supplied, so: plain words from a fixed list only
 * (never the raw header), at most 80 characters. Shown as text, never as a link.
 */
export function deviceNoteFromUserAgent(ua: string | null | undefined): string {
  const s = typeof ua === 'string' ? ua.slice(0, 400) : '';
  const system = /Android/i.test(s) ? 'Android' : /iPad|iPhone|iPod/i.test(s) ? 'iPad or iPhone' : /Windows/i.test(s) ? 'Windows' : /Mac OS X|Macintosh/i.test(s) ? 'Mac' : /CrOS/i.test(s) ? 'Chromebook' : /Linux/i.test(s) ? 'Linux' : null;
  const browser = /; wv\)/i.test(s) ? 'App' : /EdgA?\//i.test(s) ? 'Edge' : /Firefox\//i.test(s) ? 'Firefox' : /SamsungBrowser\//i.test(s) ? 'Samsung Internet' : /(Chrome|CriOS)\//i.test(s) ? 'Chrome' : /Safari\//i.test(s) ? 'Safari' : null;
  const note = browser && system ? `${browser} on ${system}` : (browser ?? system ?? 'Unknown device');
  return note.slice(0, TABLET_LINK_NOTE_MAX);
}

/** The one sentence a refused claim shows. Nothing says WHY (unknown, expired, wrong secret, already decided read the same). */
export const TABLET_LINK_INVALID = 'That code is not valid any more. Ask the manager for a new one.';
/** The losing tablet's sentence when another device claimed the code first. */
export const TABLET_LINK_ALREADY_USED = 'This code was already used. Ask the manager for a new one.';
/** Shown on the sign-in screen of a linked tablet whose POS switch is off. */
export const TABLET_POS_OFF = 'This tablet is not set as a cashier tablet. Ask a manager.';
