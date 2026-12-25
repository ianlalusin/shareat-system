import 'server-only';
import { DINER_SENTENCES, DinerRefusal, LOYALTY_CONSENT, LOYALTY_SENTENCES, RefusalError, cancelRedemptionCode, changeMemberPassword, checkDinerParticipant, createRedemptionCode, linkCardByDiner, loadMemberCard, signInMember, signOutMember, signUpMember } from '@shareat/domain';
import { withDinerMemberPrincipal, withDinerPrincipal } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { randomBytes } from 'node:crypto';
import { BodyTooLarge, fail, json, readJsonObject, SENTENCES } from '../lobby/http';
import { addressBucket, createFixedWindowLimiter } from '../lobby/rate-limit';
import { clientIp, hmacHex, isUuid } from '../lobby/secrets';
import { memberClearCookie, memberSetCookie, readMemberPass, readSessionPass } from './cookies';
import { readDinerConfig, type DinerConfig } from './config';
import { COUNTER, STATUS } from './handlers';

/**
 * T-734 S3 - the loyalty MEMBER routes of the diner app (`/api/diner/member/*`) as thin glue. Every rule (the password, the lockout, the points, the hold, the one-card-per-table rule)
 * is in packages/domain/src/loyalty; this file only reads the capped body, turns the address into a keyed hash, runs the domain call as the NOLOGIN role `shareat_diner` inside
 * `withDinerMemberPrincipal` (migration 0336: the database itself limits every read and write to the signed-in member), and answers a refusal with its one plain sentence.
 * The member is identified by the signed `diner_member` cookie; the TABLE (and so the store) only ever comes from the signed table pass + the database check, never from the body.
 * No reply, log line or audit row carries a phone, a password or a code (the code is returned to its owner in the card only).
 */
type Route = 'consent' | 'sign-up' | 'sign-in' | 'sign-out' | 'card' | 'code' | 'code-cancel' | 'link' | 'password';

const SIGN_IN_FIRST = 'Please sign in to your card first.';
const JOIN_FIRST = 'Join your table first (Ordering page), then use your card here.';
const BAD = 'Please check what you typed and try again.';
const TOO_MANY_SIGNUPS = 'Too many new cards from this connection. Please try again in an hour, or ask your server.';

/** Sign-ups per client address: 10 an hour. In memory (one customer process), like the join limiter. Sign-in is limited by the domain, per phone AND per address, from Business rules. */
let signUps = createFixedWindowLimiter({ limit: 10, windowMs: 3_600_000, maxKeys: 20_000, now: Date.now });
export function resetSignUpLimiterForTests(now: () => number = Date.now): void {
  signUps = createFixedWindowLimiter({ limit: 10, windowMs: 3_600_000, maxKeys: 20_000, now });
}

/**
 * T-757 c (S-27, DEF-1073): a per-member limit on the routes that act for a signed-in member, per minute, keyed by a keyed hash of the member id read from the SIGNED cookie (never the
 * address: a restaurant shares one wifi address). Checked after the cookie is verified and before the body is read or any domain call. A call with no valid cookie is refused as before and is not counted.
 */
export const MEMBER_CARD_LIMIT = 60; // honest worst case ~16: the card page reloads every 10 s only while a code is showing (6 a minute) plus one reload after each button press; 60 is ~4x that
export const MEMBER_LINK_LIMIT = 10; // honest worst case ~2: one press of "use my card at this table", maybe a retry
export const MEMBER_CODE_LIMIT = 10; // honest worst case ~3: one press per reward, a few rewards tried in a minute
export const MEMBER_CODE_CANCEL_LIMIT = 10; // honest worst case ~3: one press per live code
export const MEMBER_PASSWORD_LIMIT = 5; // honest worst case ~2: one form, a typo and a retry
type MemberLimitName = 'card' | 'link' | 'code' | 'codeCancel' | 'password';
const memberKey = randomBytes(32).toString('hex');
function buildMemberLimiters(now: () => number): Record<MemberLimitName, ReturnType<typeof createFixedWindowLimiter>> {
  const mk = (limit: number) => createFixedWindowLimiter({ limit, windowMs: 60_000, maxKeys: 20_000, now });
  return { card: mk(MEMBER_CARD_LIMIT), link: mk(MEMBER_LINK_LIMIT), code: mk(MEMBER_CODE_LIMIT), codeCancel: mk(MEMBER_CODE_CANCEL_LIMIT), password: mk(MEMBER_PASSWORD_LIMIT) };
}
let memberLimiters = buildMemberLimiters(() => Date.now()); // a closure, so a test's clock moves it
export function resetMemberLimitersForTests(now: () => number = () => Date.now()): void {
  memberLimiters = buildMemberLimiters(now);
}
/** The 429 refusal when this member is over the limit of this route, else null. */
function memberOver(name: MemberLimitName, memberId: string): Response | null {
  return memberLimiters[name].hit(hmacHex(memberKey, `member:${memberId}`)) ? null : fail(429, DINER_SENTENCES.DINER_TOO_MANY);
}

