import 'server-only';
import { lobbyRepo, withLobbyPrincipal } from '@shareat/db';
import {
  cancelMyBirthday,
  cancelMyClaim,
  cancelMyEntry,
  checkIn,
  getMyEntry,
  listMyClaims,
  lobbyClosedCode,
  LOBBY_POS_STALE_MINUTES,
  readMyBirthday,
  requestBirthday,
  submitClaim,
  type MyBirthdayView,
  type MyClaimView,
} from '@shareat/domain';
import { SETTINGS_LOBBY_RULES } from '@shareat/domain/field-rules';
import { newCookieValue, readCookie, setCookieHeader } from './cookie';
import { BodyTooLarge, fail, json, MAX_BODY_BYTES, readJsonObject, SENTENCES } from './http';
import { logFault, logMissingIp, logReply } from './log';
import { addressBucket, lobbyCheckInAttemptAllowed, lobbyDeviceAddressAllowed, lobbyDeviceAllowed, lobbyReadAllowed } from './rate-limit';
import { COOKIE_NEEDED_SENTENCE, COOKIE_NEEDED_STATUS, LOBBY_COOKIE_NEEDED, refusalReply } from './refusals';
import { clientIp, hmacHex, isUuid, readConfig, type LobbyConfig } from './secrets';

/**
 * T-455 S3 - the three diner routes as thin glue (S9a: every transaction runs as the NOLOGIN role `shareat_lobby`, migration 0225, never the org-wide role). Every rule (limits, ownership, expiry, hand-off once) lives in packages/domain/src/lobby;
 * this file only: reads the settings, reads the capped body, turns the cookie and ip into keyed hashes, finds the store by its public code,
 * runs the domain call in one org-scoped transaction, and maps a typed refusal to a status and its one plain sentence.
 *
 * The diner is identified ONLY by the cookie. No input names a code or an entry id.
 */

type Route = 'check-in' | 'me' | 'cancel' | 'store' | 'birthday' | 'birthday-cancel' | 'discount' | 'discount-cancel';
const MAX_STORE_CODE = 64;

const storeCodeOf = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= MAX_STORE_CODE ? v : null);

/** Runs a handler, answering a body that is too large as 413, a typed refusal as its status, and anything else as a logged, plain 500. */
async function guarded(route: Route, run: (noteEntry: (id: string) => void) => Promise<Response>): Promise<Response> {
  let res: Response;
  let entryId: string | undefined;
  try {
    res = await run((id) => {
      entryId = id;
    });
  } catch (err) {
    if (err instanceof BodyTooLarge) {
      res = fail(413, SENTENCES.tooLarge);
    } else {
      const refused = refusalReply(err);
      if (refused) {
        res = fail(refused.status, refused.error);
      } else {
        logFault(route, err);
        res = fail(500, SENTENCES.unexpected);
      }
    }
  }
  logReply(route, res.status, entryId);
  return res;
}

/** The device cookie's life: the ceiling of `entry_ttl_hours` (migration 0350 CHECK, the one place the range lives is SETTINGS_LOBBY_RULES), in seconds. */
const ttlCeilingHours = SETTINGS_LOBBY_RULES.entryTtlHours.max;
if (ttlCeilingHours === undefined) throw new Error('SETTINGS_LOBBY_RULES.entryTtlHours has no max');
const LOBBY_COOKIE_MAX_AGE_SECONDS = ttlCeilingHours * 60 * 60;

const notConfigured = (): Response => fail(503, SENTENCES.counter);

