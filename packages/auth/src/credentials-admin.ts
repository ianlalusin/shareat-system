/**
 * Administering somebody else's sign-in credentials — T-237, closing **DEF-224**.
 * `docs/tasks/237-def-224-firebase-credential-lifecycle.md` §4-§5.
 *
 * ## ⭐ Why this is a new file rather than more of `sessions.ts`
 *
 * Everything in `sessions.ts` is either unauthenticated by nature (`signInWithPin`,
 * `signInWithFirebase`, `resolveActor` — the functions that *produce* an actor and so cannot demand
 * one) or actor-less by design (`setPin`, which sits below the domain). These two are the first
 * credential functions that take an `Actor` and call `authorize`. Putting a gated function beside
 * the sign-in primitives that deliberately have no gate is how the next reader learns the wrong
 * rule about the file.
 *
 * ## ⛔ What was broken, and what "unlink" has to mean
 *
 * Before this, a Firebase account could be linked and never unlinked: `revokeCredential` existed in
 * the repo with **no production caller**, no screen reached it, and revoking it by hand left every
 * session it had already minted alive for up to seven days (`BROWSER_SESSION_TTL_MS`). Meanwhile the
 * unique index on `external_id` covered revoked rows, so a uid that HAD been revoked could never be
 * linked again — which made T-232's own sentence, *"ask an administrator to link it"*, advice nobody
 * could follow. Migration `0137` fixed the index; this file is the other half.
 *
 * **So unlinking does two things in one transaction, or neither**: it revokes the credential and it
 * ends that person's live sessions. A revoked row beside a live session is the same defect wearing
 * different clothes.
 */
import { sessionsRepo, accessRepo, auditLogRepo, pinAttemptsRepo, goneSentence, personsRepo, refuse, UUID_SHAPE, withOrgPrincipal, type Tx } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { staffNumberKey } from '@shareat/core/pin-rules';
import { authorize, type Actor } from './authorize';
import { refuseIfPersonOutranksActor } from './roles';
import { AuthorizationError } from './errors';

/**
 * ⛔ **The target person must belong to the actor's org, checked HERE and not only by the database.**
 *
 * `person_credentials` derives its org through the person, so RLS's `WITH CHECK` does refuse a
 * cross-org write — but bible §15.11 (DEF-210) is that no layer may be the ONLY layer, and the
 * failure mode is the argument: the policy's refusal arrives as `42501 new row violates row-level
 * security policy`, which `/admin/users`' error mapper prints to the screen verbatim. A refusal
 * nobody can act on is worse than no refusal. Same shape and the same sentence as
 * `assignRoleAsActor`'s check (`roles.ts:262`), whose wording `/does not exist in org/` the app
 * already maps to *"That person is not part of this organisation."*
 */
async function requirePersonInOrg(tx: Tx, actor: Actor, personId: string): Promise<void> {
  const target = await personsRepo.getPersonById(tx, actor.orgId, personId);
  if (!target) {
    throw new AuthorizationError(
      `person ${personId} does not exist in org ${actor.orgId}`,
      'manage_users',
      goneSentence('person'),
    );
  }
}

/**
 * A Firebase uid, as far as this system can tell without asking Firebase.
 *
 * ⚠️ **Every rule here is about a value that would otherwise fail LATER and worse.** A uid is
 * ≤ 128 characters in Firebase and contains no whitespace; past roughly 2.7 KB the btree index
 * raises *"index row size exceeds maximum"* — a raw Postgres error on an admin screen for what is
 * always a paste accident. And rejecting `@` is §5.3's *"this is not an email address"* enforced
 * rather than merely printed: pasting the email is the mistake this field invites, and a linked
 * email-shaped uid would be a credential that silently never signs anybody in.
 *
 * ⛔ It cannot check that the uid EXISTS — that needs the Admin SDK credential this path is built to
 * avoid. These rules catch the shape, never the truth.
 */
