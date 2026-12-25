/**
 * signInWithPin · signInWithFirebase · resolveActor · signOut · endShift.
 * docs/tasks/138-identity-and-sessions.md, bible §7.1.
 *
 * ## ⭐ `resolveActor` is the point of the whole task
 *
 * §7.1, binding: *"Acting identity is read from that token, server-side. **No server action ever
 * accepts an actor identity as a parameter.**"* Everything above this line takes a token and
 * returns an `Actor`; nothing takes a `personId` and believes it.
 *
 * Until this existed, T-122's approve and T-123's verify gated on a person the browser named —
 * so *"the person who submits should not be the one who verifies"* was theatre. **This is what
 * makes those two controls real**, and neither module changes to benefit.
 */
import type { Tx } from '@shareat/db';
// `transaction` remains for endShift / credential supersede — NOT auth-door work: both take a
// person already resolved, and no caller passes null, so the fallback is unreached today.
import { clockTerminalsRepo, tabletLinkRequestsRepo, sessionsRepo, pinAttemptsRepo, accessRepo, employmentRepo, posTabletPairingsRepo, posV1Repo, posV2Repo, auditLogRepo, authzDenialCountsRepo, authTransaction, refuse, transaction, withOrgPrincipal } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { EASY_PIN_SENTENCE, PIN_DAY_MISS_CEILING, PIN_DAY_STOP_MINUTES, isEasyPin, pinDayBucketKey, staffNumberKey } from '@shareat/core/pin-rules';
import { IdWaitError, afterWrongPin, peekIdDay, resetIdOnSuccess, wrongPinError } from './pin-id-door';
import { can, type Actor } from './authorize';
import { AuthenticationError } from './errors';
import { accountNotActive } from './refusal-text';
import { tabletEmployeeIdToStaffCode } from './tablet-employee-id';
import {
  TABLET_LINK_APPROVE_SECONDS,
  TABLET_POS_OFF,
  deviceNoteFromUserAgent,
  newMatchCode,
  parseTabletLinkCode,
} from './tablet-link';
import {
  enqueueFirebaseSignedIn,
  enqueuePinPaused,
  enqueueApprovalPinCapped,
  enqueuePinStoppedForDay,
  enqueueSessionEnded,
  enqueueSigninRefused,
} from './security-events';
import {
  hashPin,
  hashesMatch,
  isValidPinFormat,
  newSessionToken,
  pinLookupHash,
  posTabletTokenHash,
  sessionTokenHash,
  verifyPin,
} from './credentials';

/** A terminal is shared and physical, so its session is short. Ian: it ends on a TTL **and** at
 *  shift end — the timer is for the terminal nobody signed out of. */
export const PIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** T-525 R4 clause 3: an offline POS event is believed only if its person signed in with a PIN on that tablet within this long before it happened (a week covers a long weekend without a server). */
export const POS_OFFLINE_SIGNIN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** T-525 R4 clause 4: how far a tablet's clock may differ from the server's before its events are refused; it caps a wrong or tampered clock that would pick the business day and the rate date. */
export const POS_DEVICE_CLOCK_SKEW_MS = 3 * 24 * 60 * 60 * 1000;
/** T-525 R4 clause 3: a tablet's clock a little behind the server's makes its event look older than the sign-in that made it; this slack absorbs that. */
export const POS_SIGNIN_CLOCK_SLACK_MS = 10 * 60 * 1000;
/** A browser session belongs to one person on one machine, so it can be longer. */
export const BROWSER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** ⚠️ Re-exported, not declared: it moved to the dependency-free `./errors` leaf so a unit test can
 *  import it without pulling `@shareat/db` through this file. Every existing importer is unchanged. */
export { AuthenticationError };

export interface SignInResult {
  /** ⚠️ Returned ONCE and never stored. Only its hash reaches the database. */
  token: string;
  sessionId: string;
  personId: string;
  expiresAt: Date;
}

// -------------------------------------------------------------------------------------
// Sign in
// -------------------------------------------------------------------------------------

/**
 * The shared-terminal path: a 6-digit PIN which, since T-302, identifies one person across every
 * branch of one organisation.
 *
 * ⚠️ **Every failure returns the SAME message.** "No such PIN", "wrong PIN" and "a real person who
 * does not work at this branch" are one sentence to the caller, because distinguishing them tells
 * an attacker which half to keep guessing. The distinction is worth having in a server log, and
 * nowhere else.
 *
 * ⭐ **Exactly one KDF compare runs on every path**, because the org-scoped lookup hash narrows to
 * at most one row first (T-138 invariant 5) — and because the no-row path burns one against
 * `DUMMY_SCRYPT_HASH` so the two cost the same. v1 iterates bcrypt over every candidate.
 */
/**
 * ⭐ T-303/T-304 — the throttle wraps the credential lookup; it does not share its connection.
 *
 * By the time a PIN is typed, layer 1 has already resolved the terminal's `orgId`/`storeId`
 * (`resolveTerminalIdentity`, below), so the throttle is an ORDINARY org-scoped table now —
 * checked and updated under a real `withOrgPrincipal(orgId, …)`, never the auth door. The auth
 * door stays scoped to exactly the four lookups row 194 named; folding an unrelated table's
 * reads and writes onto that same elevated connection would widen what it silently does, even
 * though nothing would fail the closed-caller-list guard by name.
 *
 * ⚠️ **Cost, said out loud rather than left to a profiler**: the throttle check is now a second
 * round trip on EVERY PIN submission, not once per sign-in — that is the price of keeping it off
 * the auth door, and it is cheap (one indexed read when not locked).
 *
 * When `tx` is already supplied (tests, or any future caller with its own open, principal'd
 * transaction) everything — throttle included — runs on that one transaction; the two-connection
 * split above only applies to the production, `tx === null` path.
 */
export async function signInWithPin(
  tx: Tx | null,
  input: { orgId: string; storeId: string; pin: string; deviceId?: string },
): Promise<SignInResult> {
  return runChargedPinLookup(
    tx,
    { orgId: input.orgId, bucket: { store: input.storeId }, ...(input.deviceId ? { deviceId: input.deviceId } : {}) },
    (lookupTx) => runPinSignIn(lookupTx, input),
  );
}

/**
 * ⭐ T-412 - the ONE charge / note / refuse / lookup / refund sequence, shared by `signInWithPin` and `verifyAdminApproval`
 * (`admin-approval.ts`), so a wrong approval PIN is a wrong PIN on exactly the budget a wrong sign-in PIN uses. Not exported
 * from the package index: an approval is not a sign-in and nothing outside `packages/auth` may drive this.
 *
 * `input.bucket` is a store (sign-in), the ORGANISATION's own (migration 0199) or, T-416, a PERSON (the signed-in actor
 * typing an administrator PIN; `opts` carry its cap and auto-lift). The store-scoped security events (pin paused / stopped)
 * are written only for a store bucket; a person's bucket writes `auth.approval_pin_capped` when it trips.
 *
 * With `tx === null` (production): the charge runs in its own principal'd transaction that COMMITS before the lookup starts
 * (T-395 R14 / DEF-626), so a miss survives the throw. With a `tx`, everything runs on it (tests, callers with their own
 * open principal'd transaction).
 */
export async function runChargedPinLookup<T>(
  tx: Tx | null,
  input: { orgId: string; bucket: pinAttemptsRepo.Bucket; deviceId?: string },
  lookup: (lookupTx: Tx) => Promise<T>,
  opts: { dailyMissBudget?: number; stopAutoReopenMinutes?: number | null; keepCounterOnSuccess?: boolean; dailyOnly?: boolean } = {},
): Promise<T> {
  const chargeInput = { orgId: input.orgId, bucket: input.bucket, deviceId: input.deviceId ?? null };
  if (tx) {
    const charge = await pinAttemptsRepo.chargeAttempt(tx, chargeInput, opts);
    await noteRefusedCharge(tx, charge, input);
    refuseIfCharged(charge, input.bucket);
    let result: T;
    try {
      result = await lookup(tx);
    } catch (err) {
      await notePauseStarted(tx, charge, input);
      throw err;
    }
    await pinAttemptsRepo.refundOnSuccess(tx, input.orgId, input.bucket, charge, { keepCounter: opts.keepCounterOnSuccess === true });
    return result;
  }

  // ⭐ T-395 R14 / DEF-626 - charge BEFORE the lookup, in its own principal'd transaction that
  // COMMITS before the lookup starts. The charge locks the store's throttle row, refuses if
  // stopped or paused, and otherwise writes the miss and the tier-1 increment, so attempts are
  // serialised before any scrypt runs and the guess bound is exact under a parallel burst.
  const charge = await withOrgPrincipal(input.orgId, (ptx) => pinAttemptsRepo.chargeAttempt(ptx, chargeInput, opts));
  noteRefusedCharge(null, charge, input);
  refuseIfCharged(charge, input.bucket);

  // ⭐ T-302 / B1 - **under a real principal, not the auth door.** The lookup moved off the auth door when T-304 made
  // `orgId` a parameter resolved BEFORE this runs. ⛔ And T-302 is what makes it necessary: the org prefix inside the HMAC is
  // the only thing keeping a PIN inside its organisation; under `withOrgPrincipal` the `person_credentials_via_person` RLS
  // policy refuses a foreign-org row independently of the hash (bible §15.11: no layer may be the only one).
  // On any failure nothing more is written: the charge already counted it.
  let result: T;
  try {
    result = await withOrgPrincipal(input.orgId, (trx) => lookup(trx));
  } catch (err) {
    notePauseStarted(null, charge, input);
    throw err;
  }
  await withOrgPrincipal(input.orgId, (ptx) => pinAttemptsRepo.refundOnSuccess(ptx, input.orgId, input.bucket, charge, { keepCounter: opts.keepCounterOnSuccess === true }));
  return result;
}

