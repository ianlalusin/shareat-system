/**
 * T-734 S1 - members: sign up, sign in (rate limited), the staff side (search, load, reset a password, delete) and adjusting points by hand. docs/tasks/734-loyalty-c8.md rulings 5, 6, 15.
 *
 * `signUpMember` and `signInMember` are the DINER's and take no staff Actor: the caller (the diner route, S3) gives the organisation and the hashed client address. Everything staff
 * authorizes FIRST: the staff screens `view_loyalty_members`, the manual adjustment `adjust_loyalty_points`. Audits carry ids and counts, NEVER a phone, a name or a password.
 * A member is a `person` with a phone identity and a `loyalty_members` row; never a staff role, never a Firebase user (row 273).
 */
import { createHmac, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { authorize, hashPin, verifyPin, type Actor } from '@shareat/auth';
import { env } from '@shareat/core/env';
import { auditLogRepo, loyaltyRepo, RefusalError, type Tx } from '@shareat/db';
import { isUniqueViolation as pgIsUniqueViolation } from '@shareat/db/pg-error';
import { refuse } from '../shared/refusal';
import { secretUsable } from '../diner/qr';
import { cardCodeMatches, cleanLoyaltyCode, maskPhone, normalizePhone } from './codes';
import { LOYALTY_SENTENCES as S } from './refusal';
import { readLoyaltyRules } from './rules';

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 72;
/** Readable temporary password: no 0/O/1/I/l. */
const TEMP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

export interface WhoDiner {
  readonly orgId: string;
  /** HMAC of the client address bucket (the route computes it, as the table join does). */
  readonly ipHash: string;
}

/** An HMAC key for the attempt counters and the replay links: stable, secret-keyed, and never the phone itself. */
export function loyaltyKeyHash(orgId: string, value: string): string {
  return createHmac('sha256', env().SESSION_SECRET).update(`shareat:loyalty-key:v1:${orgId}:${value}`).digest('hex');
}

function password(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length < PASSWORD_MIN) throw refuse('loyalty: password too short', S.PASSWORD_SHORT);
  if (raw.length > PASSWORD_MAX) throw refuse('loyalty: password too long', S.PASSWORD_LONG);
  return raw;
}

const optionalText = (raw: unknown, max: number): string | null => {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return t === '' ? null : t.slice(0, max);
};

export interface SignUpInput {
  readonly phone: string;
  readonly name: string;
  readonly password: string;
  readonly email?: string | null;
  readonly address?: string | null;
  /** YYYY-MM-DD. */
  readonly birthday?: string | null;
  /** T-758: the card code the cashier gave for THIS phone number at the till (S-09). */
  readonly cardCode?: string | null;
  readonly consentAccepted: boolean;
  /** The version of the privacy notice the diner was shown. */
  readonly consentVersion: string;
}

/** What sign-up needs from outside the domain to check a card code: DINER_JOIN_SECRET (the caller reads the environment, never the domain) and, for tests, the clock. */
export interface CardCodeDeps {
  readonly secret: string | null;
  readonly now?: () => number;
}

/**
 * T-758 (S-09): a wrong card code is a RETURNED answer, never a throw - the try recorded below must COMMIT (a thrown refusal rolls it back and guessing would be free). Every other
 * refusal here stays thrown.
 */
export type SignUpResult = { readonly ok: true; readonly memberId: string; readonly claimed: boolean; readonly epoch: string } | { readonly ok: false; readonly sentence: string };

