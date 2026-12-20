import 'server-only';
import { createHmac } from 'node:crypto';
import { DINER_CODE_JOINS_PAUSED_SENTENCE, DINER_SENTENCES, DinerRefusal, checkDinerParticipant, cleanCode, getDinerFeedbackState, joinTableByCode, joinTableByQr, loadDinerBanners, submitDinerFeedback, verifyJoinToken, type DinerRefusalCode, type JoinedTable } from '@shareat/domain';
import { withDinerPrincipal } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { BodyTooLarge, fail, json, readJsonObject, SENTENCES } from '../lobby/http';
import { addressBucket } from '../lobby/rate-limit';
import { clientIp, hmacHex } from '../lobby/secrets';
import { newDeviceCookie, readDeviceCookie, readSessionPass, deviceSetCookie, sessionSetCookie } from './cookies';
import { readDinerConfig, type DinerConfig } from './config';
import { wrongTries } from './limits';
import { phoneLimiter, type Caller } from './menu-handlers';

/** T-757 b (S-25): per joined phone, per minute. Made on first use: menu-handlers imports this file, so a limiter built at load time could meet an unfinished module. */
export const BANNERS_LIMIT = 30; // honest worst case ~6: one read each time the home screen opens
export const FEEDBACK_READ_LIMIT = 30; // honest worst case ~5: one read each time the feedback screen opens
export const FEEDBACK_SEND_LIMIT = 10; // honest worst case ~3: one real send plus retries; the domain keeps one feedback per phone anyway
const lazyLimit = (limit: number): ((c: Caller) => Response | null) => {
  let l: ((c: Caller) => Response | null) | null = null;
  return (c) => (l ??= phoneLimiter(limit))(c);
};
const bannersLimit = lazyLimit(BANNERS_LIMIT);
const feedbackReadLimit = lazyLimit(FEEDBACK_READ_LIMIT);
const feedbackSendLimit = lazyLimit(FEEDBACK_SEND_LIMIT);

/**
 * T-721 - the two diner join routes as thin glue. Every rule (the live code, the store switches, the seat limit, the QR version) is in packages/domain/src/diner; this file only:
 * reads the settings, reads the capped body, turns the cookie and the address into keyed hashes, counts WRONG tries (rule 7), runs the domain call as the NOLOGIN role
 * `shareat_diner`, and answers a typed refusal with its one plain sentence. The diner is identified only by the device cookie; the reply sets the signed session pass.
 */
type Route = 'join-code' | 'join-qr' | 'feedback';

export const STATUS: Record<DinerRefusalCode, number> = { DINER_NO_MATCH: 404, DINER_BAD_INPUT: 404, DINER_ENDED: 410, DINER_OLD_QR: 410, DINER_TOO_MANY: 429, DINER_FULL: 409, DINER_OFF: 409, DINER_ORDER_REFUSED: 422, DINER_REQUEST_CHANGED: 409, DINER_FEEDBACK_SENT: 409, DINER_FEEDBACK_CLOSED: 410, DINER_FEEDBACK_BAD: 400 };
export const COUNTER = 'Ordering from your phone is not available right now. Ask your server.';

const keyed = (secret: string, label: string, value: string): string => createHmac('sha256', secret).update(`diner-limit:${label}:${value}`).digest('hex');

function logReply(route: Route, status: number): void {
  logger[status >= 500 ? 'error' : 'info']({ route, status }, 'diner reply');
}

async function guarded(route: Route, run: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = await run();
  } catch (err) {
    if (err instanceof BodyTooLarge) res = fail(413, SENTENCES.tooLarge);
    else if (err instanceof DinerRefusal) res = fail(STATUS[err.code], err.userMessage);
    else {
      logger.error({ route, errorName: err instanceof Error ? err.name : 'non-error' }, 'diner unexpected failure');
      res = fail(500, COUNTER);
    }
  }
  logReply(route, res.status);
  return res;
}