type ChargeOpts = { dailyMissBudget?: number; stopAutoReopenMinutes?: number | null; keepCounterOnSuccess?: boolean; dailyOnly?: boolean };

/**
 * T-761 - SEVERAL buckets charged for ONE lookup, outermost first (the Employee ID doors: the day key, the store's or terminal's key, the ID's own key).
 *
 * Why not nest `runChargedPinLookup` calls: each layer opens a lookup transaction and holds it idle while the next layer runs, so ONE sign-in kept three
 * connections checked out, plus one more for each charge. A few sign-ins at the same moment (or a pool of 4, as CI runs) starved the pool: no Postgres lock
 * to see, every connection held by an idle outer transaction waiting for the connection its own next step needs (t676, "three sign-ins at the same moment").
 *
 * With `tx === null` each bucket is charged in its own committed transaction, in order, then the lookup runs in ONE transaction, then the refunds run innermost first,
 * and a refusal or a failed lookup notes the pause for every bucket already charged, innermost first: what the nested form did, never more than one connection at a time.
 * With a `tx` it IS the nested form on that one transaction.
 */
export async function runChargedPinLookups<T>(
  tx: Tx | null,
  orgId: string,
  layers: readonly { bucket: pinAttemptsRepo.Bucket; opts?: ChargeOpts }[],
  lookup: (lookupTx: Tx) => Promise<T>,
): Promise<T> {
  if (tx) {
    const nest = (i: number): ((lookupTx: Tx) => Promise<T>) =>
      i === layers.length ? lookup : () => runChargedPinLookup(tx, { orgId, bucket: layers[i]!.bucket }, nest(i + 1), layers[i]!.opts);
    return nest(0)(tx);
  }
  const charged: { charge: Extract<AnyCharge, { refused: null }>; input: PinInput; opts: ChargeOpts }[] = [];
  let result: T;
  try {
    for (const layer of layers) {
      const opts = layer.opts ?? {};
      const input: PinInput = { orgId, bucket: layer.bucket };
      const charge = await withOrgPrincipal(orgId, (ptx) => pinAttemptsRepo.chargeAttempt(ptx, { orgId, bucket: layer.bucket, deviceId: null }, opts));
      noteRefusedCharge(null, charge, input);
      refuseIfCharged(charge, layer.bucket);
      charged.push({ charge, input, opts });
    }
    result = await withOrgPrincipal(orgId, lookup);
  } catch (err) {
    for (const c of [...charged].reverse()) notePauseStarted(null, c.charge, c.input);
    throw err;
  }
  for (const c of [...charged].reverse()) {
    await withOrgPrincipal(orgId, (ptx) => pinAttemptsRepo.refundOnSuccess(ptx, orgId, c.input.bucket, c.charge, { keepCounter: c.opts.keepCounterOnSuccess === true }));
  }
  return result;
}

/** T-395 R7: tier 2's sentence. Same text whoever types and whatever was typed (no enumeration);
 *  it names the way out, as T-303 §Q3 requires. */
const STOPPED_MESSAGE =
  'PIN sign-in is stopped at this store after too many wrong PINs today. A manager can reopen it: sign in with email and password, then open Staff.';

/** T-416: the ONE sentence for a capped person - no name, id, count or time. */
export const APPROVAL_PIN_CAPPED =
  'Too many wrong administrator PINs from your account today. An administrator can clear this on your user page, or try again tomorrow.';

type PinInput = { orgId: string; bucket: pinAttemptsRepo.Bucket; deviceId?: string };
// T-464: a per-Employee-ID bucket writes NO store-level pause/stop event - the store's own bucket (charged first) already does.
const storeOf = (input: PinInput): string | null =>
  'store' in input.bucket && !('staffCode' in input.bucket) ? input.bucket.store : null;
type AnyCharge = Awaited<ReturnType<typeof pinAttemptsRepo.chargeAttempt>>;

/**
 * T-402 S2 (A6): an event lives where its charge lives. With a caller transaction (`throttleTx`) the stop is written IN it,
 * so a rollback removes the charge and the event together; with `null` the charge already committed on its own, so the
 * event goes to the outbox. The attempt that TRIPPED the daily budget writes `auth.pin_stopped_for_day`; an already-stopped
 * store writes nothing more.
 */
function noteRefusedCharge(throttleTx: null, charge: AnyCharge, input: PinInput): void;
function noteRefusedCharge(throttleTx: Tx, charge: AnyCharge, input: PinInput): Promise<void>;
function noteRefusedCharge(throttleTx: Tx | null, charge: AnyCharge, input: PinInput): Promise<void> | void {
  if (!(charge.refused === 'stopped' && charge.newlyStopped)) return throttleTx ? Promise.resolve() : undefined;
  // T-416: the attempt that TRIPS a person's cap writes one org-level row about that person.
  if ('actor' in input.bucket) {
    const personId = input.bucket.actor;
    if (!throttleTx) return enqueueApprovalPinCapped(input.orgId, personId, input.deviceId ?? null);
    return auditLogRepo
      .appendSystem(throttleTx, input.orgId, {
        action: 'auth.approval_pin_capped',
        storeId: null,
        entityId: personId,
        before: null,
        after: { cap: pinAttemptsRepo.APPROVAL_DAILY_MISS_CAP },
        source: 'web',
        deviceId: input.deviceId ?? null,
      })
      .then(() => undefined);
  }
  // T-412: the organisation's own bucket has no store for a store-scoped event to be about.
  const storeId = storeOf(input);
  if (storeId === null) return throttleTx ? Promise.resolve() : undefined;
  if (!throttleTx) return enqueuePinStoppedForDay(input.orgId, storeId, input.deviceId ?? null);
  return auditLogRepo
    .appendSystem(throttleTx, input.orgId, {
      action: 'auth.pin_stopped_for_day',
      storeId,
      entityId: storeId,
      before: null,
      after: { storeId, dailyMissBudget: pinAttemptsRepo.DAILY_MISS_BUDGET },
      source: 'web',
      deviceId: input.deviceId ?? null,
    })
    .then(() => undefined);
}

/** As above for the tier-1 pause: the attempt that STARTED it, once it has failed. A paused terminal's refused attempts write nothing. */
function notePauseStarted(throttleTx: null, charge: AnyCharge, input: PinInput): void;
function notePauseStarted(throttleTx: Tx, charge: AnyCharge, input: PinInput): Promise<void>;
function notePauseStarted(throttleTx: Tx | null, charge: AnyCharge, input: PinInput): Promise<void> | void {
  const storeId = storeOf(input);
  if (!(charge.refused === null && charge.startedPause) || storeId === null) return throttleTx ? Promise.resolve() : undefined;
  if (!throttleTx) return enqueuePinPaused(input.orgId, storeId, input.deviceId ?? null);
  return auditLogRepo
    .appendSystem(throttleTx, input.orgId, {
      action: 'auth.pin_paused',
      storeId,
      entityId: storeId,
      before: null,
      after: {
        storeId,
        missThreshold: pinAttemptsRepo.MISS_THRESHOLD,
        windowSeconds: pinAttemptsRepo.MISS_WINDOW_SECONDS,
        cooldownSeconds: pinAttemptsRepo.LOCK_COOLDOWN_SECONDS,
      },
      source: 'web',
      deviceId: input.deviceId ?? null,
    })
    .then(() => undefined);
}

/** Narrows a `Charge` to the charged variant, throwing the refusal sentence otherwise. */
function refuseIfCharged(
  charge: Awaited<ReturnType<typeof pinAttemptsRepo.chargeAttempt>>,
  bucket: pinAttemptsRepo.Bucket,
): asserts charge is Extract<typeof charge, { refused: null }> {
  if (charge.refused === 'stopped') {
    throw new AuthenticationError('actor' in bucket ? APPROVAL_PIN_CAPPED : STOPPED_MESSAGE, { throttled: true });
  }
  if (charge.refused === 'locked') {
    // T-464: a paused Employee ID says so in its own sentence; it holds whether or not the code belongs to anyone.
    if ('staffCode' in bucket) throw new AuthenticationError(STAFF_CODE_PAUSED, { throttled: true });
    throw new AuthenticationError(cooldownMessage(charge.until!), { throttled: true }); // 'locked' always carries locked_until
  }
}

/** T-464: the ONE sentence for a paused Employee ID on a paired tablet - same for a real code and an unknown one (5 misses in 5 minutes). */
export const STAFF_CODE_PAUSED = 'Too many wrong PINs for this Employee ID. Wait 5 minutes.';

/** T-303 §Q3.B — names the clock time rather than a duration, so nobody has to do arithmetic
 *  two minutes into a five-minute wait. Says "terminal", never "device": the counter is per
 *  STORE, so every tablet at that branch is paused together (T-303 §Q3).
 *
 * ⛔ **`formatBusinessDateTime`, never a bare `toLocale*`** — `datetime.ts`'s own §12 landmine 7
 * warning, named for exactly this call: the server runs UTC, so a raw `toLocaleTimeString` would
 * tell a Manila cashier a time eight hours off her own clock — at a shift change, precisely the
 * moment this message exists for. */
function cooldownMessage(lockedUntil: Date): string {
  const clock = formatBusinessDateTime(lockedUntil, { timeStyle: 'short' });
  return `Too many wrong PINs. This terminal is paused until ${clock}. A manager can still sign in with their own email and password.`;
}

