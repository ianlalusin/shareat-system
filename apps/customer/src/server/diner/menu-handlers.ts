import 'server-only';
import { DINER_SENTENCES, DinerRefusal, loadDinerMenu, loadDinerMenuHash, signDinerMenuPhoto } from '@shareat/domain';
import { withDinerPrincipal } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { createHmac, randomBytes } from 'node:crypto';
import { fail, json } from '../lobby/http';
import { createFixedWindowLimiter } from '../lobby/rate-limit';
import { clientIp } from '../lobby/secrets';
import { readDinerConfig, type DinerConfig } from './config';
import { readSessionPass, type SessionPass } from './cookies';
import { COUNTER, STATUS } from './handlers';

/**
 * T-722 - the diner's live menu routes as thin glue. Every rule (what a diner is shown, sold out, refills, the hash, the signed photo link) is in packages/domain/src/diner; this file only
 * checks the signed session cookie and the settings, runs the domain call as the NOLOGIN role `shareat_diner`, and answers a typed refusal with its one plain sentence.
 * The same checks as the join (T-721): env missing = 503; no or forged or expired cookie = the "code has ended" sentence (the phone goes back to the join screen); every call re-checks the
 * database (participant not revoked, code version current, table open, app on) inside the domain. A menu is private to one phone: never cached.
 */
type Route = 'menu' | 'menu-hash' | 'menu-photo' | 'requests-send' | 'requests-list' | 'service-send' | 'service-list' | 'bill' | 'bill-request';

export interface Caller {
  readonly cfg: DinerConfig;
  readonly pass: SessionPass;
}

function logReply(route: Route, status: number): void {
  logger[status >= 500 ? 'error' : 'info']({ route, status }, 'diner reply');
}

export function caller(req: Request): Caller | Response {
  const cfg = readDinerConfig();
  if (!cfg) return fail(503, COUNTER);
  if (!clientIp(req)) {
    logger.error({ route: 'menu' }, 'diner request without x-real-ip; the proxy must set it');
    return fail(503, COUNTER);
  }
  const pass = readSessionPass(req, cfg.secret, Math.floor(Date.now() / 1000));
  if (!pass) return fail(STATUS.DINER_ENDED, DINER_SENTENCES.DINER_ENDED);
  return { cfg, pass };
}

export async function guarded(route: Route, run: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = await run();
  } catch (err) {
    if (err instanceof DinerRefusal) res = err.retryAfterMs === undefined ? fail(STATUS[err.code], err.userMessage) : json(STATUS[err.code], { ok: false, error: err.userMessage, retryAfterMs: err.retryAfterMs }); // T-738 S4: a refill cooldown also names the exact wait
    else {
      logger.error({ route, errorName: err instanceof Error ? err.name : 'non-error' }, 'diner unexpected failure');
      res = fail(500, COUNTER);
    }
  }
  logReply(route, res.status);
  return res;
}

export const argsOf = (c: Caller) => ({ orgId: c.cfg.orgId, sessionId: c.pass.sessionId, participantId: c.pass.participantId, version: c.pass.version });

/** The photo's address on the phone (a route of this app, so the cookie rides along); `version` busts the browser cache when the photo changes. */
export const photoPath = (itemId: string, version: string): string => `/api/diner/menu-photo?item=${itemId}&v=${version}`;

export async function handleMenu(req: Request): Promise<Response> {
  return guarded('menu', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const over = menuLimit(c);
    if (over) return over;
    const menu = await withDinerPrincipal(c.cfg.orgId, (tx) => loadDinerMenu(tx, argsOf(c)));
    const photoUrl = (id: string, v: string | null) => (v === null ? null : photoPath(id, v));
    const card = (i: (typeof menu.items)[number]) => ({ ...i, photoVersion: undefined, photoUrl: photoUrl(i.id, i.photoVersion) });
    return json(200, { ok: true, menu: { ...menu, items: menu.items.map(card), refills: menu.refills.map(card) } });
  });
}

/**
 * T-722f - the freshness poll is limited like the other public diner reads: the lobby's fixed-window limiter (the same class), 20 hits per minute per JOINED PHONE (the poll is 2 a minute, so a
 * normal phone never meets it). Keyed by the verified participant, not the address: a whole restaurant shares one wifi address and must not be limited by its own neighbours. Memory only; the key
 * is a keyed hash, never an id. The refusal is the diner family's: 429 and the DINER_TOO_MANY sentence, exactly what the join routes answer.
 */
export const MENU_HASH_LIMIT = 20;
export const MENU_HASH_WINDOW_MS = 60_000;
/**
 * T-757 (S-13): the same limiter, one per table-route family, kept per joined phone (a keyed hash of the verified participant, never the address: a restaurant shares one wifi address).
 * Seats are bounded by billed heads, so per-phone limits bound the table. Returns the 429 refusal when the phone is over its limit, else null. Call it only after `caller` has verified the pass.
 */
export function phoneLimiter(limit: number, windowMs = MENU_HASH_WINDOW_MS): (c: Caller) => Response | null {
  const key = randomBytes(32);
  const l = createFixedWindowLimiter({ limit, windowMs, maxKeys: 10_000, now: () => Date.now() });
  return (c) => (l.hit(createHmac('sha256', key).update(c.pass.participantId).digest('hex')) ? null : fail(STATUS.DINER_TOO_MANY, DINER_SENTENCES.DINER_TOO_MANY));
}
/** T-757 b (S-25): per joined phone, per minute. */
export const MENU_LIMIT = 60; // honest worst case ~15: one read per screen opened (menu, cart, orders, bill) plus a reload on each freshness change
export const MENU_PHOTO_LIMIT = 600; // not bounded by the menu size (photos load as they scroll into view; the browser keeps each ~2 min), so a wide ceiling
const menuLimit = phoneLimiter(MENU_LIMIT);
const menuPhotoLimit = phoneLimiter(MENU_PHOTO_LIMIT);
const hashKey = randomBytes(32);
const hashLimiter = createFixedWindowLimiter({ limit: MENU_HASH_LIMIT, windowMs: MENU_HASH_WINDOW_MS, maxKeys: 10_000, now: () => Date.now() }); // a closure, so a test's fake clock moves it

export async function handleMenuHash(req: Request): Promise<Response> {
  return guarded('menu-hash', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    if (!hashLimiter.hit(createHmac('sha256', hashKey).update(c.pass.participantId).digest('hex'))) return fail(STATUS.DINER_TOO_MANY, DINER_SENTENCES.DINER_TOO_MANY);
    const hash = await withDinerPrincipal(c.cfg.orgId, (tx) => loadDinerMenuHash(tx, argsOf(c)));
    return json(200, { ok: true, hash });
  });
}

/** A photo: checked, signed for two minutes, and redirected to. Anything short of a full yes is ONE uniform 404 (no id, file or reason in it). */
export async function handleMenuPhoto(req: Request): Promise<Response> {
  return guarded('menu-photo', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const over = menuPhotoLimit(c);
    if (over) return over;
    const signed = await signDinerMenuPhoto(argsOf(c), new URL(req.url).searchParams.get('item') ?? '');
    if (!signed) return new Response('', { status: 404, headers: { 'cache-control': 'no-store' } });
    // private, and valid for the life of the link only: the browser may reuse the picture for the link's own lifetime, never longer
    return new Response('', { status: 302, headers: { location: signed.url, 'cache-control': `private, max-age=${Math.max(0, signed.expiresInSeconds - 10)}` } });
  });
}