function validUid(raw: string): string {
  const uid = raw.trim();
  if (!uid) {
    throw refuse('Paste the Firebase uid for the account to link.', 'Paste the Firebase uid for the account to link.');
  }
  if (uid.includes('@')) {
    throw refuse(
      'That looks like an email address. Paste the account\'s Firebase uid from the console — the ' +
        'person still signs in with their email and password.',
      'That looks like an email address. Paste the account\'s Firebase uid from the console — the ' +
        'person still signs in with their email and password.',
    );
  }
  if (/\s/.test(uid)) {
    throw refuse(
      'A Firebase uid contains no spaces. Copy just the uid from the console.',
      'A Firebase uid contains no spaces. Copy just the uid from the console.',
    );
  }
  if (uid.length > 128) {
    throw refuse(
      'That is too long to be a Firebase uid (the longest is 128 characters).',
      'That is too long to be a Firebase uid (the longest is 128 characters).',
    );
  }
  return uid;
}

export interface LinkFirebaseCredentialInput {
  /** The person the account signs in as. ⚠️ A target, never an actor — the actor is the caller. */
  readonly personId: string;
  /**
   * The Firebase **uid**, copied from the console.
   *
   * ⛔ Not an email address, and this is a decision rather than an omission. Resolving an email to
   * a uid needs `getUserByEmail`, an authenticated Admin SDK call, which would put a service-account
   * credential on the identity path that T-232 decision 2 deliberately keeps credential-free —
   * `verifyIdToken` needs only a project id. A uid is one copy-paste and costs the deployment
   * nothing.
   */
  readonly uid: string;
}

export interface UnlinkCredentialInput {
  /** ⭐ Both, on purpose. The pair is VERIFIED below: a credential id that does not belong to this
   *  person is refused, so a hand-crafted request cannot revoke one person's credential while
   *  ending another person's sessions. */
  readonly personId: string;
  readonly credentialId: string;
  /**
   * ⭐ **Why — T-239 / DEF-229.** Trimmed and refused blank below, and refused again by the table's
   * own `person_credentials_revoke_check`, because the service layer must not be the only defence
   * for a rule the database can hold (bible §15.11).
   */
  readonly reason: string;
}

export interface UnlinkCredentialResult {
  readonly credentialId: string;
  readonly kind: 'pin' | 'firebase' | 'biometric';
  /** ⭐ Reported, never silent (bible §15.6): the screen says "signed out of 3 sessions". */
  readonly sessionsEnded: number;
}

/**
 * Links a verified-elsewhere Firebase account to a person.
 *
 * ⚠️ **This function does not verify that the uid exists in Firebase, and cannot.** Checking would
 * need the Admin SDK credential this path is built to avoid (see `uid` above). A wrong uid is
 * therefore a *typo that never signs anybody in* — visible the first time the person tries, and
 * fixed by unlinking and re-linking, which is now possible. That failure direction is the reason
 * the trade is acceptable: it cannot grant access to the wrong account, only fail to grant it.
 *
 * ⛔ **A cross-org `personId` is refused HERE and by the database, deliberately twice.** The first
 * version of this function left it to RLS alone, reasoning from `grantCapabilityAsActor`'s ruling
 * that *"one layer here is the database's, and it is the right one"*. The Opus second read was right
 * that this case is different: bible §15.11 / DEF-210 says no layer may be the ONLY layer, and the
 * policy's refusal reaches the screen as `42501 new row violates row-level security policy`, which
 * nobody can act on. See `requirePersonInOrg`.
 */
export async function linkFirebaseCredential(
  tx: Tx,
  actor: Actor,
  input: LinkFirebaseCredentialInput,
): Promise<{ credentialId: string }> {
  // ⛔ `manage_users`, not `enrol_staff`. Both can issue a way in, but `enrol_staff` is store-scoped
  // and matrix-true for a MANAGER — and an email account is not scoped to a store: it signs in to
  // the whole organisation's books. Linking one is an org-level act and gates like one.
  await authorize(tx, actor, 'manage_users', {});
  await requirePersonInOrg(tx, actor, input.personId);
  await refuseIfPersonOutranksActor(tx, actor, input.personId, "link a sign-in account to them");

  // Plain Errors: a typo in a form field is not a question of authority.
  const uid = validUid(input.uid);

  const { id } = await sessionsRepo.insertCredential(tx, {
    personId: input.personId,
    kind: 'firebase',
    externalId: uid,
  });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'credential.linked',
    storeId: null,
    entityId: input.personId,
    before: null,
    after: { credentialId: id, kind: 'firebase' },
    source: 'web',
  });
  return { credentialId: id };
}

