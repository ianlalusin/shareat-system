/**
 * T-734 S1 - members: sign up, sign in (rate limited), the staff side (search, load, reset a password, delete) and adjusting points by hand. docs/tasks/734-loyalty-c8.md rulings 5, 6, 15.
 *
 * `signUpMember` and `signInMember` are the DINER's and take no staff Actor: the caller (the diner route, S3) gives the organisation and the hashed client address. Everything staff
 * authorizes FIRST: the staff screens `view_loyalty_members`, the manual adjustment `adjust_loyalty_points`. Audits carry ids and counts, NEVER a phone, a name or a password.
 * A member is a `person` with a phone identity and a `loyalty_members` row; never a staff role, never a Firebase user (row 273).
 */
import { createHmac, randomInt } from 'node:crypto';
import { authorize, hashPin, verifyPin, type Actor } from '@shareat/auth';
import { env } from '@shareat/core/env';
import { auditLogRepo, loyaltyRepo, personsRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { maskPhone, normalizePhone } from './codes';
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
  readonly consentAccepted: boolean;
  /** The version of the privacy notice the diner was shown. */
  readonly consentVersion: string;
}

export async function signUpMember(tx: Tx, who: WhoDiner, input: SignUpInput): Promise<{ memberId: string; claimed: boolean }> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw refuse('loyalty: bad phone', S.PHONE_BAD);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 1 || name.length > 120) throw refuse('loyalty: bad name', S.NAME);
  const pw = password(input.password);
  if (input.consentAccepted !== true || typeof input.consentVersion !== 'string' || input.consentVersion.trim() === '') throw refuse('loyalty: no consent', S.CONSENT);
  const birthday = typeof input.birthday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.birthday) ? input.birthday : null;
  const hash = await hashPin(pw);

  await loyaltyRepo.lockPhone(tx, who.orgId, phone);
  const existing = await loyaltyRepo.findMemberByPhone(tx, who.orgId, phone, true);
  if (existing) {
    // A parked v1 record with no sign-in yet is CLAIMED by signing up on the same phone (v1's legacy claim); a member that can already sign in is not.
    const login = await loyaltyRepo.getLogin(tx, who.orgId, existing.id);
    if (existing.source !== 'v1_legacy_unclaimed' || login) throw refuse('loyalty: phone already a member', S.PHONE_TAKEN);
    await loyaltyRepo.saveLogin(tx, { orgId: who.orgId, memberId: existing.id, passwordHash: hash, mustChange: false });
    await loyaltyRepo.setConsent(tx, who.orgId, existing.id, input.consentVersion.trim());
    await loyaltyRepo.touchActivity(tx, who.orgId, existing.id);
    await auditLogRepo.append(tx, who.orgId, { actorPersonId: existing.personId,
 action: 'loyalty.member_signed_up',
 storeId: null, entityId: existing.id, before: null, after: { claimed: true }, source: 'customer' });
    return { memberId: existing.id, claimed: true };
  }
  if (await loyaltyRepo.phoneIdentityTaken(tx, phone)) throw refuse('loyalty: phone belongs to another person', S.PHONE_TAKEN);

  const person = await personsRepo.insertPerson(tx, { orgId: who.orgId, displayName: name });
  await loyaltyRepo.insertPhoneIdentity(tx, person.id, phone);
  const memberId = await loyaltyRepo.insertMember(tx, {
    orgId: who.orgId, personId: person.id, displayName: name, email: optionalText(input.email, 160), address: optionalText(input.address, 300), birthday,
    consentedAt: new Date(), consentVersion: input.consentVersion.trim(), source: 'app',
  });
  await loyaltyRepo.saveLogin(tx, { orgId: who.orgId, memberId, passwordHash: hash, mustChange: false });
  await auditLogRepo.append(tx, who.orgId, { actorPersonId: person.id,
 action: 'loyalty.member_signed_up',
 storeId: null, entityId: memberId, before: null, after: { claimed: false, source: 'app' }, source: 'customer' });
  return { memberId, claimed: false };
}

export interface SignedIn {
  readonly memberId: string;
  readonly name: string;
  /** A manager set a temporary password: the app must make the member choose their own before anything else. */
  readonly mustChange: boolean;
  /** No consent on file (a replayed v1 member): the app asks again at first sign-in. */
  readonly needsConsent: boolean;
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

export async function signInMember(tx: Tx, who: WhoDiner, input: { phone: string; password: string }): Promise<SignInResult> {
  const rules = await readLoyaltyRules(tx, who.orgId);
  const phone = normalizePhone(input.phone);
  const phoneKey = loyaltyKeyHash(who.orgId, phone ?? `raw:${String(input.phone ?? '').replace(/\D/g, '').slice(0, 20)}`);
  const phoneState = await loyaltyRepo.attemptState(tx, who.orgId, 'phone', phoneKey);
  const ipState = await loyaltyRepo.attemptState(tx, who.orgId, 'ip', who.ipHash);
  const waitSeconds = Math.max(phoneState.lockedSeconds, ipState.lockedSeconds);
  if (waitSeconds > 0) throw refuse('loyalty: sign-in paused', S.PAUSED(Math.max(1, Math.ceil(waitSeconds / 60))));

  const pw = typeof input.password === 'string' ? input.password.slice(0, PASSWORD_MAX) : '';
  const member = phone ? await loyaltyRepo.findMemberByPhone(tx, who.orgId, phone) : undefined;
  const login = member && member.status === 'active' ? await loyaltyRepo.getLogin(tx, who.orgId, member.id) : undefined;
  const verified = await verifyPin(pw, login?.passwordHash ?? DUMMY_HASH);
  if (!verified || !member || !login?.passwordHash) {
    const rule = { max: rules.loginMaxTries, windowSeconds: rules.loginWindowMinutes * 60, pauseSeconds: rules.loginPauseMinutes * 60 };
    await loyaltyRepo.recordMiss(tx, who.orgId, 'phone', phoneKey, rule);
    await loyaltyRepo.recordMiss(tx, who.orgId, 'ip', who.ipHash, rule);
    return { ok: false, sentence: S.WRONG };
  }
  await loyaltyRepo.clearAttempts(tx, who.orgId, 'phone', phoneKey);
  await loyaltyRepo.touchActivity(tx, who.orgId, member.id);
  return { ok: true, memberId: member.id, name: member.displayName, mustChange: login.mustChange, needsConsent: member.consentedAt === null };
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
 * Sets a ONE-TIME temporary password (shown once to the manager; nothing is sent) and makes the member choose their own at the next sign-in. Needs `view_loyalty_members`.
 * The old password stops working at once. Audited without the password.
 */
export async function resetMemberPassword(tx: Tx, actor: Actor, memberId: string): Promise<{ temporaryPassword: string }> {
  await authorize(tx, actor, 'view_loyalty_members', {});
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
 * balance and every posted 4910 still explains itself. Refused while a code of theirs sits on an open bill. Needs `view_loyalty_members`.
 */
export async function deleteLoyaltyMember(tx: Tx, actor: Actor, memberId: string): Promise<void> {
  await authorize(tx, actor, 'view_loyalty_members', {});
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