export async function signUpMember(tx: Tx, who: WhoDiner, input: SignUpInput, deps: CardCodeDeps): Promise<SignUpResult> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw refuse('loyalty: bad phone', S.PHONE_BAD);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 1 || name.length > 120) throw refuse('loyalty: bad name', S.NAME);
  const pw = password(input.password);
  if (input.consentAccepted !== true || typeof input.consentVersion !== 'string' || input.consentVersion.trim() === '') throw refuse('loyalty: no consent', S.CONSENT);
  // No code sent is not a guess: refused before the limiter, counting nothing.
  const typedCode = cleanLoyaltyCode(input.cardCode);
  if (typedCode === '') throw refuse('loyalty: no card code', S.CARD_CODE_NEEDED);
  const birthday = typeof input.birthday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.birthday) ? input.birthday : null;
  // The same limiter as sign-in (rules, not literals), on its own keys so a sign-up burst never locks a real member's sign-in. Every attempt that gets this far counts; a sign-up
  // that is refused later rolls back with its count, but one that SUCCEEDS cannot be repeated past the limit.
  const rules = await readLoyaltyRules(tx, who.orgId);
  const phoneKey = loyaltyKeyHash(who.orgId, `signup:${phone}`);
  const ipKey = loyaltyKeyHash(who.orgId, `signup-ip:${who.ipHash}`);
  await loyaltyRepo.lockAttemptKey(tx, who.orgId, 'phone', phoneKey);
  await loyaltyRepo.lockAttemptKey(tx, who.orgId, 'ip', ipKey);
  const wait = Math.max((await loyaltyRepo.attemptState(tx, who.orgId, 'phone', phoneKey)).lockedSeconds, (await loyaltyRepo.attemptState(tx, who.orgId, 'ip', ipKey)).lockedSeconds);
  if (wait > 0) throw refuse('loyalty: sign-in paused', S.PAUSED(Math.max(1, Math.ceil(wait / 60))));
  const rule = { max: rules.loginMaxTries, windowSeconds: rules.loginWindowMinutes * 60, pauseSeconds: rules.loginPauseMinutes * 60 };
  await loyaltyRepo.recordMiss(tx, who.orgId, 'phone', phoneKey, rule);
  await loyaltyRepo.recordMiss(tx, who.orgId, 'ip', ipKey, rule);
  // The card code, AFTER the limiter and its recorded try and BEFORE anything that depends on the phone's state: nobody learns whether a phone has a card without holding a good code for it.
  // shortcut: derived code has no revoke and a fuzzy lifetime (1 to 2 windows); upgrade to a stored one-use row if a code must be cancelled.
  if (!secretUsable(deps.secret) || !cardCodeMatches(deps.secret, who.orgId, phone, rules.cardCodeMinutes, rules.cardCodeLength, (deps.now ?? Date.now)(), typedCode)) return { ok: false, sentence: S.CARD_CODE_BAD };
  const hash = await hashPin(pw);

  await loyaltyRepo.lockPhone(tx, who.orgId, phone);
  // The role reads and writes nothing of a member it is not signed in as: the lookup and the creation are the SECURITY DEFINER functions of migration 0336.
  const existing = await loyaltyRepo.dinerSignInLookup(tx, phone, true);
  if (existing) {
    // A parked v1 record with no sign-in yet is CLAIMED by signing up on the same phone (v1's legacy claim); a member that can already sign in is not.
    if (existing.source !== 'v1_legacy_unclaimed' || existing.hasLogin) throw refuse('loyalty: phone already a member', S.PHONE_TAKEN);
    const epoch = await loyaltyRepo.dinerClaim(tx, existing.memberId, phone, hash, input.consentVersion.trim());
    // No actor: the diner role may only write an audit row with no actor or its own member's person, and a person it is not yet signed in as is neither.
    await auditLogRepo.appendSystem(tx, who.orgId, {
      action: 'loyalty.member_signed_up',
      storeId: null,
      entityId: existing.memberId,
      before: null,
      after: { claimed: true },
      source: 'customer',
    });
    return { ok: true, memberId: existing.memberId, claimed: true, epoch };
  }
  if (await loyaltyRepo.dinerPhoneTaken(tx, phone)) throw refuse('loyalty: phone belongs to another person', S.PHONE_TAKEN);

  // The phone identity is unique across the whole database, and sign-up refuses a held phone itself, so a 23505 here IS a taken phone (a race, or a phone held in another organisation): worded, not a 500.
  const made = await loyaltyRepo
    .dinerSignUp(tx, {
      name, phone, email: optionalText(input.email, 160), address: optionalText(input.address, 300), birthday, consentVersion: input.consentVersion.trim(), passwordHash: hash,
    })
    .catch((err: unknown) => {
      if (isUniqueViolation(err)) throw refuse('loyalty: phone belongs to another person', S.PHONE_TAKEN);
      throw err;
    });
  await auditLogRepo.appendSystem(tx, who.orgId, {
    action: 'loyalty.member_signed_up',
    storeId: null,
    entityId: made.memberId,
    before: null,
    after: { claimed: false, source: 'app' },
    source: 'customer',
  });
  return { ok: true, memberId: made.memberId, claimed: false, epoch: made.epoch };
}