/**
 * Revokes a credential **and ends that person's live sessions**, in the caller's transaction.
 *
 * ⭐ **It reuses `endAllForPerson`, which was written for this and never called.** Its own comment
 * says *"the shift-end path, and the revoke-a-credential path"*, and `'revoked'` has been in
 * `SessionEndReason` since T-138 with no writer. This is the first one — a new caller, not a second
 * way to end a session.
 *
 * ⚠️ **The blast radius is the PERSON, not the credential.** `endAllForPerson` takes no credential
 * filter, so unlinking an email account also ends a PIN session that person holds at a terminal.
 * That is the right radius for the situation this exists for — *"they have left"* or *"the account is
 * compromised"* — and narrowing it would mean a second repo function and a second meaning for
 * revocation. The screen says so in words rather than surprising anyone.
 *
 * ⚠️ **Kind-agnostic on purpose.** Nothing here is Firebase-specific: retiring a terminal PIN is the
 * same act with the same consequences, and a check for `kind === 'firebase'` would only have to be
 * removed the first time somebody needs it.
 */
export async function unlinkCredential(
  tx: Tx,
  actor: Actor,
  input: UnlinkCredentialInput,
): Promise<UnlinkCredentialResult> {
  await authorize(tx, actor, 'manage_users', {});
  await requirePersonInOrg(tx, actor, input.personId);
  await refuseIfPersonOutranksActor(tx, actor, input.personId, "unlink their sign-in account");

  /**
   * ⭐ T-239 / DEF-229 — checked BEFORE the advisory lock below. A request that cannot succeed has
   * no business serialising every other unlink in the organisation while it fails.
   */
  const reason = input.reason.trim();
  if (!reason) {
    throw refuse(
      'Unlinking a sign-in account needs a reason — a revoked credential nobody can explain is not an audit trail.',
      'Unlinking a sign-in account needs a reason — a revoked credential nobody can explain is not an audit trail.',
    );
  }

  /**
   * ⛔ **Taken BEFORE the guard reads, because the guard is a read-then-write.** Two administrators
   * unlinking each other's last credential at the same moment would each see *"someone else can
   * still get in"* under READ COMMITTED, and both would commit — leaving nobody. There is no single
   * row to lock: the answer is derived from `person_roles` and `person_credentials` together. So it
   * is an advisory lock — `lockFirstRun`'s approach for the same reason — keyed on the ORG rather
   * than on a fixed constant, so two organisations never wait on each other.
   */
  await accessRepo.lockOrgAccess(tx, actor.orgId);

  /**
   * ⭐ One read does two jobs: it proves the credential belongs to this person, and it counts what
   * would be left behind.
   */
  const live = await sessionsRepo.listLiveForPerson(tx, input.personId);
  const target = live.find((c) => c.id === input.credentialId);
  if (!target) {
    throw refuse(
      'That sign-in account is not linked to this person, or it has already been unlinked.',
      'That sign-in account is not linked to this person, or it has already been unlinked.',
    );
  }

  await refuseIfLastWayIn(tx, actor, input.personId, live.length);

  await sessionsRepo.revokeCredential(tx, { id: target.id, by: actor.personId, reason });
  const sessionsEnded = await sessionsRepo.endAllForPerson(tx, input.personId, 'revoked');

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'credential.unlinked',
    storeId: null,
    entityId: input.personId,
    before: { credentialId: target.id, kind: target.kind },
    after: { revoked: true, reason, sessionsEnded },
    source: 'web',
  });

  return { credentialId: target.id, kind: target.kind, sessionsEnded };
}