export async function handleCheckIn(req: Request): Promise<Response> {
  return guarded('check-in', async (noteEntry) => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const ip = clientIp(req);
    if (!ip) {
      logMissingIp('check-in');
      return notConfigured();
    }
    // T-757 (S-07): the brake before the lock. Every attempt counts per address bucket, before the cookie branch and before any database call.
    if (!lobbyCheckInAttemptAllowed(ip)) return fail(429, SENTENCES.counter);
    const body = await readJsonObject(req);
    if (!body || !isUuid(body.clientRequestId)) return fail(400, SENTENCES.badInput);

    const storeCode = storeCodeOf(body.storeCode);
    if (!storeCode) return fail(409, SENTENCES.counter);

    // T-491 / DEF-782: no cookie, no commit. A check-in is never written before the phone holds the cookie that will find it again; the reply
    // hands out a fresh cookie and the client retries the same request once. Nothing is written here.
    const cookie = readCookie(req);
    if (!cookie) {
      // T-741 S2: this branch is unauthenticated (limited per address by the attempt brake above, never by the database), so it stays database-free. The cookie lives for the CEILING of a store's wait limit;
      // the server expires entries by the store's own entry_ttl_hours, so a longer cookie only ever finds nothing.
      return json(
        COOKIE_NEEDED_STATUS,
        { ok: false, error: COOKIE_NEEDED_SENTENCE, code: LOBBY_COOKIE_NEEDED },
        { 'set-cookie': setCookieHeader(newCookieValue(), LOBBY_COOKIE_MAX_AGE_SECONDS) },
      );
    }

    const result = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode);
      if (!storeId) return null;
      return checkIn(tx, {
        orgId: cfg.orgId,
        storeId,
        deviceHash: hmacHex(cfg.secret, cookie),
        ipHash: hmacHex(cfg.secret, addressBucket(ip)), // T-757: an IPv6 address counts by its /64, like the limiters
        displayName: body.displayName as string,
        partySize: body.partySize as number,
        note: body.note as string | null | undefined,
        clientRequestId: body.clientRequestId as string,
        lines: body.lines,
      });
    });
    if (!result) return fail(409, SENTENCES.counter);

    noteEntry(result.entryId);
    return json(200, {
      ok: true,
      created: result.created,
      entry: { entryId: result.entryId, code: result.code, status: result.status, partiesAhead: result.partiesAhead },
    });
  });
}

/**
 * The cookie owner's key at one store, or the reply that stops the request. W-15 / C1: the cookie-owned routes are limited PER DEVICE (60 a minute), counted only
 * here, after a well-formed cookie and a store code are in hand, so an anonymous request never consumes a bucket. They are NOT limited per IP: diners on one store
 * Wi-Fi or carrier NAT share an address and the wait screen polls every 10 s.
 */
async function ownerKey(cfg: LobbyConfig, req: Request, storeCode: string | null): Promise<{ deviceHash: string } | { stop: Response }> {
  const cookie = readCookie(req);
  if (!cookie) return { stop: fail(401, SENTENCES.notFound) };
  if (!storeCode) return { stop: fail(404, SENTENCES.notFound) };
  // T-757 (S-08): a new cookie value is a new device bucket, so the address caps the total first (no address = not limited, as for the reads).
  if (!lobbyDeviceAddressAllowed(clientIp(req))) return { stop: fail(429, SENTENCES.counter) };
  const deviceHash = hmacHex(cfg.secret, cookie);
  if (!lobbyDeviceAllowed(deviceHash)) return { stop: fail(429, SENTENCES.counter) };
  return { deviceHash };
}

export async function handleMe(req: Request): Promise<Response> {
  return guarded('me', async (noteEntry) => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const storeCode = storeCodeOf(new URL(req.url).searchParams.get('s'));
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const view = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      return getMyEntry(tx, { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash });
    });
    if (!view) return fail(404, SENTENCES.notFound);

    noteEntry(view.entryId);
    return json(200, {
      ok: true,
      entry: {
        entryId: view.entryId,
        code: view.code,
        status: view.status,
        partiesAhead: view.partiesAhead,
        displayName: view.displayName,
        partySize: view.partySize,
        standLabel: view.standLabel,
        handoffUrl: view.handoffUrl,
      },
    });
  });
}