/** A Postgres unique violation (23505), however deep the driver wrapped it. */
function isUniqueViolation(err: unknown): boolean {
  return pgIsUniqueViolation(err);
}

export interface SignedIn {
  readonly memberId: string;
  readonly name: string;
  /** A manager set a temporary password: the app must make the member choose their own before anything else. */
  readonly mustChange: boolean;
  /** No consent on file (a replayed v1 member): the app asks again at first sign-in. */
  readonly needsConsent: boolean;
  /** The password epoch for the member's cookie: a reset or a change makes every older cookie stale. */
  readonly epoch: string;
}

/** A hash of nothing in particular, verified when the phone is unknown so a wrong phone and a wrong password take the same time. */
const DUMMY_HASH = 'scrypt$00000000000000000000000000000000$' + '00'.repeat(64);

/**
 * Sign in with phone + password. A wrong phone and a wrong password get the SAME sentence and the same cost. After `loyalty.login_max_tries` misses inside the window, that PHONE
 * and that ADDRESS are each paused for `loyalty.login_pause_minutes` (rules, not literals); a pause is never extended or reset by further misses.
 */
/**
 * A wrong phone or password is a RETURNED answer, not a throw: the miss counters must COMMIT, and a thrown refusal rolls the transaction back (then lockout would never count).
 * The "paused" refusal changes nothing, so it still throws.
 */
export type SignInResult = (SignedIn & { readonly ok: true }) | { readonly ok: false; readonly sentence: string };

/** Count a miss against the phone and the address, and answer with the one uniform sentence. */
async function missed(tx: Tx, who: WhoDiner, phoneKey: string, rules: Awaited<ReturnType<typeof readLoyaltyRules>>): Promise<SignInResult> {
  const rule = { max: rules.loginMaxTries, windowSeconds: rules.loginWindowMinutes * 60, pauseSeconds: rules.loginPauseMinutes * 60 };
  await loyaltyRepo.recordMiss(tx, who.orgId, 'phone', phoneKey, rule);
  await loyaltyRepo.recordMiss(tx, who.orgId, 'ip', who.ipHash, rule);
  return { ok: false, sentence: S.WRONG };
}

/** v1's bcrypt check. A malformed stored hash is a miss, never a throw. */
async function verifyV1Bcrypt(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}

export async function signInMember(tx: Tx, who: WhoDiner, input: { phone: string; password: string }): Promise<SignInResult> {
  const rules = await readLoyaltyRules(tx, who.orgId);
  const phone = normalizePhone(input.phone);
  const phoneKey = loyaltyKeyHash(who.orgId, phone ?? `raw:${String(input.phone ?? '').replace(/\D/g, '').slice(0, 20)}`);
  // Queue behind any other sign-in on this phone or address BEFORE reading the counters: a parallel burst then reads what the one before it left, so it cannot get more guesses than the limit.
  await loyaltyRepo.lockAttemptKey(tx, who.orgId, 'phone', phoneKey);
  await loyaltyRepo.lockAttemptKey(tx, who.orgId, 'ip', who.ipHash);
  const phoneState = await loyaltyRepo.attemptState(tx, who.orgId, 'phone', phoneKey);
  const ipState = await loyaltyRepo.attemptState(tx, who.orgId, 'ip', who.ipHash);
  const waitSeconds = Math.max(phoneState.lockedSeconds, ipState.lockedSeconds);
  if (waitSeconds > 0) throw refuse('loyalty: sign-in paused', S.PAUSED(Math.max(1, Math.ceil(waitSeconds / 60))));

  const pw = typeof input.password === 'string' ? input.password.slice(0, PASSWORD_MAX) : '';
  const member = phone ? await loyaltyRepo.dinerSignInLookup(tx, phone) : undefined;
  const hash = member && member.status === 'active' ? member.passwordHash : null;
  // A replayed v1 member with no v2 password yet may sign in with the bcrypt hash v1 kept (definer functions of migration 0342); the first good sign-in swaps it for a v2 hash.
  const v1Hash = member && member.status === 'active' && !hash && member.hasLogin ? await loyaltyRepo.dinerV1Hash(tx, member.memberId) : null;
  if (member && v1Hash) {
    const v1Ok = await verifyV1Bcrypt(pw, v1Hash);
    const epoch = v1Ok ? await loyaltyRepo.dinerUpgradeV1(tx, member.memberId, v1Hash, await hashPin(pw)) : null;
    if (epoch === null) return missed(tx, who, phoneKey, rules);
    await loyaltyRepo.clearAttempts(tx, who.orgId, 'phone', phoneKey);
    await loyaltyRepo.dinerSignInOk(tx, member.memberId);
    return { ok: true, memberId: member.memberId, name: member.displayName, mustChange: false, needsConsent: !member.consented, epoch };
  }
  const verified = await verifyPin(pw, hash ?? DUMMY_HASH);
  if (!verified || !member || !hash || member.epoch === null) {
    return missed(tx, who, phoneKey, rules);
  }
  await loyaltyRepo.clearAttempts(tx, who.orgId, 'phone', phoneKey);
  await loyaltyRepo.dinerSignInOk(tx, member.memberId);
  return { ok: true, memberId: member.memberId, name: member.displayName, mustChange: member.mustChange, needsConsent: !member.consented, epoch: member.epoch };
}