/**
 * ⛔ **The one guard, and the reason it is only one.**
 *
 * Unlinking your own credential is ALLOWED. It narrows your own authority, and `roles.ts` already
 * ruled on that shape for grants: *"revoking your own grant is self-demotion: it narrows authority,
 * so it cannot escalate, and refusing it would stop someone dropping a capability they no longer
 * want to hold."* You are signed out immediately, which is honest.
 *
 * But one case is not self-demotion — it is an organisation losing its only door. If this is the
 * person's LAST live credential and they are the only person left holding an administrative role,
 * nobody can sign in at all afterwards, and the recovery is a shell on the droplet plus
 * `scripts/bootstrap-org.ts`' database posture. Everything else this function does NOT guard —
 * unlinking a non-last credential, or the last credential of a person who is not the last
 * administrator — is recoverable from the screen by somebody who is still signed in, and a guard
 * that fires on recoverable cases is one people learn to route around.
 *
 * ⚠️ It counts `super_admin` as well as `admin` (`hasOtherActiveAdminWhoCanSignIn`), because every
 * other admin-counting helper in `accessRepo` filters the literal `'admin'` and a super_admin-only
 * organisation would otherwise be refused its own unlink for no reason.
 */
async function refuseIfLastWayIn(
  tx: Tx,
  actor: Actor,
  personId: string,
  liveCredentialCount: number,
): Promise<void> {
  if (liveCredentialCount > 1) return;

  const role = await accessRepo.activeRoleForPerson(tx, personId, actor.orgId);
  if (role?.role !== 'admin' && role?.role !== 'super_admin') return;

  // ⛔ "Another way in" is a person with the ROLE **and** a live credential — not a role row. An
  // admin who cannot sign in leaves the organisation just as locked out, and the first version of
  // this guard counted them (Opus second read, T-237 §12.6).
  const someoneElse = await accessRepo.hasOtherActiveAdminWhoCanSignIn(tx, actor.orgId, personId);
  if (someoneElse) return;

  // The same shape, and the same capability, as `assignRoleAsActor`'s refusal to demote an org's
  // only admin — one lockout rule, two doors it can come through.
  throw new AuthorizationError(
    'This is the last way into this organisation. Give someone else an admin role, or issue this ' +
      'person a PIN, before unlinking it.',
    'manage_users',
    'This is the last way into this organisation. Give someone else an admin role, or issue this ' +
      'person a PIN, before unlinking it.',
  );
}

/**
 * T-395 S2 (R5, R6, I9) - a manager reopens a store whose PIN sign-in the daily budget stopped.
 *
 * Gated on `enrol_staff` AT THAT STORE (whoever can issue a new PIN there can already let a new
 * person in; no new capability). A store that is not stopped is a no-op: nothing changes and NO
 * audit row is written. A real reopen writes exactly one `audit_log` row in the same transaction.
 * Cross-org is refused by `authorize` (the actor's org is not the store's).
 */
export async function reopenPinSignIn(tx: Tx, actor: Actor, storeId: string): Promise<{ reopened: boolean }> {
  if (!UUID_SHAPE.test(storeId)) {
    throw refuse('Pick a store to reopen PIN sign-in for.', 'Pick a store to reopen PIN sign-in for.');
  }
  await authorize(tx, actor, 'enrol_staff', { storeId });
  const result = await pinAttemptsRepo.reopen(tx, storeId, actor.personId);
  if (!result.reopened) return { reopened: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'reopen_pin_sign_in',
    storeId: storeId,
    entityId: storeId,
    before: { stoppedAt: result.stoppedAt ? result.stoppedAt.toISOString() : null },
    after: { reopenedAt: result.reopenedAt ? result.reopenedAt.toISOString() : null },
    source: 'web',
  });
  return { reopened: true };
}

/**
 * T-761 (1.6b) - a manager clears ONE Employee ID's wrong-PIN stop at their store: the clock's 5-minute pause and the daily ceiling the clock and the till share.
 * Same gate as `reopenPinSignIn` (`enrol_staff` at that store). Nothing stopped or paused: { cleared: false }, nothing written, no audit row. A real clear writes one `reopen_pin_sign_in` row
 * (the store's entity, with the ID in the payload, never a PIN).
 */