/** ⭐ T-302 — one flat sentence for EVERY failure, and it no longer says "for this store", because
 *  after T-302 a PIN is not scoped to one. Unknown PIN, wrong PIN and "real person who does not
 *  work here" are the same sentence to the caller; the distinction is worth having in a server log
 *  and nowhere else. ⛔ A distinguishable "valid, but not at this branch" would be a cross-store
 *  oracle telling anyone at any terminal whether six guessed digits are live somewhere in the
 *  business — precisely the disclosure `orgId:pin` exists to close. */
const BAD_PIN = 'Sign-in failed: that PIN is not valid.';

/**
 * ⛔ T-302 §"a constant-cost failure path". A fixed, well-formed scrypt hash of nothing, burned on
 * the no-row path so that "these six digits belong to nobody" costs the same as "they belong to
 * somebody". Without it the matched path pays one scrypt and the unmatched path pays none —
 * **measured on this machine: 2.4 µs vs 35.0 ms, a flat +35 ms**, far above network jitter and
 * trivially observable from a terminal. That is a timing oracle for *"these six digits belong to
 * someone in this organisation"*, and T-302 is what makes it reachable.
 *
 * ⚠️ **Random bytes, not the hash of any PIN.** It is never compared against a real secret and
 * must never match one; its only job is to cost one KDF. A literal rather than a computed value so
 * there is no async module initialisation and no startup cost.
 *
 * ⛔ **Exported ONLY so a test can assert it is well-formed, and that is not fussiness.**
 * `verifyPin` returns `false` from four places, and three of them return **before** reaching
 * `scrypt`: a value that is not `scrypt$salt$key`, or whose key is not `SCRYPT_KEY_BYTES` long,
 * is rejected by a string check costing nothing. So a single mistyped character here would delete
 * the constant-cost property **while leaving this file looking exactly as if it had it** — the
 * failure would be invisible in review, invisible in a green suite, and observable only as the
 * timing oracle coming back. `global-pin.test.ts` asserts the KDF is actually reached.
 */
export const DUMMY_SCRYPT_HASH =
  'scrypt$25a577ac8242ebd8bb04c51179e2cf6b$6ab9126744ad6ac63983a36311508d1bf72ca0c1db82e7028de01d7b181708d2fc8f9d751bbfb12c90d9b22090239ef85bbd7baff48c05463e68cfecb69f5601';

/** T-612: the sentence for a person whose account is pending or suspended; undefined for any other state (the caller keeps its flat sentence). Only reached after a CORRECT secret. */
async function accountRefusal(tx: Tx, personId: string): Promise<string | undefined> {
  const status = await accessRepo.accountStatusOf(tx, personId);
  return status === 'pending' || status === 'suspended' ? accountNotActive(status) : undefined;
}

async function runPinSignIn(
  tx: Tx,
  input: { orgId: string; storeId: string; pin: string; deviceId?: string },
): Promise<SignInResult> {
  if (!isValidPinFormat(input.pin)) {
    // Rejected before the KDF, so a malformed value never costs work — and so "0" and "000000"
    // can never be the same credential. ⚠️ Deliberately NOT constant-cost with the paths below:
    // "six digits or not" is public knowledge (`isValidPinFormat` is the rule), so the cheapness
    // here discloses nothing a reader of this file does not already have.
    throw new AuthenticationError(BAD_PIN);
  }

  // ⭐ T-302 — ORG-scoped, so the same six digits identify the same person at every branch.
  const credential = await sessionsRepo.findActiveCredentialByLookupHash(
    tx,
    pinLookupHash(input.orgId, input.pin),
  );

  // ⚠️ Both branches say the same thing. The shape of the check is deliberately flat.
  if (!credential || credential.kind !== 'pin' || !credential.secretHash) {
    await verifyPin(input.pin, DUMMY_SCRYPT_HASH);
    throw new AuthenticationError(BAD_PIN);
  }

  // ⛔ **Both of these run, always, whatever the first one answers** — that is the point, not an
  // oversight. Short-circuiting on `verified` would make "correct PIN, wrong branch" cost one more
  // indexed read than "wrong PIN", re-opening a smaller version of the oracle the dummy KDF above
  // closes. So the matched path is exactly one scrypt plus one indexed read on every outcome.
  //
  // ⚠️ **The residual, stated rather than waved at:** the matched path still pays one indexed read
  // the unmatched path does not — sub-millisecond against 35 ms of KDF, which is inside the noise
  // the dummy hash exists to hide behind. It is not closed, and closing it would mean querying
  // access rows for a person who does not exist.
  const verified = await verifyPin(input.pin, credential.secretHash);
  // ⭐ T-302 — replaces `credential.storeId !== input.storeId`. That check compared the store the
  // PIN was ISSUED at against the terminal's store; under org-scoped hashing those legitimately
  // differ every time a person works at a second branch, which is the entire feature. The correct
  // question is whether they work HERE — see `personMaySignInAtStore` for why it is employment OR
  // scope and not scope alone.
  //
  // ⚠️ `credential.storeId` survives on the row and still means something — **where this PIN was
  // last issued**, never where it works. Do not read it as the latter; nothing enforces that
  // reading any more.
  const allowed = await accessRepo.personMaySignInAtStore(tx, credential.personId, input.storeId);
  if (!verified || !allowed) {
    // T-612: a CORRECT PIN on an account that is waiting (pending) or paused (suspended) says so; every other refusal stays the flat sentence.
    if (verified && !allowed) throw new AuthenticationError((await accountRefusal(tx, credential.personId)) ?? BAD_PIN);
    throw new AuthenticationError(BAD_PIN);
  }

  const signedIn = await issue(tx, {
    personId: credential.personId,
    credentialId: credential.id,
    credentialKind: 'pin',
    storeId: input.storeId,
    deviceId: input.deviceId ?? null,
    ttlMs: PIN_SESSION_TTL_MS,
  });
  // T-402 S2: a success is written in the SAME transaction as the session (it rolls back with it). Individual PIN
  // misses are not copied into audit_log: `sign_in_attempts` already is that log.
  await auditLogRepo.append(tx, input.orgId, {
    actorPersonId: signedIn.personId,
    action: 'auth.pin_signin_succeeded',
    storeId: input.storeId,
    entityId: signedIn.personId,
    before: null,
    after: { sessionId: signedIn.sessionId, credentialKind: 'pin' },
    source: 'web',
    deviceId: input.deviceId ?? null,
  });
  return signedIn;
}

/**
 * The browser path. **The Firebase ID token is verified by the CALLER**, which then passes the
 * verified uid here — this module never takes an unverified assertion.
 *
 * ⚠️ An unknown uid fails rather than auto-provisioning a person. **A login is not an
 * introduction**: someone with a Firebase account but no person row has not been given access to
 * anything, and creating one silently would be exactly that.
 */
export async function signInWithFirebase(
  tx: Tx | null,
  input: { verifiedUid: string },
): Promise<SignInResult> {
  if (tx) {
    const signedIn = await runFirebaseSignIn(tx, input);
    await appendFirebaseSignIn(tx, signedIn.orgId, signedIn.result);
    return signedIn.result;
  }
  // DEF-288, as above. The success event goes to the outbox once the session has committed (A5): the auth door has no
  // org principal, so it cannot insert into the org-scoped audit_log, and the caller must never wait on or fail for it.
  const signedIn = await authTransaction((trx) => runFirebaseSignIn(trx, input));
  enqueueFirebaseSignedIn(signedIn.orgId, signedIn.result);
  return signedIn.result;
}

async function appendFirebaseSignIn(tx: Tx, orgId: string, result: SignInResult): Promise<void> {
  await auditLogRepo.append(tx, orgId, {
    actorPersonId: result.personId,
    action: 'auth.signin_succeeded',
    storeId: null,
    entityId: result.personId,
    before: null,
    after: { sessionId: result.sessionId, credentialKind: 'firebase' },
    source: 'web',
  });
}

const NOT_LINKED = 'Sign-in failed: this account is not linked to a person in this system.';
const NO_ACCESS = 'Sign-in failed: this account no longer has access. Ask an admin if this is wrong.';
const PIN_ONLY = 'Sign-in failed: staff sign in with their PIN. Ask an admin if this is wrong.';

async function runFirebaseSignIn(tx: Tx, input: { verifiedUid: string }): Promise<{ result: SignInResult; orgId: string }> {
  const credential = await sessionsRepo.findActiveCredentialByExternalId(tx, input.verifiedUid);
  if (!credential) {
    // T-407 R3: failure path only. A credential that WAS linked and has been revoked is a refusal worth recording under
    // its person's org; a uid that never belonged to anyone has no org, so it stays one logger line.
    const revoked = await sessionsRepo.findLatestRevokedCredentialByExternalId(tx, input.verifiedUid);
    if (revoked) {
      enqueueSigninRefused(revoked.personOrgId, revoked.personId, 'credential_revoked');
      throw new AuthenticationError(NOT_LINKED);
    }
    // T-402 R11 / Invariant 16: an identifier that belongs to no account has no org to file an event under (a row
    // with a null org would be an unauthenticated write amplifier), so it is one logger line and nothing in audit_log.
    logger.warn({ event: 'signin.unknown_identifier' }, 'signin.unknown_identifier');
    throw new AuthenticationError(NOT_LINKED);
  }
  if (credential.kind !== 'firebase') {
    enqueueSigninRefused(credential.personOrgId, credential.personId, 'not_a_firebase_credential');
    throw new AuthenticationError(NOT_LINKED);
  }
  // ⛔⛔ T-304 invariant 8 — FULL STOP, not "only when called from the admin form."
  // `signInWithFirebase` is reused for BOTH the admin email form and (before this check existed)
  // would have been reusable for a terminal's shared credential. A refusal that depended on which
  // caller invoked this function would be one convention away from being bypassed — the exact
  // hazard the spec names: a store's shared password, typed into the ordinary admin form, must
  // never yield a session. The SAME flat sentence as an unlinked account — this is not a new,
  // distinguishing message, because "you used the wrong form" is not information layer 2 needs to
  // withhold, but neither does it need advertising that terminal credentials exist at all.
  if (credential.personKind === 'terminal') {
    enqueueSigninRefused(credential.personOrgId, credential.personId, 'terminal_credential');
    throw new AuthenticationError(NOT_LINKED);
  }
  // ⭐ T-407 R1/R3 (DEF-649): a person who no longer works for us does not get a session. The uid is Firebase-verified,
  // so the caller is talking about themselves and the sentence is not an oracle.
  if (!(await accessRepo.personMaySignInToOrg(tx, credential.personId, credential.personOrgId))) {
    enqueueSigninRefused(credential.personOrgId, credential.personId, 'employment_ended');
    throw new AuthenticationError((await accountRefusal(tx, credential.personId)) ?? NO_ACCESS);
  }
  // T-438 N8 (row 361): email sign-in is for manager / admin / super_admin; everyone else signs in by PIN. After the employment check (A7).
  if (!(await accessRepo.personMayUseEmailSignIn(tx, credential.personId, credential.personOrgId))) {
    enqueueSigninRefused(credential.personOrgId, credential.personId, 'pin_only_role');
    throw new AuthenticationError(PIN_ONLY);
  }
  const result = await issue(tx, {
    personId: credential.personId,
    credentialId: credential.id,
    credentialKind: 'firebase',
    storeId: null,
    deviceId: null,
    ttlMs: BROWSER_SESSION_TTL_MS,
  });
  return { result, orgId: credential.personOrgId };
}