/**
 * The member's cookie still matches the sign-in secret: it carries the password epoch it was issued under, and a manager's reset or the member's own change starts a new one, so a
 * cookie from before is refused ("Please sign in again."). A deleted member (no login any more) is refused the same way. Returns the login row.
 */
export async function requireCurrentSession(tx: Tx, who: { orgId: string; memberId: string; epoch: string }): Promise<loyaltyRepo.LoginRow> {
  const login = await loyaltyRepo.getLogin(tx, who.orgId, who.memberId);
  if (!login || login.epoch !== who.epoch) throw refuse('loyalty: stale session, sign in again', S.SIGN_IN_AGAIN);
  return login;
}

/**
 * T-760 S-15: signing out really ends the member's session. When the cookie is a CURRENT session the login's epoch is moved on, so a copy of the cookie stops working (and so does the same
 * member's cookie on their other phones: stated, and accepted). A stale or missing session changes nothing. Returns whether a session was ended.
 */
export async function signOutMember(tx: Tx, who: { orgId: string; memberId: string; epoch: string }): Promise<boolean> {
  try {
    await requireCurrentSession(tx, who);
  } catch (err) {
    if (err instanceof RefusalError) return false;
    throw err;
  }
  await loyaltyRepo.endSessions(tx, who.orgId, who.memberId);
  return true;
}

/** A member signed in with a manager's temporary password may do nothing but set their own: the card, the table link and the codes all refuse until they have. */
export async function requirePasswordSet(tx: Tx, who: { orgId: string; memberId: string; epoch: string }): Promise<void> {
  const login = await requireCurrentSession(tx, who);
  if (login.mustChange) throw refuse('loyalty: set a new password first', S.MUST_CHANGE);
}

/**
 * The member chooses their own password after a manager's reset. Only valid while the login is on a temporary password (`mustChange`), and only with that temporary password typed again
 * (a stolen cookie alone cannot take the card over); it clears the flag, starts a new password epoch (every older cookie stops working) and the temporary password stops working. The
 * caller has authenticated the member (the signed cookie from the sign-in that used the temporary password). Returns the new epoch for the member's fresh cookie. Audited without any password.
 */
export async function changeMemberPassword(tx: Tx, who: { orgId: string; memberId: string; epoch: string }, input: { currentPassword: string; newPassword: string }): Promise<{ epoch: string }> {
  const pw = password(input.newPassword);
  const login = await requireCurrentSession(tx, who);
  const m = await loyaltyRepo.getMember(tx, who.orgId, who.memberId, true);
  if (!m || m.status !== 'active') throw refuse('loyalty: change password for a missing member', S.NO_MEMBER);
  if (!login.mustChange) throw refuse('loyalty: no password change pending', S.NOTHING_TO_CHANGE);
  const current = typeof input.currentPassword === 'string' ? input.currentPassword.slice(0, PASSWORD_MAX) : '';
  if (!login.passwordHash || !(await verifyPin(current, login.passwordHash))) throw refuse('loyalty: wrong current password', S.CURRENT_WRONG);
  if (await verifyPin(pw, login.passwordHash)) throw refuse('loyalty: same as the temporary password', S.SAME_PASSWORD);
  const epoch = await loyaltyRepo.updateOwnLogin(tx, { orgId: who.orgId, memberId: m.id, passwordHash: await hashPin(pw), mustChange: false });
  await loyaltyRepo.touchActivity(tx, who.orgId, m.id);
  await auditLogRepo.append(tx, who.orgId, { actorPersonId: m.personId,
 action: 'loyalty.member_password_changed',
 storeId: null, entityId: m.id, before: { mustChange: true }, after: { mustChange: false }, source: 'customer' });
  return { epoch };
}