export async function reopenEmployeeIdPins(tx: Tx, actor: Actor, input: { storeId: string; staffCode: string }): Promise<{ cleared: boolean }> {
  if (!UUID_SHAPE.test(input.storeId)) throw refuse('Pick a store to clear this for.', 'Pick a store to clear this for.');
  await authorize(tx, actor, 'enrol_staff', { storeId: input.storeId });
  const number = staffNumberKey(input.staffCode.replace(/^SE-/i, ''));
  if (!/^[0-9]+$/.test(number)) return { cleared: false };
  const result = await pinAttemptsRepo.reopenEmployeeId(tx, input.storeId, number, actor.personId);
  if (!result.cleared) return { cleared: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'reopen_pin_sign_in',
    storeId: input.storeId,
    entityId: input.storeId,
    before: { employeeId: number, stopped: true },
    after: { employeeId: number, reopened: true },
    source: 'web',
  });
  return { cleared: true };
}

/**
 * T-416 (DEF-653) - an administrator clears a person's administrator-PIN approval cap.
 *
 * Gated on `manage_users` (org-scoped; admin / super_admin only). Nobody clears their own cap. A person who is not capped
 * (including a cap that auto-lifted) is a no-op: nothing changes and NO audit row is written. A real clear writes exactly
 * one `auth.approval_pin_cap_reset` row in the same transaction.
 */
export async function resetApprovalPinCap(tx: Tx, actor: Actor, personId: string): Promise<{ cleared: boolean }> {
  if (!UUID_SHAPE.test(personId)) {
    throw refuse('Pick a person to clear the cap for.', 'Pick a person to clear the cap for.');
  }
  await authorize(tx, actor, 'manage_users');
  if (personId === actor.personId) {
    throw refuse('Another administrator must clear this.', 'Another administrator must clear this.');
  }
  const result = await pinAttemptsRepo.resetActorCap(tx, actor.orgId, personId, actor.personId);
  if (!result.cleared) return { cleared: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'auth.approval_pin_cap_reset',
    storeId: null,
    entityId: personId,
    before: { cappedAt: result.cappedAt ? result.cappedAt.toISOString() : null },
    after: { resetAt: result.resetAt ? result.resetAt.toISOString() : null },
    source: 'web',
  });
  return { cleared: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// T-759 (DEF-1065, bible row 591): an administrator makes a person's email login from the Users screen.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The Firebase half of an invite, injected exactly as the terminal driver is (`TerminalIdentityDriver`).
 * Implemented by `createLoginInviteDriver()` in `packages/sync-firestore`, the only package that holds a service account;
 * every test passes a stand-in that records its calls. Sign-in stays credential-free: this is passed only into the actions below.
 */
export interface LoginInviteDriver {
  /** Makes the account with this email and NO password, so nobody can sign in until the link is used.
   *  Must throw an error whose `code` is `auth/email-already-exists` when the email already has an account. */
  createUser(email: string): Promise<{ uid: string }>;
  /** A one-time set-password link. Shown once and kept nowhere. */
  passwordLink(email: string): Promise<string>;
  /** Whether this account has ever signed in. */
  hasSignedIn(uid: string): Promise<boolean>;
  /** The email this account itself holds (null when it has none). A new link is made from THIS, not from the person's saved email. */
  emailOf(uid: string): Promise<string | null>;
  deleteUser(uid: string): Promise<void>;
}

export interface InviteEmailLoginInput {
  readonly personId: string;
  readonly email: string;
}
export interface InviteEmailLoginResult {
  readonly credentialId: string;
  /** Held only in the response. `null` = the login was made but the link could not be ("press New link"). */
  readonly link: string | null;
}
export interface NewPasswordLinkInput {
  readonly personId: string;
}
export interface NewPasswordLinkResult {
  readonly link: string;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_EXISTS_CODES = new Set(['auth/email-already-exists', 'email-already-exists']);

/** Errors from the driver are logged by their `code` only: a message could carry a link. */
function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code.slice(0, 80) : 'unknown';
}

const INVITES_OFF_CODE = 'invite/project-not-allowed';
const INVITES_OFF_SENTENCE = 'Email invites are switched off on this server for now.';

function sentence(text: string): Error {
  return refuse(text, text);
}

function normaliseEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_SHAPE.test(email)) {
    throw sentence('Type a real email address, like name@example.com.');
  }
  return email;
}