function admitted(cfg: DinerConfig, joined: JoinedTable, deviceCookie: string, minted: boolean): Response {
  const now = Math.floor(Date.now() / 1000);
  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  headers.append('set-cookie', sessionSetCookie({ sessionId: joined.sessionId, participantId: joined.participantId, version: joined.version, exp: Math.floor(joined.expiresAt.getTime() / 1000) }, cfg.secret, now));
  if (minted) headers.append('set-cookie', deviceSetCookie(deviceCookie));
  return new Response(
    JSON.stringify({ ok: true, session: { sessionId: joined.sessionId, participantId: joined.participantId, tableLabel: joined.tableLabel, store: { id: joined.storeId, name: joined.storeName, googleReviewUrl: null } } }),
    { status: 200, headers },
  );
}

/** The shared path: limits, device, domain call, counting a wrong try. `codeKey` is the value the per-code limit is kept on. */
async function join(route: Route, req: Request, codeValue: string, qrVerified: boolean, run: (tx: Parameters<Parameters<typeof withDinerPrincipal>[1]>[0], who: { orgId: string; deviceHash: string; ipHash: string }) => Promise<JoinedTable>): Promise<Response> {
  const cfg = readDinerConfig();
  if (!cfg) return fail(503, COUNTER);
  const ip = clientIp(req);
  if (!ip) {
    logger.error({ route }, 'diner request without x-real-ip; the proxy must set it');
    return fail(503, COUNTER);
  }
  if (route === 'join-code' && wrongTries().paused()) return fail(STATUS.DINER_TOO_MANY, DINER_CODE_JOINS_PAUSED_SENTENCE); // the QR route never reads the global pause
  const ipKey = keyed(cfg.secret, 'ip', addressBucket(ip));
  const codeKey = keyed(cfg.secret, 'code', codeValue);
  // T-757 (S-06): a QR link whose signature verified is never refused for other people's wrong tries (neither the address's nor the table's); a forged link and a typed code still are.
  if (!qrVerified) {
    if (route === 'join-code' && wrongTries().addressBlocked(ipKey)) return fail(STATUS.DINER_TOO_MANY, DINER_CODE_JOINS_PAUSED_SENTENCE);
    if (wrongTries().blocked(ipKey, codeKey)) return fail(STATUS.DINER_TOO_MANY, DINER_SENTENCES.DINER_TOO_MANY);
  }
  const existing = readDeviceCookie(req);
  const device = existing ?? newDeviceCookie();
  try {
    const joined = await withDinerPrincipal(cfg.orgId, (tx) => run(tx, { orgId: cfg.orgId, deviceHash: hmacHex(cfg.secret, device), ipHash: hmacHex(cfg.secret, ip) }));
    return admitted(cfg, joined, device, existing === null);
  } catch (err) {
    if (err instanceof DinerRefusal && (err.code === 'DINER_NO_MATCH' || err.code === 'DINER_BAD_INPUT')) {
      // only a WRONG code counts; the global ceiling counts wrong CODES, not forged links. One error line per pause window, never a code or an address.
      if (wrongTries().record(ipKey, codeKey, route === 'join-code')) logger.error({ route }, 'diner code joins paused: global wrong-try ceiling reached');
    }
    throw err;
  }
}

export async function handleJoinCode(req: Request): Promise<Response> {
  return guarded('join-code', async () => {
    const body = await readJsonObject(req);
    if (!body) return fail(400, DINER_SENTENCES.DINER_BAD_INPUT);
    const code = cleanCode(body.code);
    return join('join-code', req, code ?? 'not-a-code', false, async (tx, who) => {
      return joinTableByCode(tx, who, code);
    });
  });
}

export async function handleJoinQr(req: Request): Promise<Response> {
  return guarded('join-qr', async () => {
    const body = await readJsonObject(req);
    if (!body || typeof body.token !== 'string') return fail(400, DINER_SENTENCES.DINER_BAD_INPUT);
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const payload = verifyJoinToken(body.token, cfg.secret);
    // A forged or garbled link is a wrong try; a genuine one is limited per table, so one table's diners are not locked out by a stranger's guesses elsewhere.
    return join('join-qr', req, payload ? `qr:${payload.i}` : 'qr:forged', payload !== null, async (tx, who) => {
      if (!payload) throw new DinerRefusal('DINER_NO_MATCH', 'forged link', DINER_SENTENCES.DINER_NO_MATCH);
      if (payload.e * 1000 < Date.now()) throw new DinerRefusal('DINER_ENDED', 'link expired', DINER_SENTENCES.DINER_ENDED);
      return joinTableByQr(tx, who, payload);
    });
  });
}