// ---------------------------------------------------------------------------------------------------------------------
// Staff side
// ---------------------------------------------------------------------------------------------------------------------
export interface MemberListItem {
  readonly id: string;
  readonly name: string;
  /** Full phone: this list needs `view_loyalty_members`. */
  readonly phone: string;
  readonly maskedPhone: string;
  readonly balance: number;
  readonly held: number;
  readonly lastActivityAt: Date;
  readonly source: string;
}

/** Search by phone digits or name. Needs `view_loyalty_members`. Empty `q` lists the most recently active members. */
export async function searchLoyaltyMembers(tx: Tx, actor: Actor, q: string): Promise<MemberListItem[]> {
  await authorize(tx, actor, 'view_loyalty_members', {});
  const rows = await loyaltyRepo.searchMembers(tx, actor.orgId, typeof q === 'string' ? q.slice(0, 80) : '', 50);
  return rows.map((r) => ({
    id: r.member.id, name: r.member.displayName, phone: r.member.phone ?? '', maskedPhone: maskPhone(r.member.phone),
    balance: r.balance, held: r.held, lastActivityAt: r.member.lastActivityAt, source: r.member.source,
  }));
}

export interface MemberDetail {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string | null;
  readonly address: string | null;
  readonly birthday: string | null;
  readonly source: string;
  readonly consentedAt: Date | null;
  readonly consentVersion: string | null;
  readonly createdAt: Date;
  readonly lastActivityAt: Date;
  readonly balance: number;
  readonly held: number;
  readonly hasLogin: boolean;
  readonly ledger: readonly { id: string; kind: string; points: number; storeId: string | null; reason: string | null; createdAt: Date }[];
  /** Live codes: held-not-expired and applied-unpaid. The code text is never returned to staff. */
  readonly liveCodes: readonly { id: string; rewardName: string; pointsCost: number; status: string; expiresAt: Date }[];
}

export async function loadLoyaltyMember(tx: Tx, actor: Actor, memberId: string): Promise<MemberDetail | null> {
  await authorize(tx, actor, 'view_loyalty_members', {});
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(memberId)) return null;
  const m = await loyaltyRepo.getMember(tx, actor.orgId, memberId);
  if (!m || m.status === 'deleted') return null;
  const [balance, held, ledger, live, login] = await Promise.all([
    loyaltyRepo.balanceOf(tx, actor.orgId, m.id),
    loyaltyRepo.heldOf(tx, actor.orgId, m.id),
    loyaltyRepo.ledgerOfMember(tx, actor.orgId, m.id, 100),
    loyaltyRepo.liveOfMember(tx, actor.orgId, m.id),
    loyaltyRepo.getLogin(tx, actor.orgId, m.id),
  ]);
  return {
    id: m.id, name: m.displayName, phone: m.phone ?? '', email: m.email, address: m.address, birthday: m.birthday, source: m.source, consentedAt: m.consentedAt, consentVersion: m.consentVersion,
    createdAt: m.createdAt, lastActivityAt: m.lastActivityAt, balance, held, hasLogin: login !== undefined,
    ledger: ledger.map((l) => ({ id: l.id, kind: l.kind, points: l.points, storeId: l.storeId, reason: l.reason, createdAt: l.createdAt })),
    liveCodes: live.map((c) => ({ id: c.id, rewardName: c.rewardName, pointsCost: c.pointsCost, status: c.status, expiresAt: c.expiresAt })),
  };
}