/** The gates every link-making action shares: capability, same org, never yourself, and the rank rule. */
async function gatePersonForLogin(tx: Tx, actor: Actor, personId: string, doing: string): Promise<void> {
  await authorize(tx, actor, 'manage_users', {});
  await requirePersonInOrg(tx, actor, personId);
  if (personId === actor.personId) {
    throw sentence('You cannot do this for yourself. Ask another administrator.');
  }
  await refuseIfPersonOutranksActor(tx, actor, personId, doing);
}

async function liveEmailLogin(tx: Tx, personId: string) {
  return (await sessionsRepo.listLiveForPerson(tx, personId)).find((c) => c.kind === 'firebase');
}

/** One audit row for every link made, first or new. Never the email, the uid or the link. */
async function auditLinkMade(tx: Tx, actor: Actor, personId: string, which: 'first' | 'new'): Promise<void> {
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'credential.invite_link_made',
    storeId: null,
    entityId: personId,
    before: null,
    after: { which },
    source: 'web',
  });
}

/**
 * Makes an email login for a person and returns a set-password link (shown once, kept nowhere).
 *
 * Two systems cannot share one transaction, so the order is: (a) every check, in a transaction; (b) the Firebase account;
 * (c) one transaction that links it and saves the email; (d) the link. If (c) fails, ONLY the uid this call just made is deleted.
 * Accepted: with equal rank allowed, an admin who invites another admin holds that person's link, which is why it is shown once
 * and every link is on the audit trail.
 */
export async function inviteEmailLogin(
  actor: Actor,
  driver: LoginInviteDriver,
  input: InviteEmailLoginInput,
): Promise<InviteEmailLoginResult> {
  // (a) every check, before anything is made anywhere.
  const email = await withOrgPrincipal(actor.orgId, async (tx) => {
    await gatePersonForLogin(tx, actor, input.personId, 'make a login for them');
    if (!(await accessRepo.personMayUseEmailSignIn(tx, input.personId, actor.orgId))) {
      throw sentence('Staff sign in with a PIN. Issue a PIN from Staff.');
    }
    if (await liveEmailLogin(tx, input.personId)) throw sentence('This person already has an email login.');
    const normalised = normaliseEmail(input.email);
    const owner = await personsRepo.findPersonByEmail(tx, normalised);
    if (owner && owner.personId !== input.personId) throw sentence('That email belongs to somebody else.');
    return normalised;
  });

  // (b) the Firebase account, with no password.
  let uid: string;
  try {
    uid = (await driver.createUser(email)).uid;
  } catch (err) {
    if (EMAIL_EXISTS_CODES.has(codeOf(err))) {
      throw sentence('That email already has an account. Check whose it is, then link it by hand below.');
    }
    logger.error({ code: codeOf(err) }, 'invite: the login account could not be made');
    if (codeOf(err) === INVITES_OFF_CODE) throw sentence(INVITES_OFF_SENTENCE);
    throw sentence('The login was not made. Try again, or tell an administrator.');
  }

  // (c) link it and save the email, together.
  let credentialId: string;
  try {
    credentialId = await withOrgPrincipal(actor.orgId, async (tx) => {
      await accessRepo.lockOrgAccess(tx, actor.orgId);
      // Re-checked under the lock: a second invite for the same person may have finished since (a).
      if (await liveEmailLogin(tx, input.personId)) throw sentence('This person already has an email login.');
      const { id } = await sessionsRepo.insertCredential(tx, { personId: input.personId, kind: 'firebase', externalId: uid });
      if ((await personsRepo.findEmailIdentity(tx, input.personId)) !== email) {
        await personsRepo.insertEmailIdentity(tx, input.personId, email);
      }
      await auditLogRepo.append(tx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'credential.linked',
        storeId: null,
        entityId: input.personId,
        before: null,
        after: { credentialId: id, kind: 'firebase', via: 'invite' },
        source: 'web',
      });
      return id;
    });
  } catch (err) {
    logger.error({ code: codeOf(err) }, 'invite: the login could not be saved; removing the account just made');
    // Only the uid THIS call made, held in a local. Never an account looked up by email.
    try {
      await driver.deleteUser(uid);
    } catch (delErr) {
      logger.error({ uid, code: codeOf(delErr) }, 'invite: a stray login account was left behind');
      throw sentence('The login was not made. Tell an administrator: a stray account was left behind.');
    }
    throw sentence('The login was not made. Nothing was saved. Try again.');
  }

  // (d) the link. The login exists from here on, whatever happens.
  let link: string;
  try {
    link = await driver.passwordLink(email);
  } catch (err) {
    logger.error({ code: codeOf(err) }, 'invite: the login was made but its link could not be');
    return { credentialId, link: null };
  }
  try {
    await withOrgPrincipal(actor.orgId, (tx) => auditLinkMade(tx, actor, input.personId, 'first'));
  } catch (err) {
    // No link leaves this function without a row saying it was made.
    logger.error({ code: codeOf(err) }, 'invite: the link could not be recorded, so it is not shown');
    return { credentialId, link: null };
  }
  return { credentialId, link };
}