/**
 * T-727 rule 5 - `GET /api/diner/banners`: the active promo banners of the store the phone is joined at. Same checks as every later diner call (T-721): the signed session cookie
 * must be valid AND the database must still say the participant is not revoked, joined under the table's current code, and the table is open and the app on. The store comes from THAT
 * check, never from the request. The banners are read under the system principal for `diner_banners` only and come back as short-lived signed links (the diner role holds no grant
 * on stored_files). One header: never cached.
 */
export async function handleBanners(req: Request): Promise<Response> {
  return guardedGet('banners', async () => {
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const pass = readSessionPass(req, cfg.secret, Math.floor(Date.now() / 1000));
    if (!pass) return fail(STATUS.DINER_ENDED, DINER_SENTENCES.DINER_ENDED);
    const over = bannersLimit({ cfg, pass });
    if (over) return over;
    const at = await withDinerPrincipal(cfg.orgId, (tx) => checkDinerParticipant(tx, { orgId: cfg.orgId, sessionId: pass.sessionId, participantId: pass.participantId, version: pass.version }));
    const banners = await loadDinerBanners({ orgId: cfg.orgId, storeId: at.storeId });
    return json(200, { ok: true, banners });
  });
}

async function guardedGet(route: 'banners' | 'feedback', run: () => Promise<Response>): Promise<Response> {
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
  logger[res.status >= 500 ? 'error' : 'info']({ route, status: res.status }, 'diner reply');
  return res;
}

/** The signed pass of this phone, or the one "ended" sentence. Same cookie check as every later diner call (T-721); the database re-checks the participant inside the domain call. */
function passOf(req: Request): { cfg: DinerConfig; caller: Caller; who: { orgId: string; sessionId: string; participantId: string } } | Response {
  const cfg = readDinerConfig();
  if (!cfg) return fail(503, COUNTER);
  const pass = readSessionPass(req, cfg.secret, Math.floor(Date.now() / 1000));
  if (!pass) return fail(STATUS.DINER_ENDED, DINER_SENTENCES.DINER_ENDED);
  return { cfg, caller: { cfg, pass }, who: { orgId: cfg.orgId, sessionId: pass.sessionId, participantId: pass.participantId } };
}

/** T-731 - `GET /api/diner/feedback`: has THIS phone already sent feedback for the visit (and what the thank-you offers). One header: never cached. */
export async function handleFeedbackState(req: Request): Promise<Response> {
  return guardedGet('feedback', async () => {
    const p = passOf(req);
    if (p instanceof Response) return p;
    const over = feedbackReadLimit(p.caller);
    if (over) return over;
    return json(200, { ok: true, state: await getDinerFeedbackState(p.who) });
  });
}

/**
 * T-731 - `POST /api/diner/feedback` { rating, suggestion?, name? }. The table and the phone come from the signed pass, never from the body; every rule (one per phone, the closed-table
 * window, the stars that alert or offer the Google link) is in packages/domain/src/diner/feedback.ts. A refusal is one plain sentence.
 */
export async function handleFeedbackSubmit(req: Request): Promise<Response> {
  return guarded('feedback', async () => {
    const p = passOf(req);
    if (p instanceof Response) return p;
    const over = feedbackSendLimit(p.caller);
    if (over) return over;
    const body = await readJsonObject(req);
    if (!body) return fail(400, DINER_SENTENCES.DINER_FEEDBACK_BAD);
    const outcome = await submitDinerFeedback(p.who, { rating: body.rating, suggestion: body.suggestion, name: body.name });
    return json(200, { ok: true, outcome });
  });
}