function status(err: RefusalError): number {
  if (/sign in again/.test(err.message)) return 401;
  if (/sign-in paused/.test(err.message)) return 429;
  if (/set a new password first/.test(err.message)) return 403;
  if (/phone already|phone belongs|already has a card/.test(err.message)) return 409;
  return 409;
}

async function guarded(route: Route, run: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = await run();
  } catch (err) {
    if (err instanceof BodyTooLarge) res = fail(413, SENTENCES.tooLarge);
    else if (err instanceof RefusalError) {
      res = fail(status(err), err.userMessage);
      // A cookie from before a password reset / change (or of a deleted member) is dead: drop it so the app shows the sign-in screen.
      if (/sign in again/.test(err.message)) res.headers.append('set-cookie', memberClearCookie());
    }
    else if (err instanceof DinerRefusal) res = fail(STATUS[err.code], err.userMessage);
    else {
      logger.error({ route, errorName: err instanceof Error ? err.name : 'non-error' }, 'diner member unexpected failure');
      res = fail(500, COUNTER);
    }
  }
  logger[res.status >= 500 ? 'error' : 'info']({ route, status: res.status }, 'diner member reply');
  return res;
}

function withCookie(res: Response, cookie: string): Response {
  res.headers.append('set-cookie', cookie);
  return res;
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * The signed-in member of this request, or null (no cookie, a forged one, an expired one, one from before the cookie carried a password epoch). The epoch is only CLAIMED here; the
 * domain compares it with the member's sign-in secret in the same transaction as the work (requirePasswordSet / requireCurrentSession) and answers "Please sign in again." when
 * a manager's reset or the member's own change has started a newer one.
 */
function memberOf(req: Request, cfg: DinerConfig): { memberId: string; epoch: string } | null {
  const pass = readMemberPass(req, cfg.secret, Math.floor(Date.now() / 1000));
  return pass && isUuid(pass.memberId) ? { memberId: pass.memberId, epoch: pass.epoch } : null;
}

/** The table this phone joined, from the signed pass AND the database; null when there is none or it ended (the card still works without a table). */
async function tableOf(req: Request, cfg: DinerConfig): Promise<{ sessionId: string; storeId: string } | null> {
  const pass = readSessionPass(req, cfg.secret, Math.floor(Date.now() / 1000));
  if (!pass) return null;
  try {
    const at = await withDinerPrincipal(cfg.orgId, (tx) => checkDinerParticipant(tx, { orgId: cfg.orgId, sessionId: pass.sessionId, participantId: pass.participantId, version: pass.version }));
    return { sessionId: pass.sessionId, storeId: at.storeId };
  } catch (err) {
    if (err instanceof DinerRefusal) return null;
    throw err;
  }
}

/** `GET /api/diner/member/consent`: the privacy notice and its version, so the sign-up screen shows exactly the words the server will record. */
export async function handleMemberConsent(): Promise<Response> {
  return guarded('consent', async () => json(200, { ok: true, version: LOYALTY_CONSENT.version, text: LOYALTY_CONSENT.text }));
}

export async function handleMemberSignUp(req: Request): Promise<Response> {
  return guarded('sign-up', async () => {
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const ip = clientIp(req);
    if (!ip) return fail(503, COUNTER);
    const body = await readJsonObject(req);
    if (!body) return fail(400, BAD);
    const ipKey = hmacHex(cfg.secret, `loyalty-ip:${addressBucket(ip)}`);
    if (!signUps.hit(ipKey)) return fail(429, TOO_MANY_SIGNUPS);
    if (body.consent !== true) return fail(400, LOYALTY_SENTENCES.CONSENT);
    if (body.consentVersion !== LOYALTY_CONSENT.version) return fail(409, 'The privacy notice has changed. Please read it again, then tick the box.');
    const done = await withDinerMemberPrincipal(cfg.orgId, { mode: 'auth' }, (tx) =>
      signUpMember(tx, { orgId: cfg.orgId, ipHash: ipKey }, {
        phone: text(body.phone, 40), cardCode: text(body.cardCode, 40), name: text(body.name, 200), password: text(body.password, 200), email: text(body.email, 200), address: null,
        birthday: text(body.birthday, 10), consentAccepted: true, consentVersion: LOYALTY_CONSENT.version,
      }, { secret: cfg.secret }),
    );
    // T-758: a wrong card code is a RETURNED answer (its recorded try committed), shown like any other refusal.
    if (!done.ok) return fail(409, done.sentence);
    return withCookie(json(200, { ok: true }), memberSetCookie(done.memberId, done.epoch, cfg.secret, Math.floor(Date.now() / 1000)));
  });
}

export async function handleMemberSignIn(req: Request): Promise<Response> {
  return guarded('sign-in', async () => {
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const ip = clientIp(req);
    if (!ip) return fail(503, COUNTER);
    const body = await readJsonObject(req);
    if (!body) return fail(400, BAD);
    const ipKey = hmacHex(cfg.secret, `loyalty-ip:${addressBucket(ip)}`);
    const r = await withDinerMemberPrincipal(cfg.orgId, { mode: 'auth' }, (tx) => signInMember(tx, { orgId: cfg.orgId, ipHash: ipKey }, { phone: text(body.phone, 40), password: text(body.password, 200) }));
    if (!r.ok) return fail(401, r.sentence);
    return withCookie(json(200, { ok: true, mustChange: r.mustChange }), memberSetCookie(r.memberId, r.epoch, cfg.secret, Math.floor(Date.now() / 1000)));
  });
}

/**
 * T-760 S-15: clears the cookie AND, when the cookie is a current session, moves the member's login epoch so a copy of the cookie stops working. A missing, stale or forged cookie bumps nothing
 * and still gets the cleared cookie and a 200 (signing out never fails). Signing out on one phone signs the member out on all their phones.
 */
export async function handleMemberSignOut(req: Request): Promise<Response> {
  return guarded('sign-out', async () => {
    const cfg = readDinerConfig();
    const who = cfg ? memberOf(req, cfg) : null;
    if (cfg && who) {
      try {
        await withDinerMemberPrincipal(cfg.orgId, { memberId: who.memberId }, (tx) => signOutMember(tx, { orgId: cfg.orgId, memberId: who.memberId, epoch: who.epoch }));
      } catch (err) {
        logger.warn({ name: err instanceof Error ? err.name : 'error' }, 'diner: member sign-out could not end the session');
      }
    }
    return withCookie(json(200, { ok: true }), memberClearCookie());
  });
}

/** `GET /api/diner/member/card`: balance, held, history, live codes, and (when the phone has joined a table) the rewards of that table's store and the card's state on that table. */
export async function handleMemberCard(req: Request): Promise<Response> {
  return guarded('card', async () => {
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const who = memberOf(req, cfg);
    if (!who) return fail(401, SIGN_IN_FIRST);
    const { memberId, epoch } = who;
    const over = memberOver('card', memberId);
    if (over) return over;
    const at = await tableOf(req, cfg);
    try {
      const card = await withDinerMemberPrincipal(cfg.orgId, { memberId, ...(at ? { sessionId: at.sessionId } : {}) }, (tx) => loadMemberCard(tx, { orgId: cfg.orgId, memberId, epoch }, at));
      return json(200, { ok: true, card });
    } catch (err) {
      if (err instanceof RefusalError && /missing member/.test(err.message)) return withCookie(fail(401, SIGN_IN_FIRST), memberClearCookie());
      throw err;
    }
  });
}

/** Every member write: the member from the cookie, the table from the signed pass + the database. Both are required (the card is used AT a table). */
async function atTable(req: Request, limit: MemberLimitName, run: (a: { cfg: DinerConfig; memberId: string; epoch: string; table: { sessionId: string; storeId: string }; body: Record<string, unknown> }) => Promise<Response>): Promise<Response> {
  const cfg = readDinerConfig();
  if (!cfg) return fail(503, COUNTER);
  const who = memberOf(req, cfg);
  if (!who) return fail(401, SIGN_IN_FIRST);
  const over = memberOver(limit, who.memberId);
  if (over) return over;
  const body = (await readJsonObject(req)) ?? {};
  const table = await tableOf(req, cfg);
  if (!table) return fail(STATUS.DINER_ENDED, JOIN_FIRST);
  return run({ cfg, memberId: who.memberId, epoch: who.epoch, table, body });
}

/** "Use my card at this table". */
export async function handleMemberLink(req: Request): Promise<Response> {
  return guarded('link', () =>
    atTable(req, 'link', async ({ cfg, memberId, epoch, table }) => {
      await withDinerMemberPrincipal(cfg.orgId, { memberId, sessionId: table.sessionId }, (tx) => linkCardByDiner(tx, { orgId: cfg.orgId, memberId, epoch }, { storeId: table.storeId, sessionId: table.sessionId }));
      return json(200, { ok: true });
    }),
  );
}

/** "Get code": holds the points. The store is the table's store, never from the body. */
export async function handleMemberCode(req: Request): Promise<Response> {
  return guarded('code', () =>
    atTable(req, 'code', async ({ cfg, memberId, epoch, table, body }) => {
      if (!isUuid(body.rewardId)) return fail(400, BAD);
      const made = await withDinerMemberPrincipal(cfg.orgId, { memberId, sessionId: table.sessionId }, (tx) => createRedemptionCode(tx, { orgId: cfg.orgId, memberId, epoch }, { storeId: table.storeId, sessionId: table.sessionId, rewardId: body.rewardId as string }));
      return json(200, { ok: true, code: made.code, expiresAt: made.expiresAt.toISOString(), rewardName: made.rewardName, pointsCost: made.pointsCost, redemptionId: made.redemptionId });
    }),
  );
}

/** "Set a new password": the member signed in with a manager's temporary password and must choose their own before the card, the table link or a code will answer. The temporary password is typed again (a stolen cookie alone cannot do this), and the reply carries a NEW cookie: the old one is dead the moment the password changes. */
export async function handleMemberPassword(req: Request): Promise<Response> {
  return guarded('password', async () => {
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const who = memberOf(req, cfg);
    if (!who) return fail(401, SIGN_IN_FIRST);
    const { memberId, epoch } = who;
    const over = memberOver('password', memberId);
    if (over) return over;
    const body = await readJsonObject(req);
    if (!body || typeof body.newPassword !== 'string' || typeof body.currentPassword !== 'string') return fail(400, BAD);
    const changed = await withDinerMemberPrincipal(cfg.orgId, { memberId }, (tx) =>
      changeMemberPassword(tx, { orgId: cfg.orgId, memberId, epoch }, { currentPassword: text(body.currentPassword, 200), newPassword: text(body.newPassword, 200) }),
    );
    return withCookie(json(200, { ok: true }), memberSetCookie(memberId, changed.epoch, cfg.secret, Math.floor(Date.now() / 1000)));
  });
}

/** "Cancel code": the held points are free again. Needs the member only (a code can be cancelled after the table closed). */
export async function handleMemberCodeCancel(req: Request): Promise<Response> {
  return guarded('code-cancel', async () => {
    const cfg = readDinerConfig();
    if (!cfg) return fail(503, COUNTER);
    const who = memberOf(req, cfg);
    if (!who) return fail(401, SIGN_IN_FIRST);
    const { memberId, epoch } = who;
    const over = memberOver('codeCancel', memberId);
    if (over) return over;
    const body = await readJsonObject(req);
    if (!body || !isUuid(body.redemptionId)) return fail(400, BAD);
    await withDinerMemberPrincipal(cfg.orgId, { memberId }, (tx) => cancelRedemptionCode(tx, { orgId: cfg.orgId, memberId, epoch }, { redemptionId: body.redemptionId as string }));
    return json(200, { ok: true });
  });
}
