import 'server-only';
import { DINER_SENTENCES, DinerRefusal, loadDinerMenu, loadDinerMenuHash, signDinerMenuPhoto } from '@shareat/domain';
import { withDinerPrincipal } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { fail, json } from '../lobby/http';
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
type Route = 'menu' | 'menu-hash' | 'menu-photo' | 'requests-send' | 'requests-list' | 'service-send' | 'service-list' | 'bill';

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
    if (err instanceof DinerRefusal) res = fail(STATUS[err.code], err.userMessage);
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
    const menu = await withDinerPrincipal(c.cfg.orgId, (tx) => loadDinerMenu(tx, argsOf(c)));
    const photoUrl = (id: string, v: string | null) => (v === null ? null : photoPath(id, v));
    const card = (i: (typeof menu.items)[number]) => ({ ...i, photoVersion: undefined, photoUrl: photoUrl(i.id, i.photoVersion) });
    return json(200, { ok: true, menu: { ...menu, items: menu.items.map(card), refills: menu.refills.map(card) } });
  });
}

export async function handleMenuHash(req: Request): Promise<Response> {
  return guarded('menu-hash', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const hash = await withDinerPrincipal(c.cfg.orgId, (tx) => loadDinerMenuHash(tx, argsOf(c)));
    return json(200, { ok: true, hash });
  });
}

/** A photo: checked, signed for two minutes, and redirected to. Anything short of a full yes is ONE uniform 404 (no id, file or reason in it). */
export async function handleMenuPhoto(req: Request): Promise<Response> {
  return guarded('menu-photo', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const signed = await signDinerMenuPhoto(argsOf(c), new URL(req.url).searchParams.get('item') ?? '');
    if (!signed) return new Response('', { status: 404, headers: { 'cache-control': 'no-store' } });
    // private, and valid for the life of the link only: the browser may reuse the picture for the link's own lifetime, never longer
    return new Response('', { status: 302, headers: { location: signed.url, 'cache-control': `private, max-age=${Math.max(0, signed.expiresInSeconds - 10)}` } });
  });
}