export async function handleCancel(req: Request): Promise<Response> {
  return guarded('cancel', async (noteEntry) => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const body = await readJsonObject(req);
    if (!body) return fail(400, SENTENCES.badInput);
    const storeCode = storeCodeOf(body.storeCode);
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const done = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      return cancelMyEntry(tx, { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash });
    });
    if (!done) return fail(404, SENTENCES.notFound);

    noteEntry(done.entryId);
    return json(200, { ok: true, entry: { entryId: done.entryId, status: done.status } });
  });
}

/** The diner's view of a birthday request: no request id, no entry id, no hash. The time is an ISO string. */
const birthdayView = (v: MyBirthdayView) => ({
  status: v.status,
  celebrantName: v.celebrantName,
  scheduledAt: v.scheduledAt ? v.scheduledAt.toISOString() : null,
  declineReason: v.declineReason,
});

/** POST /api/lobby/birthday - the owner of a live entry asks for the birthday song. T-455 S6a. The cookie is the only identity; the name never reaches a log. */
export async function handleBirthdayRequest(req: Request): Promise<Response> {
  return guarded('birthday', async () => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const body = await readJsonObject(req);
    if (!body) return fail(400, SENTENCES.badInput);
    const storeCode = storeCodeOf(body.storeCode);
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const made = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      const key = { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash };
      await requestBirthday(tx, key, { celebrantName: body.celebrantName as string | null | undefined });
      return readMyBirthday(tx, key);
    });
    if (!made) return fail(404, SENTENCES.notFound);
    return json(200, { ok: true, birthday: birthdayView(made) });
  });
}

/** GET /api/lobby/birthday?s=CODE - what became of my request. null = nothing asked yet; a cookie with no place in line at this store is 404. */
export async function handleBirthdayRead(req: Request): Promise<Response> {
  return guarded('birthday', async () => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const storeCode = storeCodeOf(new URL(req.url).searchParams.get('s'));
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const found = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return undefined;
      return { view: await readMyBirthday(tx, { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash }) };
    });
    if (!found) return fail(404, SENTENCES.notFound);
    return json(200, { ok: true, birthday: found.view ? birthdayView(found.view) : null });
  });
}

/** POST /api/lobby/birthday/cancel - the owner withdraws the request (requested or accepted only). */
export async function handleBirthdayCancel(req: Request): Promise<Response> {
  return guarded('birthday-cancel', async () => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const body = await readJsonObject(req);
    if (!body) return fail(400, SENTENCES.badInput);
    const storeCode = storeCodeOf(body.storeCode);
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const done = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      const key = { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash };
      await cancelMyBirthday(tx, key);
      return readMyBirthday(tx, key);
    });
    if (!done) return fail(404, SENTENCES.notFound);
    return json(200, { ok: true, birthday: birthdayView(done) });
  });
}

/**
 * The diner's view of her claims: kind, status, the ID masked to its last four, the cashier's reason, the OCR flag. NEVER the name or the full ID
 * number (4.6), no entry id, no hash. The claim id is returned because cancel needs it, and it only works for the cookie's own claim.
 */
const claimsView = (claims: readonly MyClaimView[]) =>
  claims.map((c) => ({ claimId: c.claimId, kind: c.kind, status: c.status, idMasked: c.idMasked, rejectReason: c.rejectReason, ocrAssisted: c.ocrAssisted }));

/**
 * POST /api/lobby/discount - the owner of a live entry claims the senior / PWD discount for one person. T-455 S7a. The cookie is the only identity.
 * The name and the ID number are read from the body, handed to the domain and never logged, echoed or returned.
 */