/** T-304 §Q1 — layer 1's own flat sentence. Distinct from `NOT_LINKED`: this box is never shown
 *  to a person signing in as themselves, so there is no "wrong form" ambiguity to preserve, and
 *  a store's own name in the message would cost nothing an attacker could not already see on the
 *  sign-in screen (T-304 §Q2's store-listing removal did not make the store's EXISTENCE secret,
 *  only the pre-auth database read that used to prove it). */
const NOT_A_TERMINAL = 'Sign-in failed: this account is not registered as a store terminal.';

export interface TerminalIdentity {
  readonly orgId: string;
  readonly storeId: string;
  /** The terminal's own `persons.id` (option (a)) — stable across Firebase token refreshes, one
   *  per shared credential. Used as `sessions.device_id` when layer 2 issues the real session,
   *  and as `endAllForDevice`'s key for the lost-tablet runbook. */
  readonly deviceId: string;
}

/**
 * ⭐ T-304 layer 1 — resolves a verified Firebase uid to the store terminal it belongs to, or
 * refuses. Mints **no session** (invariant 2): a terminal has not identified a person yet, and a
 * `sessions` row asserts exactly that.
 *
 * ⛔ **Re-resolved on every PIN submission, not cached across the two steps** — orchestrator's
 * carrier ruling, 2026-09-13. A signed cookie asserting "I am the terminal at store X" would keep
 * working after the credential behind it was revoked, which breaks the lost-tablet runbook (its
 * step 2 is "unlink the terminal credential → no future layer-1 sign-in resolves"). Re-checking
 * here on every attempt is what makes that true — see `endAllForDevice` for the other half (the
 * session already live on a stolen tablet, which unlinking alone does not touch).
 *
 * Reuses `findActiveCredentialByExternalId` — the door's existing lookup #2 — rather than adding
 * a caller: the four-lookup auth door gains no fifth entry.
 */