/**
 * Sets a ONE-TIME temporary password (shown once to the manager; nothing is sent) and makes the member choose their own at the next sign-in. Needs `manage_loyalty` (seeing a member is not enough to take over their card).
 * The old password stops working at once. Audited without the password.
 */
export async function resetMemberPassword(tx: Tx, actor: Actor, memberId: string): Promise<{ temporaryPassword: string }> {
  await authorize(tx, actor, 'manage_loyalty', {});
  const m = await loyaltyRepo.getMember(tx, actor.orgId, memberId, true);
  if (!m || m.status === 'deleted') throw refuse('loyalty: reset for a missing member', S.NO_MEMBER);
  let temp = '';
  for (let i = 0; i < 10; i++) temp += TEMP_ALPHABET[randomInt(TEMP_ALPHABET.length)];
  await loyaltyRepo.saveLogin(tx, { orgId: actor.orgId, memberId: m.id, passwordHash: await hashPin(temp), mustChange: true });
  await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.member_temp_password_set',
 storeId: null, entityId: m.id, before: null, after: { mustChange: true }, source: 'web' });
  return { temporaryPassword: temp };
}

/**
 * Deletes a member: profile, phone, sign-in and any live code go; the member's points history stays as numbers only (the ledger is append-only and carries no name or phone), so every
 * balance and every posted 4910 still explains itself. Refused while a code of theirs sits on an open bill. Needs `manage_loyalty`.
 */
export async function deleteLoyaltyMember(tx: Tx, actor: Actor, memberId: string): Promise<void> {
  await authorize(tx, actor, 'manage_loyalty', {});
  const m = await loyaltyRepo.getMember(tx, actor.orgId, memberId, true);
  if (!m || m.status === 'deleted') throw refuse('loyalty: delete a missing member', S.NO_MEMBER);
  const live = await loyaltyRepo.liveOfMember(tx, actor.orgId, m.id);
  if (live.some((c) => c.status === 'applied')) throw refuse('loyalty: delete with a code on a bill', S.DELETE_ON_BILL);
  const cancelled = await loyaltyRepo.cancelLiveOfMember(tx, actor.orgId, m.id);
  await loyaltyRepo.deleteLinksOfMember(tx, actor.orgId, m.id);
  await loyaltyRepo.deleteLogin(tx, actor.orgId, m.id);
  const balance = await loyaltyRepo.balanceOf(tx, actor.orgId, m.id);
  await loyaltyRepo.anonymiseMember(tx, actor.orgId, m.id, m.personId);
  await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.member_deleted',
 storeId: null, entityId: m.id, before: { status: 'active', balance }, after: { status: 'deleted', codesCancelled: cancelled }, source: 'web' });
}

export interface AdjustPointsInput {
  readonly memberId: string;
  /** Whole points, more or less than zero. */
  readonly points: number;
  readonly reason: string;
}

/** Adds or takes off points by hand. Owner only (`adjust_loyalty_points`); a reason is required; it can never take a member below the points held for live codes. */
export async function adjustPoints(tx: Tx, actor: Actor, input: AdjustPointsInput): Promise<{ balance: number }> {
  await authorize(tx, actor, 'adjust_loyalty_points', {});
  if (!Number.isInteger(input.points) || input.points === 0 || Math.abs(input.points) > 1_000_000) throw refuse('loyalty: bad adjustment', S.ADJUST_ZERO);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3) throw refuse('loyalty: adjustment needs a reason', S.ADJUST_REASON);
  const m = await loyaltyRepo.getMember(tx, actor.orgId, input.memberId, true);
  if (!m || m.status === 'deleted') throw refuse('loyalty: adjust a missing member', S.NO_MEMBER);
  const balance = await loyaltyRepo.balanceOf(tx, actor.orgId, m.id);
  const held = await loyaltyRepo.heldOf(tx, actor.orgId, m.id);
  if (input.points < 0 && balance + input.points < held) throw refuse('loyalty: adjustment below held points', S.ADJUST_HELD(held));
  await loyaltyRepo.insertLedger(tx, { orgId: actor.orgId, memberId: m.id, kind: 'adjust', points: input.points, reason: reason.slice(0, 200), actorPersonId: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.member_points_adjusted',
 storeId: null, entityId: m.id, before: { balance }, after: { balance: balance + input.points, points: input.points }, source: 'web' });
  return { balance: balance + input.points };
}