export async function handleClaimSubmit(req: Request): Promise<Response> {
  return guarded('discount', async () => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const body = await readJsonObject(req);
    if (!body) return fail(400, SENTENCES.badInput);
    const storeCode = storeCodeOf(body.storeCode);
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const claims = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      const key = { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash };
      await submitClaim(tx, key, {
        kind: body.kind as 'senior',
        holderName: body.holderName as string,
        idNumber: body.idNumber as string,
        ocrAssisted: body.ocrAssisted === true,
      });
      return listMyClaims(tx, key);
    });
    if (!claims) return fail(404, SENTENCES.notFound);
    return json(200, { ok: true, claims: claimsView(claims) });
  });
}

/** GET /api/lobby/discount?s=CODE - my claims ([] = nothing claimed yet); a cookie with no place in line at this store is 404. */
export async function handleClaimRead(req: Request): Promise<Response> {
  return guarded('discount', async () => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const storeCode = storeCodeOf(new URL(req.url).searchParams.get('s'));
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const claims = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      return listMyClaims(tx, { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash });
    });
    if (!claims) return fail(404, SENTENCES.notFound);
    return json(200, { ok: true, claims: claimsView(claims) });
  });
}

/** POST /api/lobby/discount/cancel - the owner withdraws one of her pending claims (it becomes expired). */
export async function handleClaimCancel(req: Request): Promise<Response> {
  return guarded('discount-cancel', async () => {
    const cfg = readConfig();
    if (!cfg) return notConfigured();
    const body = await readJsonObject(req);
    if (!body) return fail(400, SENTENCES.badInput);
    const storeCode = storeCodeOf(body.storeCode);
    const owner = await ownerKey(cfg, req, storeCode);
    if ('stop' in owner) return owner.stop;

    const claims = await withLobbyPrincipal(cfg.orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, cfg.orgId, storeCode!);
      if (!storeId) return null;
      const key = { orgId: cfg.orgId, storeId, deviceHash: owner.deviceHash };
      await cancelMyClaim(tx, key, body.claimId as string);
      return listMyClaims(tx, key);
    });
    if (!claims) return fail(404, SENTENCES.notFound);
    return json(200, { ok: true, claims: claimsView(claims) });
  });
}

/** The one reply for every store the diner cannot join: paused, switched off, POS unseen, no lobby row, unknown or missing code. Same keys as an open store. */
const closedStore = (): Response =>
  json(200, { ok: true, store: { storeName: '', accepting: false }, error: SENTENCES.counter });

/**
 * GET /api/lobby/store?s=CODE - what the lobby screen shows before check-in: the store's name and whether the line
 * is open. T-581: never a waiting count - the public must not read how busy a store is. Public and read-only: no cookie, no ip, no hash secret, no person data and no money. A closed store and an unknown code look the same.
 */
export async function handleStore(req: Request): Promise<Response> {
  return guarded('store', async () => {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return fail(413, SENTENCES.tooLarge);
    // T-455 S9a: 60 reads a minute per client address, counted in this process before any query runs. Over the limit: the same counter sentence.
    if (!lobbyReadAllowed(req)) return fail(429, SENTENCES.counter);

    const orgId = (process.env.LOBBY_ORG_ID ?? '').trim();
    const storeCode = storeCodeOf(new URL(req.url).searchParams.get('s'));
    if (!isUuid(orgId) || !storeCode) return closedStore();

    const view = await withLobbyPrincipal(orgId, async (tx) => {
      const storeId = await lobbyRepo.getStoreIdByCode(tx, orgId, storeCode);
      if (!storeId) return null;
      const sw = await lobbyRepo.getLobbyStore(tx, orgId, storeId, LOBBY_POS_STALE_MINUTES, false);
      if (lobbyClosedCode(sw) !== null) return null;
      const storeName = await lobbyRepo.getStoreName(tx, orgId, storeId);
      if (storeName === undefined) return null;
      return { storeName, partyMax: sw!.partyMax };
    });
    if (!view) return closedStore();
    return json(200, { ok: true, store: { storeName: view.storeName, accepting: true, partyMax: view.partyMax } });
  });
}