/**
 * A fresh set-password link for an invited login that has never been used (Firebase's link runs out in about an hour).
 *
 * Allowed ONLY while the account has never signed in, and only for an account this screen's Invite made: once the person has
 * signed in, a link from here would be a silent takeover. Known: a new link does not cancel an older one that has not expired.
 */
export async function newPasswordLink(
  actor: Actor,
  driver: LoginInviteDriver,
  input: NewPasswordLinkInput,
): Promise<NewPasswordLinkResult> {
  const uid = await withOrgPrincipal(actor.orgId, async (tx) => {
    await gatePersonForLogin(tx, actor, input.personId, 'make a link for them');
    const cred = await liveEmailLogin(tx, input.personId);
    if (!cred?.externalId) throw sentence('This person has no email login to make a link for.');
    const made = await auditLogRepo.latestForEntity(tx, actor.orgId, {
      entity: 'persons',
      entityId: input.personId,
      action: 'credential.linked',
    });
    const after = made?.after as { credentialId?: string; via?: string } | null | undefined;
    if (after?.via !== 'invite' || after.credentialId !== cred.id) {
      throw sentence('This login was linked by hand, so a link cannot be made from here.');
    }
    return cred.externalId;
  });

  let signedIn: boolean;
  try {
    signedIn = await driver.hasSignedIn(uid);
  } catch (err) {
    logger.error({ code: codeOf(err) }, 'invite: could not check whether the login was used');
    if (codeOf(err) === INVITES_OFF_CODE) throw sentence(INVITES_OFF_SENTENCE);
    throw sentence('Could not check this login. Try again, or tell an administrator.');
  }
  if (signedIn) {
    throw sentence('This person has already signed in. A new link cannot be made from here.');
  }

  // The link is made from the login's own email, which can differ from the person's saved one.
  let email: string | null;
  try {
    email = await driver.emailOf(uid);
  } catch (err) {
    logger.error({ code: codeOf(err) }, 'invite: could not read the login email');
    if (codeOf(err) === INVITES_OFF_CODE) throw sentence(INVITES_OFF_SENTENCE);
    throw sentence('Could not check this login. Try again, or tell an administrator.');
  }
  if (!email) throw sentence('This login has no email on file, so a link cannot be made from here.');

  let link: string;
  try {
    link = await driver.passwordLink(email);
  } catch (err) {
    logger.error({ code: codeOf(err) }, 'invite: the new link could not be made');
    if (codeOf(err) === INVITES_OFF_CODE) throw sentence(INVITES_OFF_SENTENCE);
    throw sentence('The link could not be made. Try again.');
  }
  try {
    await withOrgPrincipal(actor.orgId, (tx) => auditLinkMade(tx, actor, input.personId, 'new'));
  } catch (err) {
    logger.error({ code: codeOf(err) }, 'invite: the new link could not be recorded, so it is not shown');
    throw sentence('The link could not be made. Try again.');
  }
  return { link };
}