export async function resolveTerminalIdentity(tx: Tx | null, verifiedUid: string): Promise<TerminalIdentity> {
  const run = async (trx: Tx): Promise<TerminalIdentity> => {
    const credential = await sessionsRepo.findActiveCredentialByExternalId(trx, verifiedUid);
    if (!credential || credential.kind !== 'firebase' || credential.personKind !== 'terminal') {
      throw new AuthenticationError(NOT_A_TERMINAL);
    }
    if (!credential.storeId) {
      // Unreachable by construction if `provision-terminal` is the only writer — checked anyway,
      // the same discipline `runPinSignIn`'s "should be unreachable" store check already follows.
      throw new AuthenticationError(NOT_A_TERMINAL);
    }
    return { orgId: credential.personOrgId, storeId: credential.storeId, deviceId: credential.personId };
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

// -------------------------------------------------------------------------------------
// T-464 - the paired POS tablet: Employee ID + PIN
// -------------------------------------------------------------------------------------

export interface PosTabletIdentity {
  readonly pairingId: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly label: string;
  /** T-755 S1: when this pairing was made (the database's clock). The carry-over rule reads it. */
  readonly pairedAt: Date;
  /** T-766 S1: the POS switch. Every POS caller refuses a tablet whose switch is off; only the link poll and (S2) the clock-token route ignore it. */
  readonly posEnabled: boolean;
}

/** What the cookie holds: 32 random bytes as base64url. Anything of another shape cannot be a pairing and never reaches the database. */
const TABLET_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * ⭐ T-464 / bible row 382 - the pre-sign-in lookup: a pairing cookie's token -> the live pairing it names, or null.
 *
 * This is the ONE lookup the paired tablet adds to `authTransaction`'s closed list: it must run before anyone knows the org, and it reads a
 * single table (`pos_tablet_pairings`) through `findLiveByTokenHash`, which selects five columns. Unknown token, revoked pairing and a
 * pairing unused for 30 days are all `null`. It mints nothing and writes nothing: `last_used_at` is stamped later, under the org principal.
 * Re-resolved on EVERY submit (a revoke takes effect on the very next attempt), exactly as `resolveTerminalIdentity` is.
 */
export async function resolvePosTablet(tx: Tx | null, token: string | null | undefined): Promise<PosTabletIdentity | null> {
  if (!token || !TABLET_TOKEN_SHAPE.test(token)) return null;
  const run = async (trx: Tx): Promise<PosTabletIdentity | null> => {
    const p = await posTabletPairingsRepo.findLiveByTokenHash(trx, posTabletTokenHash(token));
    return p ? { pairingId: p.id, orgId: p.orgId, storeId: p.storeId, label: p.label, pairedAt: p.pairedAt, posEnabled: p.posEnabled } : null;
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

/**
 * T-659 S2 - a clock tablet's org, before the org is known. The face clock's "who is this" route has verified the tablet's Firebase token (deviceId + storeId claims) and needs
 * the organisation to open its principal; taking it from the request would be a client-supplied org, which the build refuses. ONE read of `clock_terminals` by id and store, live
 * rows only (a revoked terminal, an unknown id or another store's id reads as null). Reads and writes nothing else. The auth door's closed list gains this lookup (reported to BOSS:
 * the alternative is an `orgId` claim minted into every terminal token, which the terminals already in the field do not carry).
 */
export async function resolveClockTerminal(tx: Tx | null, input: { deviceId: string; storeId: string }): Promise<{ orgId: string } | null> {
  const run = async (trx: Tx): Promise<{ orgId: string } | null> => (await clockTerminalsRepo.findLiveOrg(trx, input.deviceId, input.storeId)) ?? null;
  if (tx) return run(tx);
  return authTransaction(run);
}

/** Why a tablet cookie no longer works (T-667 S2). `replaced` = another tablet or browser took its place; `removed` = a manager removed it; `unused` = 30 days idle. */
export type PosTabletDeadReason = 'replaced' | 'removed' | 'unused';

export type PosTabletState =
  | { readonly kind: 'live'; readonly pairing: PosTabletIdentity }
  /** ⛔ A dead tablet carries its label and reason ONLY - no org, store or pairing id ever leaves this function for a dead row. */
  | { readonly kind: 'dead'; readonly dead: PosTabletDeadReason; readonly label: string };

/** Revoke reasons written by `pos-tablet.ts` that mean "something took this tablet's place"; any other revoke is a manager removing it. */
function deadReasonOf(revokeReason: string | null): PosTabletDeadReason {
  if (revokeReason === null) return 'unused'; // not revoked, so only the 30-day idle rule can have killed it
  return revokeReason.startsWith('replaced') || revokeReason.startsWith('this browser was paired') ? 'replaced' : 'removed';
}

/**
 * T-676 R5 - "Signed in on Tablet 2 instead.": the tablet (identified by its LIVE pairing, resolved from the cookie) was signed out because another tablet signed in.
 * Reads the tablet's own newest sign-in only; a session older than the 12-hour sign-in life is not news any more. Under the pairing's own org principal.
 */
export async function supersededNoticeForTablet(pairing: PosTabletIdentity): Promise<{ byTablet: string | null } | null> {
  const notice = await withOrgPrincipal(pairing.orgId, (tx) => sessionsRepo.supersededNoticeForPairing(tx, pairing.pairingId, PIN_SESSION_TTL_MS / 3_600_000));
  return notice ?? null;
}

/**
 * ⭐ T-667 S2 / bible row 382 - the sign-in screen's pre-sign-in lookup: a tablet cookie's token -> live | dead (with why) | null.
 * Same file, same table and same auth door as `resolvePosTablet` (one extra read by digest, no live filter), so the door's closed caller list
 * is unchanged. Unknown or malformed token -> null. Writes nothing. The cookie is NEVER cleared because of what this returns: a dead cookie is
 * harmless and tablet set-up overwrites it.
 */
export async function resolvePosTabletState(tx: Tx | null, token: string | null | undefined): Promise<PosTabletState | null> {
  if (!token || !TABLET_TOKEN_SHAPE.test(token)) return null;
  const run = async (trx: Tx): Promise<PosTabletState | null> => {
    const p = await posTabletPairingsRepo.findByTokenHash(trx, posTabletTokenHash(token));
    if (!p) return null;
    if (p.live) return { kind: 'live', pairing: { pairingId: p.id, orgId: p.orgId, storeId: p.storeId, label: p.label, pairedAt: p.pairedAt, posEnabled: p.posEnabled } };
    return { kind: 'dead', dead: deadReasonOf(p.revokeReason), label: p.label };
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

// -------------------------------------------------------------------------------------
// T-766 S1 - linking a tablet by QR: the CLAIM and the POLL, the two lookups that run with no session
// -------------------------------------------------------------------------------------

export type TabletLinkClaim =
  /** `deviceToken` is the tablet's NEW cookie secret (set once, never stored); null when this same tablet claimed the same code again (nothing changes). */
  | { readonly kind: 'claimed'; readonly deviceToken: string | null; readonly matchCode: string }
  /** Another device claimed this code first: the request is now contested and the manager must make a new one. */
  | { readonly kind: 'used' }
  /** Malformed, unknown, expired, already decided or a wrong secret: one flat answer. */
  | { readonly kind: 'invalid' };

/**
 * ⭐ T-766 S1 - a tablet presents the string it scanned. The code is the only proof (no session, no org), so this is on the auth door's closed list - the claim and `resolveTabletLinkStatus`
 * are the two lookups T-766 adds, both reading `tablet_link_requests` by the keyed hash of a secret the caller holds (QR secret / its own cookie). They write nothing but the claim itself
 * (first claim wins, one atomic UPDATE) and the contested mark. The caller (a server action) has ALREADY applied the per-IP limit; the SHAPE check is here and first, before any database read.
 *
 * On a win: the server makes the tablet's own 32-byte secret (stored only as its keyed hash, the same helper as today's tablet cookie) and a random 4-digit match code, and returns the secret once
 * for the caller to set as the tablet cookie. No pairing row exists yet, so that cookie opens nothing until a manager approves.
 */
export async function claimTabletLink(
  tx: Tx | null,
  input: { scanned: unknown; userAgent: string | null; currentCookie: string | null | undefined },
): Promise<TabletLinkClaim> {
  const parsed = parseTabletLinkCode(input.scanned);
  if (!parsed) return { kind: 'invalid' };
  const run = async (trx: Tx): Promise<TabletLinkClaim> => {
    // The SAME tablet sending the same code twice (a double tap) is not a second device: it hears the same answer.
    if (input.currentCookie && TABLET_TOKEN_SHAPE.test(input.currentCookie)) {
      const mine = await tabletLinkRequestsRepo.findByDeviceDigest(trx, posTabletTokenHash(input.currentCookie), TABLET_LINK_APPROVE_SECONDS);
      if (mine && mine.id === parsed.requestId && mine.decision === null && !mine.contested) return { kind: 'claimed', deviceToken: null, matchCode: mine.matchCode };
    }
    const codeDigest = posTabletTokenHash(parsed.secret);
    const deviceToken = newSessionToken();
    const won = await tabletLinkRequestsRepo.claim(trx, {
      id: parsed.requestId,
      codeDigest,
      deviceDigest: posTabletTokenHash(deviceToken),
      matchCode: newMatchCode(),
      deviceNote: deviceNoteFromUserAgent(input.userAgent),
    });
    if (won) {
      const mine = await tabletLinkRequestsRepo.findByDeviceDigest(trx, posTabletTokenHash(deviceToken), TABLET_LINK_APPROVE_SECONDS);
      return { kind: 'claimed', deviceToken, matchCode: mine!.matchCode }; // ! is safe: the row was just claimed with this very digest
    }
    const contested = await tabletLinkRequestsRepo.markContested(trx, { id: parsed.requestId, codeDigest });
    if (contested) {
      if (contested.fresh) await auditLogRepo.appendSystem(trx, contested.orgId, {
        action: 'tablet_link.contested',
        storeId: contested.storeId,
        entityId: parsed.requestId,
        before: null,
        after: { requestId: parsed.requestId },
        source: 'web',
      });
      return { kind: 'used' };
    }
    return { kind: 'invalid' };
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

export type TabletLinkStatus =
  /** Claimed, undecided, not contested, inside the approve window. The match code is shown on THIS tablet. */
  | { readonly state: 'waiting'; readonly matchCode: string }
  | { readonly state: 'approved' }
  /** Declined, cancelled, contested or timed out: the tablet clears its cookie and says so in one sentence. */
  | { readonly state: 'declined' };

/**
 * ⭐ T-766 S1 - what this tablet's own cookie is waiting for, or null when the cookie names no link request (an ordinary paired tablet's cookie, a forged one, none). Cookie-authenticated,
 * read-only, never counted against the claim limit, returns only waiting / approved / declined. The cookie is the same one a paired tablet holds: before approval no pairing row has its
 * digest, so `resolvePosTablet` returns null for it (a test pins that).
 */
export async function resolveTabletLinkStatus(tx: Tx | null, cookie: string | null | undefined): Promise<TabletLinkStatus | null> {
  if (!cookie || !TABLET_TOKEN_SHAPE.test(cookie)) return null;
  const run = async (trx: Tx): Promise<TabletLinkStatus | null> => {
    const r = await tabletLinkRequestsRepo.findByDeviceDigest(trx, posTabletTokenHash(cookie), TABLET_LINK_APPROVE_SECONDS);
    if (!r) return null;
    if (r.decision === 'approved') return { state: 'approved' };
    if (r.decision !== null || r.contested || !r.approveWindowOpen) return { state: 'declined' };
    return { state: 'waiting', matchCode: r.matchCode };
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

/** One flat sentence for every Employee ID + PIN failure: wrong PIN, unknown code, a code with no PIN, a malformed entry, a person who may not sign in here. */
export const BAD_ID_OR_PIN = 'Sign-in failed: that Employee ID and PIN do not match.';

/**
 * ⭐ T-464 - sign in on a PAIRED tablet with Employee ID + PIN.
 *
 * `staffCode` is what was TYPED (1-3 digits); the server expands it (`7` -> `SE-007`) and refuses anything else before any charge.
 * The pairing (`pairingId`, `orgId`, `storeId`) comes from `resolvePosTablet` on the httpOnly cookie, never from the form.
 *
 * Order (spec s4): 1. charge the STORE bucket (tiers 1 and 2, unchanged); 2. charge the Employee ID bucket (5 misses in 5 minutes pause
 * THAT ID; an unknown code pauses identically); 3. one scrypt verify on every path; 4. the existing T-302/T-407 checks; 5. a session
 * with `deviceId = pairing id`, and `last_used_at` stamped. Both charges commit before the lookup (production) so a miss survives the throw.
 */
export async function signInWithStaffCodeAndPin(
  tx: Tx | null,
  input: { orgId: string; storeId: string; pairingId: string; staffCode: string; pin: string },
  run: typeof runStaffCodeSignIn = runStaffCodeSignIn,
): Promise<SignInResult> {
  const code = tabletEmployeeIdToStaffCode(input.staffCode);
  // Public rules (1-3 digits, 6-digit PIN): refused before any charge, as `runPinSignIn` does for a malformed PIN.
  if (code === null || !isValidPinFormat(input.pin)) throw new AuthenticationError(BAD_ID_OR_PIN);
  // T-761 (1.6b): the claimed ID also spends the DAILY ceiling it shares with the clock's ID + PIN door (a count only, no pause of its own), so guesses at the same PIN cannot be split between the two doors.
  // Past it this refuses with the existing stopped sentence, before any PIN is checked.
  const number = staffNumberKey(code.slice(3));
  const dayKey = pinDayBucketKey(number);
  try {
    const result = await runChargedPinLookups(
      tx,
      input.orgId,
      [
        { bucket: { store: input.storeId, staffCode: dayKey }, opts: { dailyMissBudget: PIN_DAY_MISS_CEILING, stopAutoReopenMinutes: PIN_DAY_STOP_MINUTES, keepCounterOnSuccess: true, dailyOnly: true } },
        { bucket: { store: input.storeId } },
        { bucket: { store: input.storeId, staffCode: code } },
      ],
      (lookupTx) => run(lookupTx, { ...input, staffCode: code }),
    );
    // T-761 (C3): a correct ID + PIN resets THIS ID's own rows at this store (daily key, clock key, the till's key); the store's own bucket is never reset by anybody's success.
    await resetIdOnSuccess(tx, input.orgId, input.storeId, number);
    return result;
  } catch (err) {
    if (err instanceof AuthenticationError && err.throttled && !(err instanceof TillIdCeilingError) && !(err instanceof IdWaitError)) {
      // A refusal that came from the ID's own daily key says so in its own sentence (the stop, or the short wait); the store-wide stopped sentence stays for the store's bucket.
      const day = await peekIdDay(tx, input.orgId, input.storeId, number);
      if (day.stopped) throw new TillIdCeilingError(input.orgId, input.storeId, number);
      if (day.waiting) throw new IdWaitError();
    } else if (err instanceof AuthenticationError && !err.throttled && err.message === BAD_ID_OR_PIN) {
      // A wrong try that WAS checked: at the ceiling the ID is stopped now (the till's sentence, which wins over the per-ID pause that starts at the same count); below it, the tries left and the short wait.
      const r = await afterWrongPin(tx, input.orgId, input.storeId, number);
      if (r.stopped) throw new TillIdCeilingError(input.orgId, input.storeId, number, true);
      throw wrongPinError(BAD_ID_OR_PIN, r.triesLeft);
    }
    throw err;
  }
}

/** T-761 (C2): the till's sentence when ONE Employee ID is stopped for the day. It names what the person can do; the store-wide stopped sentence stays for the store's own bucket. */
export const TILL_ID_STOPPED = "Too many wrong PINs for that Employee ID today. A manager can clear it on that person's staff page.";

/**
 * T-761 (C2): the till refused because the claimed ID's daily ceiling is reached. It is a typed fact, not a side effect: packages/auth does not import packages/domain, so the caller
 * that wraps the till sign-in (`raiseItemOnTillCeiling` in the domain) reads `orgId`, `storeId` and `number` and raises the manager's item in its own transaction.
 */
export class TillIdCeilingError extends AuthenticationError {
  /** `checked`: this very try WAS checked and was wrong, and it reached the ceiling. */
  constructor(readonly orgId: string, readonly storeId: string, readonly number: string, readonly checked: boolean = false) {
    super(TILL_ID_STOPPED, { throttled: true });
    this.name = 'TillIdCeilingError';
  }
}

/** The flat refusal for a device with no live pairing: no cookie, a forged one, a revoked one, one unused for 30 days. Nothing is written. */
export const TABLET_NOT_PAIRED = 'This tablet is not set up for Employee ID sign-in. Use Manager sign-in, or ask a manager to pair it.';

/**
 * ⭐ T-464 - the whole tablet sign-in from the COOKIE value: resolves the pairing FIRST (every submit, so a revoke bites on the next
 * attempt), refuses flatly when there is none (no charge, no session, nothing written), else `signInWithStaffCodeAndPin` for the
 * pairing's own org and store. The form supplies only `staffCode` and `pin`; org, store and pairing come from the cookie's row.
 */
export async function signInOnPairedTablet(
  tx: Tx | null,
  input: { cookieToken: string | null | undefined; staffCode: string; pin: string },
): Promise<SignInResult & { pairing: PosTabletIdentity }> {
  const pairing = await resolvePosTablet(tx, input.cookieToken);
  if (!pairing) throw new AuthenticationError(TABLET_NOT_PAIRED);
  // ⭐ T-766 S1 (C1): the POS switch. Refused before any charge, session or write, like every other "this tablet may not" refusal here.
  if (!pairing.posEnabled) throw new AuthenticationError(TABLET_POS_OFF);
  const result = await signInWithStaffCodeAndPin(tx, {
    orgId: pairing.orgId,
    storeId: pairing.storeId,
    pairingId: pairing.pairingId,
    staffCode: input.staffCode,
    pin: input.pin,
  });
  return { ...result, pairing };
}

/** The person an Employee ID + PIN names at this store, or a refusal. One rule for the till and the stockroom phone. */
async function verifyStaffCodeAndPin(tx: Tx, input: { orgId: string; storeId: string; staffCode: string; pin: string }): Promise<{ personId: string; credentialId: string }> {
  // The LIVE employment at this store holding this number (read-only, no lock). Never throws on a non-standard stored code.
  const employment = await employmentRepo.findLiveEmploymentByStaffNumber(tx, input.orgId, input.storeId, input.staffCode.slice(3));
  const credential = employment
    ? (await sessionsRepo.listLiveForPerson(tx, employment.personId)).find((c) => c.kind === 'pin' && !!c.secretHash)
    : undefined;
  // ⭐ Exactly one scrypt on every path: a missing employment or a missing PIN burns the dummy hash, so all of them cost the same.
  const verified = await verifyPin(input.pin, credential?.secretHash ?? DUMMY_SCRYPT_HASH);
  const allowed = employment ? await accessRepo.personMaySignInAtStore(tx, employment.personId, input.storeId) : false;
  if (!employment || !credential || !verified || !allowed) {
    if (employment && credential && verified && !allowed) throw new AuthenticationError((await accountRefusal(tx, employment.personId)) ?? BAD_ID_OR_PIN);
    throw new AuthenticationError(BAD_ID_OR_PIN);
  }
  return { personId: employment.personId, credentialId: credential.id };
}

async function runStaffCodeSignIn(
  tx: Tx,
  input: { orgId: string; storeId: string; pairingId: string; staffCode: string; pin: string },
): Promise<SignInResult> {
  const who = await verifyStaffCodeAndPin(tx, input);
  // ⭐ T-676 - the store row lock FIRST (the same lock `pairPosTablet` takes, so the order store -> pairing never inverts), then the pairing is re-checked under ITS row lock,
  // then the sessions over the store's limit end (oldest first, 'superseded'), then the new one is issued: all in this one transaction, so two sign-ins at once queue on the lock
  // and cannot both stay. Never 'revoked': the R4 offline-sale check drops revoked sessions and would quarantine the displaced cashier's earlier offline sales.
  await posV1Repo.lockStoreForUpdate(tx, input.orgId, input.storeId);
  // ⛔ Re-checked under the pairing's row lock before the session exists: an un-pair that landed after `resolvePosTablet` refuses here.
  if (!(await posTabletPairingsRepo.touchLastUsed(tx, input.orgId, input.pairingId))) throw new AuthenticationError(TABLET_NOT_PAIRED);
  const limit = (await posV2Repo.getMaxCashierSessions(tx, input.orgId, input.storeId)) ?? 1;
  // ⭐ A tablet signing in AGAIN replaces its OWN sign-in: end this device's live PIN sessions first (a plain sign-out, no notice), then count only the OTHER tablets against limit - 1,
  // so a re-sign-in on Tablet 1 can never sign Tablet 2 out just because Tablet 1's own old session was counted.
  await sessionsRepo.endLivePinSessionsForDevice(tx, input.pairingId, 'signed_out');
  const others = await sessionsRepo.listLiveCashierSessionsForStore(tx, input.orgId, input.storeId);
  const evict = others.slice(0, Math.max(0, others.length + 1 - limit));

  const signedIn = await issue(tx, {
    personId: who.personId,
    credentialId: who.credentialId,
    credentialKind: 'pin',
    storeId: input.storeId,
    deviceId: input.pairingId,
    ttlMs: PIN_SESSION_TTL_MS,
  });
  // The evicted sessions end AFTER the new one exists so each records WHICH session superseded it (the only source of the "Signed in on Tablet X instead" line). Same transaction.
  for (const old of evict) await sessionsRepo.endSessionSupersededBy(tx, old.id, signedIn.sessionId);
  await auditLogRepo.append(tx, input.orgId, {
    actorPersonId: signedIn.personId,
    action: 'auth.pin_signin_succeeded',
    storeId: input.storeId,
    entityId: signedIn.personId,
    before: null,
    after: { sessionId: signedIn.sessionId, credentialKind: 'pin', via: 'pos_tablet' },
    source: 'web',
    deviceId: input.pairingId,
  });
  return signedIn;
}

// -------------------------------------------------------------------------------------
// T-785 S3 - the stockroom phone. Its session opens `/stockroom` and nothing else.
// -------------------------------------------------------------------------------------

/**
 * ⛔ The mark of a stockroom session: `sessions.device_id` is this + the pairing id. `resolveActor` refuses it, so it opens no other page or action whatever cookie carries it;
 * every rule that counts a tablet's sessions matches the bare pairing id, so it is never a cashier session either.
 */
export const STOCKROOM_DEVICE_PREFIX = 'stockroom:';
/** Minutes without a tap before the PIN is asked for again. */
export const STOCKROOM_IDLE_MINUTES = 5;
const STOCKROOM_MAX_HOURS = PIN_SESSION_TTL_MS / 3_600_000;

export const STOCKROOM_OFF = 'This phone is not a stockroom phone. Ask a manager.';
export const STOCKROOM_NOT_ALLOWED = 'You may not put goods in a room at this store.';

export interface StockroomPhone {
  readonly pairingId: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly label: string;
}

/** The linked phone this tablet cookie names, only while its Stockroom switch is on (auth door, one table, like `resolvePosTablet`). */
export async function resolveStockroomPhone(tx: Tx | null, token: string | null | undefined): Promise<StockroomPhone | null> {
  if (!token || !TABLET_TOKEN_SHAPE.test(token)) return null;
  const run = async (trx: Tx): Promise<StockroomPhone | null> => {
    const p = await posTabletPairingsRepo.findLiveStockroomByTokenHash(trx, posTabletTokenHash(token));
    return p ? { pairingId: p.id, orgId: p.orgId, storeId: p.storeId, label: p.label } : null;
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

/** Employee ID + PIN on a stockroom phone, with the till's lockout rules. The person needs `put_away_stock` at the phone's store. */
export async function signInOnStockroomPhone(
  tx: Tx | null,
  input: { cookieToken: string | null | undefined; staffCode: string; pin: string },
): Promise<SignInResult & { phone: StockroomPhone }> {
  const phone = await resolveStockroomPhone(tx, input.cookieToken);
  if (!phone) throw new AuthenticationError(STOCKROOM_OFF);
  const result = await signInWithStaffCodeAndPin(
    tx,
    { orgId: phone.orgId, storeId: phone.storeId, pairingId: phone.pairingId, staffCode: input.staffCode, pin: input.pin },
    runStockroomSignIn,
  );
  return { ...result, phone };
}

async function runStockroomSignIn(
  tx: Tx,
  input: { orgId: string; storeId: string; pairingId: string; staffCode: string; pin: string },
): Promise<SignInResult> {
  const who = await verifyStaffCodeAndPin(tx, input);
  if (!(await can(tx, { personId: who.personId, orgId: input.orgId }, 'put_away_stock', { storeId: input.storeId }))) throw new AuthenticationError(STOCKROOM_NOT_ALLOWED);
  await posV1Repo.lockStoreForUpdate(tx, input.orgId, input.storeId);
  // Re-checked under the pairing's row lock: a switch-off or removal that landed meanwhile refuses here.
  if (!(await posTabletPairingsRepo.touchLastUsedForStockroom(tx, input.orgId, input.pairingId))) throw new AuthenticationError(STOCKROOM_OFF);
  const deviceId = STOCKROOM_DEVICE_PREFIX + input.pairingId;
  await sessionsRepo.endLivePinSessionsForDevice(tx, deviceId, 'signed_out');
  const signedIn = await issue(tx, { ...who, credentialKind: 'pin', storeId: input.storeId, deviceId, ttlMs: STOCKROOM_IDLE_MINUTES * 60_000 });
  await sessionsRepo.slideExpiry(tx, signedIn.sessionId, STOCKROOM_IDLE_MINUTES, STOCKROOM_MAX_HOURS);
  await auditLogRepo.append(tx, input.orgId, {
    actorPersonId: signedIn.personId,
    action: 'auth.pin_signin_succeeded',
    storeId: input.storeId,
    entityId: signedIn.personId,
    before: null,
    after: { sessionId: signedIn.sessionId, credentialKind: 'pin', via: 'stockroom' },
    source: 'web',
    deviceId: input.pairingId,
  });
  return signedIn;
}

export interface StockroomSession {
  readonly actor: Actor;
  readonly sessionId: string;
  readonly storeId: string;
  readonly phone: StockroomPhone;
}

/** ⭐ The only door a stockroom session opens: its own token AND the cookie of the phone it was made on, the switch still on. Null otherwise. */
export async function resolveStockroomSession(
  tx: Tx | null,
  input: { sessionToken: string | null | undefined; pairingCookie: string | null | undefined },
): Promise<StockroomSession | null> {
  if (!input.sessionToken) return null;
  const run = async (trx: Tx): Promise<StockroomSession | null> => {
    const phone = await resolveStockroomPhone(trx, input.pairingCookie);
    if (!phone) return null;
    const live = await sessionsRepo.findLiveByTokenHash(trx, sessionTokenHash(input.sessionToken!));
    if (!live || live.orgId !== phone.orgId || live.deviceId !== STOCKROOM_DEVICE_PREFIX + phone.pairingId) return null;
    return { actor: { personId: live.personId, orgId: live.orgId }, sessionId: live.id, storeId: phone.storeId, phone };
  };
  if (tx) return run(tx);
  return authTransaction(run);
}

/** A tap on the phone: the idle limit starts again. False = the session is gone and the PIN is asked for. */
export async function touchStockroomSession(
  tx: Tx | null,
  input: { sessionToken: string | null | undefined; pairingCookie: string | null | undefined },
): Promise<boolean> {
  const session = await resolveStockroomSession(tx, input);
  if (!session) return false;
  const run = (trx: Tx) => sessionsRepo.slideExpiry(trx, session.sessionId, STOCKROOM_IDLE_MINUTES, STOCKROOM_MAX_HOURS);
  if (tx) return run(tx);
  return withOrgPrincipal(session.actor.orgId, run);
}

/** Ends the stockroom sessions of one phone (its switch went off, or it was removed). */
export async function endStockroomSessions(tx: Tx, input: { pairingId: string; actorPersonId: string; orgId: string }): Promise<{ ended: number }> {
  const ended = await sessionsRepo.endAllForDevice(tx, STOCKROOM_DEVICE_PREFIX + input.pairingId, 'revoked');
  if (ended > 0) {
    await auditLogRepo.append(tx, input.orgId, {
      actorPersonId: input.actorPersonId,
      action: 'session.ended_all',
      storeId: null,
      entityId: input.pairingId,
      before: null,
      after: { reason: 'revoked', deviceId: STOCKROOM_DEVICE_PREFIX + input.pairingId, ended },
      source: 'web',
    });
  }
  return { ended };
}

async function issue(
  tx: Tx,
  input: {
    personId: string;
    credentialId: string;
    credentialKind: 'pin' | 'firebase' | 'biometric';
    storeId: string | null;
    deviceId: string | null;
    ttlMs: number;
  },
): Promise<SignInResult> {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + input.ttlMs);
  const { id } = await sessionsRepo.insertSession(tx, {
    tokenHash: sessionTokenHash(token),
    personId: input.personId,
    credentialId: input.credentialId,
    credentialKind: input.credentialKind,
    storeId: input.storeId,
    deviceId: input.deviceId,
    expiresAt,
  });
  return { token, sessionId: id, personId: input.personId, expiresAt };
}

// -------------------------------------------------------------------------------------
// Resolve
// -------------------------------------------------------------------------------------

export interface ResolvedSession {
  actor: Actor;
  sessionId: string;
  credentialKind: 'pin' | 'firebase' | 'biometric';
  /** The store a TERMINAL session is bound to. Null for a browser session, which is not. */
  storeId: string | null;
  expiresAt: Date;
}

/**
 * ⭐ **Token in, `Actor` out. The only way an `Actor` is ever produced.**
 *
 * ⚠️ Throws rather than returning null, and the message says **re-authenticate** — ported from
 * v1's own hard-won position: *"a missing cookie now means re-authenticate, not 'trust me'."*
 * An expired session and an absent one are the same answer, because they need the same action.
 */
export async function resolveActor(tx: Tx | null, token: string): Promise<ResolvedSession> {
  if (tx) return runResolve(tx, token);
  // DEF-288. This one runs on EVERY authenticated request: without the auth door a tightened
  // role makes `findLiveByTokenHash` return zero rows and every request reports "Not signed in".
  return authTransaction((trx) => runResolve(trx, token));
}

const NO_SESSION = 'Not signed in, or the session has expired. Please sign in again.';

async function runResolve(tx: Tx, token: string): Promise<ResolvedSession> {
  if (!token || token.length < 16) throw new AuthenticationError(NO_SESSION);

  const hash = sessionTokenHash(token);
  const live = await sessionsRepo.findLiveByTokenHash(tx, hash);
  if (!live) throw new AuthenticationError(NO_SESSION);
  // T-785 S3: a stockroom phone's session opens /stockroom only (resolveStockroomSession), never anything that asks here.
  if (live.deviceId?.startsWith(STOCKROOM_DEVICE_PREFIX)) throw new AuthenticationError(NO_SESSION);

  // Belt and braces on top of the SQL predicate: the lookup already filtered on the DATABASE's
  // clock (never the app's — two servers with drifting clocks would otherwise disagree about
  // validity, and the one saying yes wins). This constant-time re-check guards the other half:
  // that the row we got back is for the token we asked about.
  if (!hashesMatch(hash, sessionTokenHash(token))) throw new AuthenticationError(NO_SESSION);

  return {
    actor: { personId: live.personId, orgId: live.orgId },
    sessionId: live.id,
    credentialKind: live.credentialKind,
    storeId: live.storeId,
    expiresAt: live.expiresAt,
  };
}

// -------------------------------------------------------------------------------------
// End
// -------------------------------------------------------------------------------------

/** The explicit half of Ian's "both". Idempotent — signing out twice is not an error. */
const UNRECORDABLE = 'That change could not be recorded in the activity log, so it was not made. Please tell the developers.';

type EndedSession = { id: string; personId: string; orgId: string; credentialKind: string };

export async function signOut(tx: Tx | null, token: string): Promise<void> {
  const run = async (trx: Tx): Promise<EndedSession | undefined> => {
    const live = await sessionsRepo.findLiveByTokenHash(trx, sessionTokenHash(token));
    // ⛔ "Already gone, or never was" — and until DEF-288 there was a THIRD meaning this
    // could not tell apart: PRESENT BUT INVISIBLE. Read without a principal, an existing live
    // session returns zero rows and no error, so this returned here, `ended_at` was never
    // written, and sign-out reported success having done nothing. The auth door is what keeps
    // those two cases two rather than three.
    if (!live) return undefined;
    await sessionsRepo.endSession(trx, live.id, 'signed_out');
    return live;
  };
  // T-402 S2: one `session.ended` when a live session was actually ended (a repeat or a junk token writes nothing).
  const record = (trx: Tx, live: EndedSession) =>
    auditLogRepo.append(trx, live.orgId, {
      actorPersonId: live.personId,
      action: 'session.ended',
      storeId: null,
      entityId: live.id,
      before: null,
      after: { reason: 'signed_out', credentialKind: live.credentialKind },
      source: 'web',
    });
  if (tx) {
    const live = await run(tx);
    if (live) await record(tx, live);
    return;
  }
  // DEF-288: reads the session by token hash, which is org-scoped via `persons` — same gap.
  const live = await authTransaction(run);
  if (live) enqueueSessionEnded(live.orgId, live);
}

/**
 * Ends every live session a person holds at a store — the shift handover.
 *
 * ⭐ **Why this exists separately from a TTL:** the timer catches a terminal nobody signed out of,
 * and this closes the session **the moment responsibility actually transfers** rather than up to
 * twelve hours later. Ian asked for both, and they fail differently, which is the argument.
 */
export async function endShift(
  tx: Tx | null,
  input: { personId: string; storeId: string },
): Promise<{ ended: number }> {
  const run = async (trx: Tx) => {
    const ended = await sessionsRepo.endAllForPerson(trx, input.personId, 'shift_end', input.storeId);
    if (ended > 0) {
      const orgId = await authzDenialCountsRepo.orgIdOfPerson(trx, input.personId);
      if (!orgId) throw refuse(UNRECORDABLE, UNRECORDABLE); // A4: an unrecorded change is refused, not skipped
      {
        // T-402 S2: one `session.ended` for the shift hand-over (not one per session, and never an ended_all).
        // The person is the entity id: `endAllForPerson` returns a count, not the session ids.
        await auditLogRepo.append(trx, orgId, {
          actorPersonId: input.personId,
          action: 'session.ended',
          storeId: null,
          entityId: input.personId,
          before: null,
          after: { reason: 'shift_end', atStoreId: input.storeId, ended },
          source: 'web',
        });
      }
    }
    return { ended };
  };
  if (tx) return run(tx);
  // T-407 S1 (DEF-650): no caller transaction -> resolve the org with one read at the auth door, then run under a real
  // org principal so RLS shows the sessions and the audit row shares the UPDATE's transaction.
  const orgId = await authTransaction((atx) => authzDenialCountsRepo.orgIdOfPerson(atx, input.personId));
  if (!orgId) return { ended: 0 };
  return withOrgPrincipal(orgId, run);
}

/**
 * ⭐ T-304 — the lost-tablet runbook's actual remote sign-out. Unlinking the terminal credential
 * (revoking its `person_credentials` row) only stops FUTURE layer-1 authentication —
 * `resolveTerminalIdentity` re-checks it on every PIN submission. It does nothing to a session
 * ALREADY live on the device, because that session belongs to whichever real person last entered
 * a PIN there, not to the terminal (the terminal holds no session at all — invariant 2). This is
 * the other half: end whatever is live on the device itself, `device_id` being the only column
 * that carries it.
 */
export async function endAllForDevice(
  tx: Tx | null,
  input: {
    deviceId: string;
    /** Who revoked it, when a person did (T-402 S2); omitted, the event has no actor. */
    actorPersonId?: string;
    /**
     * T-464: the org, when the caller already knows it. A POS tablet pairing's id is not a `persons` row, so `orgIdOfPerson(deviceId)` would
     * find nothing and refuse the audit; a caller holding a pairing passes its org here.
     */
    orgId?: string;
  },
): Promise<{ ended: number }> {
  const run = async (trx: Tx) => {
    const ended = await sessionsRepo.endAllForDevice(trx, input.deviceId, 'revoked');
    if (ended > 0) {
      const orgId = input.orgId ?? (await authzDenialCountsRepo.orgIdOfPerson(trx, input.deviceId));
      if (!orgId) throw refuse(UNRECORDABLE, UNRECORDABLE); // A4: an unrecorded change is refused, not skipped
      {
        // T-402 S2: one `session.ended_all` for the call (high), not one row per session.
        const after = { reason: 'revoked', deviceId: input.deviceId, ended };
        if (input.actorPersonId) {
          await auditLogRepo.append(trx, orgId, {
            actorPersonId: input.actorPersonId,
            action: 'session.ended_all',
            storeId: null,
            entityId: input.deviceId,
            before: null,
            after,
            source: 'web',
          });
        } else {
          await auditLogRepo.appendSystem(trx, orgId, {
            action: 'session.ended_all',
            storeId: null,
            entityId: input.deviceId,
            before: null,
            after,
            source: 'web',
          });
        }
      }
    }
    return { ended };
  };
  if (tx) return run(tx);
  // T-407 S1 (DEF-650): no caller transaction -> resolve the org with one read at the auth door, then run under a real
  // org principal so RLS shows the sessions and the audit row shares the UPDATE's transaction.
  const orgId = input.orgId ?? (await authTransaction((atx) => authzDenialCountsRepo.orgIdOfPerson(atx, input.deviceId)));
  if (!orgId) return { ended: 0 };
  return withOrgPrincipal(orgId, run);
}

// -------------------------------------------------------------------------------------
// Enrolment
// -------------------------------------------------------------------------------------

/**
 * ⭐ T-239 / DEF-229 — the reason a SUPERSEDE writes, since there is no human to attribute it to.
 *
 * Exported so the assertion in `sessions.test.ts` matches the sentence the code writes rather than
 * a copy of it: a test carrying its own duplicate of this string would go on passing after somebody
 * changed one of the two.
 */
export const PIN_SUPERSEDED_REASON = 'Superseded by a newly issued PIN.';

/**
 * Sets a person's PIN. ⭐ **Since T-302 a person has ONE PIN, for the whole organisation** — the
 * `storeId` argument says where it is being issued and is stamped on the row; it no longer scopes
 * what the PIN opens.
 *
 * ⚠️ **Retires the PIN it replaces, and ends their live sessions.** Both halves, or *"I changed my
 * PIN"* does not mean what the person thinks it means — and until T-237 only the second half was
 * true (**DEF-228**: the old credential stayed live and kept signing them in).
 *
 * ⛔⛔ **THE OPERATIONAL CONSEQUENCE, because it is not visible from this signature:** issuing a
 * PIN to someone who also works at another branch **changes their PIN at that branch too**. There
 * is one credential now, so there is one set of six digits. The caller is responsible for saying
 * so BEFORE the write — `apps/erp/src/app/staff/[employmentId]/page.tsx` does, and a confirmation
 * after the fact would not be a control.
 */
export async function setPin(
  tx: Tx | null,
  input: {
    orgId: string;
    personId: string;
    storeId: string;
    pin: string;
    /** T-402 S2: who issued it. Given, one `credential.pin_set` is written for that actor; omitted (seed scripts, first-run setup), nothing is. */
    actorPersonId?: string;
  },
): Promise<{ credentialId: string }> {
  const run = async (trx: Tx) => {
    if (!isValidPinFormat(input.pin)) {
      throw new AuthenticationError('A PIN must be exactly 6 digits.');
    }
    // T-761 S2: the one writer refuses a PIN that is easy to guess; PINs already set are not touched.
    if (isEasyPin(input.pin)) throw new AuthenticationError(EASY_PIN_SENTENCE);
    const lookupHash = pinLookupHash(input.orgId, input.pin);
    // ⛔ The lookup hash is UNIQUE and now ORG-scoped, so a collision means someone **in this
    // organisation** already uses this PIN — at any branch, not only this one. Refused with a
    // reason the person can act on: an ambiguous credential check that picked the first match is
    // how the wrong person gets attributed, and under a global key that misattribution would now
    // cross branches.
    const taken = await sessionsRepo.findActiveCredentialByLookupHash(trx, lookupHash);
    if (taken && taken.personId !== input.personId) {
      throw new AuthenticationError('That PIN is already in use. Please choose another.');
    }

    /**
     * ⛔ **DEF-228 — retire the PIN this one replaces, BEFORE writing the new row.** Until T-237 this
     * function inserted a new credential and ended the person's SESSIONS ('superseded' below)
     * without ever revoking the old CREDENTIAL — so the previous PIN went on signing that person in
     * forever. The word "superseded" on the line below is what made it read correct.
     *
     * ⭐ **T-302 — ORG-WIDE, and only `pin`. The `storeId` argument is deliberately NOT passed.**
     * This read was `listLiveForPerson(trx, personId, input.storeId)`, which was right while the
     * key was store-scoped: the same six digits at two stores were two different credentials, so
     * re-issuing at one had to leave the other alone. Under `pinLookupHash(orgId, pin)` they are
     * **one** credential, so a store-scoped retire would leave the person's PIN at their other
     * branch live, the insert below would hit `person_credentials_lookup_hash_unique`, and
     * `staff/actions.ts` would map 23505 to *"that PIN was just taken"* — about the person's own
     * PIN. Dropping the third argument is the whole fix.
     *
     * ⚠️ A biometric credential is a different credential family (T-185): a new PIN does not
     * retire a fingerprint. That is what the `kind === 'pin'` filter is for and it is unchanged.
     *
     * ⭐ A loop, not a single revoke, because rows written before this fix may already have left more
     * than one live PIN behind: the first re-issue after this ships cleans them up. ⭐ **Under
     * T-302 that is no longer a historical nicety — every person with PINs at two branches has
     * exactly that shape today**, and migration `0148` revokes them at deploy rather than leaving
     * the cleanup to whenever somebody happens to re-issue.
     *
     * ⚠️ `revokedBy` is NULL here deliberately — there is no principal at this layer to name, and
     * `revokeCredential`'s own comment says why naming the person instead would be worse.
     */
    const livePins = (await sessionsRepo.listLiveForPerson(trx, input.personId)).filter(
      (c) => c.kind === 'pin',
    );
    for (const previous of livePins) {
      await sessionsRepo.revokeCredential(trx, {
        id: previous.id,
        by: null,
        // ⭐ T-239 / DEF-229 — no principal to name, so it names the ACT. `enrolFingerprint` does
        //    the same one table over. A revocation nobody can explain is not an audit trail, and
        //    "the system did it, for this reason" is a better record than a fabricated person.
        reason: PIN_SUPERSEDED_REASON,
      });
    }

    const { id } = await sessionsRepo.insertCredential(trx, {
      personId: input.personId,
      kind: 'pin',
      storeId: input.storeId,
      secretHash: await hashPin(input.pin),
      lookupHash,
    });
    // ⭐ **T-302 — ORG-WIDE too, and the spec missed this one.** Fix #2 named the retire loop's
    // `storeId` and stopped there; this line has the identical shape and the identical staleness.
    // A person now holds ONE PIN, so re-issuing it must end the sessions it could sign into
    // **everywhere**. Left store-scoped, a cashier re-issued at branch B would keep a live session
    // at branch A that was opened with the credential this call just revoked — DEF-228's own
    // lesson ("I changed my PIN" not meaning what the person thinks) reproduced one table over.
    await sessionsRepo.endAllForPerson(trx, input.personId, 'superseded');
    if (input.actorPersonId) {
      // No PIN, hash or lookup hash in the payload: only that one was set, where, and what it replaced.
      await auditLogRepo.append(trx, input.orgId, {
        actorPersonId: input.actorPersonId,
        action: 'credential.pin_set',
        storeId: null,
        entityId: input.personId,
        before: null,
        after: { credentialId: id, kind: 'pin', issuedAtStoreId: input.storeId, replacedCredentials: livePins.length },
        source: 'web',
      });
    }
    return { credentialId: id };
  };
  if (tx) return run(tx);
  return transaction(run);
}
