/**
 * The only place SQL is written for credentials and sessions.
 * docs/tasks/138-identity-and-sessions.md.
 *
 * ⚠️ **`findLiveByTokenHash` is the hot path for every authenticated request**, so it is one
 * indexed lookup on a unique column and nothing more. Anything that makes it a join over roles or
 * scopes will be felt on every page.
 */
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { personCredentials, sessions } from '../../schema/sessions';
import { persons } from '../../schema/persons';
import { recordGone } from './record-gone';

export type CredentialKind = 'pin' | 'firebase' | 'biometric';
export type SessionEndReason = 'signed_out' | 'shift_end' | 'revoked' | 'superseded';

export interface CredentialRow {
  id: string;
  personId: string;
  kind: CredentialKind;
  storeId: string | null;
  secretHash: string | null;
  lookupHash: string | null;
  externalId: string | null;
  revokedAt: Date | null;
}

/**
 * ⭐ The PIN path: at most ONE row, found by its unique store-scoped lookup hash.
 *
 * This is what makes T-138 invariant 5 achievable — the caller then runs exactly one KDF compare.
 * v1's equivalent iterates bcrypt over every candidate (`matchLegacyPasscode`), which is O(n)
 * hashing per attempt and leaks timing proportional to the match's position in the list.
 *
 * Revoked credentials are excluded here rather than by the caller: a revoked credential that a
 * caller forgets to filter is a live credential.
 */
export async function findActiveCredentialByLookupHash(
  tx: Tx,
  lookupHash: string,
): Promise<CredentialRow | undefined> {
  const [row] = await tx
    .select({
      id: personCredentials.id,
      personId: personCredentials.personId,
      kind: personCredentials.kind,
      storeId: personCredentials.storeId,
      secretHash: personCredentials.secretHash,
      lookupHash: personCredentials.lookupHash,
      externalId: personCredentials.externalId,
      revokedAt: personCredentials.revokedAt,
    })
    .from(personCredentials)
    .where(and(eq(personCredentials.lookupHash, lookupHash), isNull(personCredentials.revokedAt)))
    .limit(1);
  return row;
}

/** `findActiveCredentialByExternalId`'s row, plus the ONE additional fact T-304 needs from the
 *  person it belongs to: is this a real person or a terminal's own row (option (a))? Kept as a
 *  separate, wider type rather than widening `CredentialRow` itself, because `personKind` and
 *  `personOrgId` have no meaning for the PIN path's `findActiveCredentialByLookupHash`. */
export interface ExternalCredentialRow extends CredentialRow {
  personKind: 'person' | 'terminal';
  personOrgId: string;
}

/**
 * The browser path: a Firebase uid resolves to at most one active credential.
 *
 * ⭐ T-304 — joins `persons` for `kind`/`org_id` so both `signInWithFirebase` (which must REFUSE a
 * terminal-kind person, invariant 8) and `resolveTerminalIdentity` (which requires exactly the
 * opposite) can decide from the one call, rather than each doing its own follow-up read. This is
 * the "already lookup #2 on row 194's door" the spec names — the door itself gains two columns,
 * not a second caller.
 */
export async function findActiveCredentialByExternalId(
  tx: Tx,
  externalId: string,
): Promise<ExternalCredentialRow | undefined> {
  const [row] = await tx
    .select({
      id: personCredentials.id,
      personId: personCredentials.personId,
      kind: personCredentials.kind,
      storeId: personCredentials.storeId,
      secretHash: personCredentials.secretHash,
      lookupHash: personCredentials.lookupHash,
      externalId: personCredentials.externalId,
      revokedAt: personCredentials.revokedAt,
      personKind: persons.kind,
      personOrgId: persons.orgId,
    })
    .from(personCredentials)
    .innerJoin(persons, eq(persons.id, personCredentials.personId))
    .where(and(eq(personCredentials.externalId, externalId), isNull(personCredentials.revokedAt)))
    .limit(1);
  return row as ExternalCredentialRow | undefined;
}

/**
 * ⭐ T-407 R3 - failure path only: the most recently REVOKED credential for a Firebase uid, with its person's org, so a
 * refusal can be filed as `credential_revoked` under the right org. Undefined for a uid that never belonged to anyone
 * (that stays one logger line, no row). No index on revoked rows (the unique one is partial); the table is small and
 * this never runs on a success.
 */
export async function findLatestRevokedCredentialByExternalId(
  tx: Tx,
  externalId: string,
): Promise<{ personId: string; personOrgId: string } | undefined> {
  const [row] = await tx
    .select({ personId: personCredentials.personId, personOrgId: persons.orgId })
    .from(personCredentials)
    .innerJoin(persons, eq(persons.id, personCredentials.personId))
    .where(and(eq(personCredentials.externalId, externalId), isNotNull(personCredentials.revokedAt)))
    .orderBy(desc(personCredentials.revokedAt))
    .limit(1);
  return row;
}

export interface InsertCredentialInput {
  personId: string;
  kind: CredentialKind;
  storeId?: string | null;
  secretHash?: string | null;
  lookupHash?: string | null;
  externalId?: string | null;
}

/** Live (non-revoked) credentials for one person, optionally narrowed to one store — what an
 *  "is this person able to sign in" screen needs. Mirrors `attendance-credentials.ts`'s
 *  `listLiveForEmployment` shape; a different table because a PIN and a card/fingerprint are
 *  different credential families (T-185's own comment: card and fingerprint, never a PIN). */
export async function listLiveForPerson(
  tx: Tx,
  personId: string,
  storeId?: string,
): Promise<(CredentialRow & { createdAt: Date })[]> {
  const conditions = [eq(personCredentials.personId, personId), isNull(personCredentials.revokedAt)];
  if (storeId) conditions.push(eq(personCredentials.storeId, storeId));
  const rows = await tx
    .select({
      id: personCredentials.id,
      personId: personCredentials.personId,
      kind: personCredentials.kind,
      storeId: personCredentials.storeId,
      secretHash: personCredentials.secretHash,
      lookupHash: personCredentials.lookupHash,
      externalId: personCredentials.externalId,
      revokedAt: personCredentials.revokedAt,
      createdAt: personCredentials.createdAt,
    })
    .from(personCredentials)
    .where(and(...conditions))
    .orderBy(personCredentials.createdAt);
  return rows as (CredentialRow & { createdAt: Date })[];
}

/**
 * T-619 / DEF-920 - true while a promotion has retired this person's PIN and no new one has been set: no live PIN, and
 * the latest retired PIN was retired because the role was raised. Read by the staff and user pages for the note.
 */
export async function pinResetPendingForPerson(tx: Tx, personId: string): Promise<boolean> {
  const pins = await tx
    .select({ revokedAt: personCredentials.revokedAt, revokeReason: personCredentials.revokeReason })
    .from(personCredentials)
    .where(and(eq(personCredentials.personId, personId), eq(personCredentials.kind, 'pin')))
    .orderBy(desc(personCredentials.createdAt))
    .limit(1);
  const latest = pins[0];
  return !!latest && latest.revokedAt !== null && (latest.revokeReason ?? '').startsWith('role raised to ');
}

export async function insertCredential(tx: Tx, input: InsertCredentialInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(personCredentials)
    .values({
      personId: input.personId,
      kind: input.kind,
      storeId: input.storeId ?? null,
      secretHash: input.secretHash ?? null,
      lookupHash: input.lookupHash ?? null,
      externalId: input.externalId ?? null,
    })
    .returning({ id: personCredentials.id });
  return row!;
}

export interface RevokeCredentialInput {
  readonly id: string;
  /** ⚠️ `null` means *"no principal, by construction"* — see this function's comment. */
  readonly by: string | null;
  /** ⛔ Required. The table refuses a revocation without one (`person_credentials_revoke_check`). */
  readonly reason: string;
}

/**
 * Revocation is a timestamp, never a delete — a credential that once existed is part of the
 * audit trail for everything it authorised.
 *
 * ⚠️ **`by` accepts `null`, and that is a choice — T-237 / DEF-228.** `setPin` retires the
 * PIN it replaces and has no `Actor` to name: it sits below the domain beside `signInWithPin`, and
 * the administrator who clicked "issue PIN" stops at the action. NULL there means *"no principal, by
 * construction"* — the same meaning `person_roles.granted_by` NULL carries for an organisation's
 * first admin. ⛔ The alternative, naming the person themselves, would record that the staffer
 * revoked their own credential when an administrator re-issued it, and a fabricated attribution is
 * worse than an absent one because it reads as evidence.
 *
 * ⭐ **`reason` is NOT optional, and it does not follow `by` into nullability — T-239 / DEF-229.**
 * *Who* is unanswerable on the supersede path; *why* never is. A caller with no `Actor` names the
 * ACT (*"Superseded by a newly issued PIN for this store."*) exactly as `enrolFingerprint` does one
 * table over. The database enforces this, not this function — `person_credentials_revoke_check`.
 *
 * ⚠️ **An object, not four positional arguments — T-239.** `(tx, id, revokedBy, reason)` would put
 * three strings in a row, two of them nullable-looking, and that is how the wrong one gets passed
 * with a green typecheck. It also matches `attendanceCredentialsRepo.revokeCredential`'s shape.
 */
export async function revokeCredential(tx: Tx, input: RevokeCredentialInput): Promise<void> {
  const updated = await tx
    .update(personCredentials)
    .set({
      revokedAt: sql`now()`,
      revokedBy: input.by,
      revokeReason: input.reason,
      updatedAt: sql`now()`,
    })
    .where(and(eq(personCredentials.id, input.id), isNull(personCredentials.revokedAt)))
    .returning({ id: personCredentials.id });
  if (updated.length === 0) {
    throw recordGone(`revokeCredential: credential ${input.id} does not exist or is already revoked`, 'sign-in account');
  }
}

// -------------------------------------------------------------------------------------
// Sessions
// -------------------------------------------------------------------------------------

export interface LiveSession {
  id: string;
  personId: string;
  orgId: string;
  credentialId: string;
  credentialKind: CredentialKind;
  storeId: string | null;
  deviceId: string | null;
  issuedAt: Date;
  expiresAt: Date;
}

export interface InsertSessionInput {
  tokenHash: string;
  personId: string;
  credentialId: string;
  credentialKind: CredentialKind;
  storeId?: string | null;
  deviceId?: string | null;
  expiresAt: Date;
}

export async function insertSession(tx: Tx, input: InsertSessionInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(sessions)
    .values({
      tokenHash: input.tokenHash,
      personId: input.personId,
      credentialId: input.credentialId,
      credentialKind: input.credentialKind,
      storeId: input.storeId ?? null,
      deviceId: input.deviceId ?? null,
      expiresAt: input.expiresAt,
    })
    .returning({ id: sessions.id });
  return row!;
}

/**
 * ⭐ **The hot path.** One indexed lookup on a unique column, joined to `persons` only because
 * `orgId` lives there and every `Actor` needs it.
 *
 * ⚠️ **Liveness is decided HERE, in SQL, against the database's clock** — not by comparing to a
 * `new Date()` in the application. Two servers with drifting clocks would otherwise disagree about
 * whether a session is still valid, and the one that says yes wins.
 */
export async function findLiveByTokenHash(tx: Tx, tokenHash: string): Promise<LiveSession | undefined> {
  const [row] = await tx
    .select({
      id: sessions.id,
      personId: sessions.personId,
      orgId: persons.orgId,
      credentialId: sessions.credentialId,
      credentialKind: sessions.credentialKind,
      storeId: sessions.storeId,
      deviceId: sessions.deviceId,
      issuedAt: sessions.issuedAt,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(persons, eq(persons.id, sessions.personId))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.endedAt),
        sql`${sessions.expiresAt} > now()`,
      ),
    )
    .limit(1);
  return row;
}

/** T-785 S3: an idle limit that a tap slides, on the DATABASE's clock, never past `maxHours` from sign-in. An ended or expired session is not revived. */
export async function slideExpiry(tx: Tx, id: string, idleMinutes: number, maxHours: number): Promise<boolean> {
  const rows = await tx
    .update(sessions)
    .set({ expiresAt: sql`least(${sessions.issuedAt} + make_interval(hours => ${maxHours}), now() + make_interval(mins => ${idleMinutes}))` })
    .where(and(eq(sessions.id, id), isNull(sessions.endedAt), sql`${sessions.expiresAt} > now()`))
    .returning({ id: sessions.id });
  return rows.length === 1;
}

/**
 * Ends a session, with a reason. ⚠️ Ending an already-ended session is a NO-OP rather than an
 * error: a cashier who signs out and then closes a stale tab has done nothing wrong, and turning
 * that into a failure teaches people to ignore failures.
 */
export async function endSession(tx: Tx, id: string, reason: SessionEndReason): Promise<void> {
  await tx
    .update(sessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(sessions.id, id), isNull(sessions.endedAt)));
}

/** T-676: ends a session because ANOTHER cashier sign-in evicted it over the store's limit, and records which session did it (the only thing that lets the PIN screen say "Signed in on Tablet X instead"). */
export async function endSessionSupersededBy(tx: Tx, id: string, bySessionId: string): Promise<void> {
  await tx
    .update(sessions)
    .set({ endedAt: sql`now()`, endedReason: 'superseded', supersededBySessionId: bySessionId })
    .where(and(eq(sessions.id, id), isNull(sessions.endedAt)));
}

/** T-676: ends this one device's own live PIN sessions (a tablet signing in again replaces its own sign-in; it never touches another device). Returns the count. */
export async function endLivePinSessionsForDevice(tx: Tx, deviceId: string, reason: SessionEndReason): Promise<number> {
  const ended = await tx
    .update(sessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(sessions.deviceId, deviceId), eq(sessions.credentialKind, 'pin'), isNull(sessions.endedAt)))
    .returning({ id: sessions.id });
  return ended.length;
}

/**
 * Ends every live session for a person, optionally limited to one store.
 *
 * The shift-end path, and the revoke-a-credential path. **Returns the count** so a caller can say
 * *"3 sessions ended"* rather than hoping.
 */
export async function endAllForPerson(
  tx: Tx,
  personId: string,
  reason: SessionEndReason,
  storeId?: string,
): Promise<number> {
  const filters = [eq(sessions.personId, personId), isNull(sessions.endedAt)];
  if (storeId) filters.push(eq(sessions.storeId, storeId));
  const ended = await tx
    .update(sessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(...filters))
    .returning({ id: sessions.id });
  return ended.length;
}

/**
 * ⭐ T-304 — the lost-tablet runbook's actual remote sign-out. Unlinking a terminal credential
 * only stops FUTURE layer-1 authentication (`resolveTerminalIdentity` re-checks it on every PIN
 * submission); it does nothing to a session already live on the device, because that session
 * belongs to whichever real PERSON last entered a PIN there, not to the terminal (the terminal
 * holds no session at all — layer 1 mints none). `device_id` is the only column that carries the
 * terminal, and until now nothing filtered on it.
 *
 * ⛔ Scoped to the device ONLY, deliberately — not a person-or-device overload. Ending "every
 * session this device has ever issued" is exactly what a stolen-tablet response needs and nothing
 * broader; folding it into `endAllForPerson` would risk a caller passing both and getting a wider
 * blast radius than they asked for.
 */
/** `scripts/provision-terminal.ts` test 9 — refuses a second live terminal credential for a store
 *  that already has one, rather than silently minting two shared passwords for one tablet. */
export async function hasLiveTerminalCredentialForStore(tx: Tx, storeId: string): Promise<boolean> {
  // ⛔ Joins `persons` for `kind = 'terminal'` rather than inferring it from `storeId is not
  // null` on a `kind = 'firebase'` row — the exact proxy T-304's spec forbids, the same
  // direction the admin-form refusal is forbidden to go. An admin's own firebase credential can
  // legitimately carry a `store_id` (nothing stops one being set) and must not false-positive
  // this check into refusing to provision a real terminal for that store.
  const [row] = await tx
    .select({ id: personCredentials.id })
    .from(personCredentials)
    .innerJoin(persons, eq(persons.id, personCredentials.personId))
    .where(
      and(
        eq(personCredentials.storeId, storeId),
        eq(personCredentials.kind, 'firebase'),
        eq(persons.kind, 'terminal'),
        isNull(personCredentials.revokedAt),
      ),
    )
    .limit(1);
  return !!row;
}

export async function endAllForDevice(tx: Tx, deviceId: string, reason: SessionEndReason): Promise<number> {
  const ended = await tx
    .update(sessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(sessions.deviceId, deviceId), isNull(sessions.endedAt)))
    .returning({ id: sessions.id });
  return ended.length;
}

// -------------------------------------------------------------------------------------
// T-676 - several cashier tablets per store, N signed in at once
// -------------------------------------------------------------------------------------

/**
 * The store's LIVE cashier sessions, oldest first: a live PIN session whose device is a live (not revoked) tablet of this store. The caller holds the store row
 * lock (`lockStoreForUpdate`), so the list cannot change under it. `id` + `deviceId` + `issuedAt` only.
 */
export async function listLiveCashierSessionsForStore(tx: Tx, orgId: string, storeId: string): Promise<{ id: string; deviceId: string; personId: string; issuedAt: Date }[]> {
  const rows = (await tx.execute(sql`
    select s.id, s.device_id, s.person_id, s.issued_at
      from sessions s
      join pos_tablet_pairings p on p.id::text = s.device_id
     where p.org_id = ${orgId}
       and p.store_id = ${storeId}
       and p.revoked_at is null
       and s.credential_kind = 'pin'
       and s.ended_at is null
       and s.expires_at > now()
     order by s.issued_at asc, s.id asc
  `)) as unknown as { id: string; device_id: string; person_id: string; issued_at: Date | string }[];
  return rows.map((r) => ({ id: r.id, deviceId: r.device_id, personId: r.person_id, issuedAt: new Date(r.issued_at) }));
}

/**
 * Why this tablet is signed out, if it is because ANOTHER tablet signed in: the tablet's newest PIN session, when it ended 'superseded' WITH a recorded superseding session
 * (`superseded_by_session_id`, written only by a cashier sign-in eviction) within `maxAgeHours`. A PIN reissue also ends sessions 'superseded' but records no link, so it says nothing.
 * `byTablet` = the label of the tablet the superseding session was issued on, same store only, or null when that tablet cannot be named.
 * Nothing here reveals a person, a store or a pairing id.
 */
export async function supersededNoticeForPairing(tx: Tx, pairingId: string, maxAgeHours: number): Promise<{ byTablet: string | null } | undefined> {
  const [last] = (await tx.execute(sql`
    select s.ended_reason, s.superseded_by_session_id,
           (s.ended_at > now() - make_interval(hours => ${maxAgeHours})) as recent
      from sessions s
     where s.device_id = ${pairingId}::text and s.credential_kind = 'pin'
     order by s.issued_at desc, s.id desc
     limit 1
  `)) as unknown as { ended_reason: string | null; superseded_by_session_id: string | null; recent: boolean | null }[];
  if (!last || last.ended_reason !== 'superseded' || !last.superseded_by_session_id || !last.recent) return undefined;
  const [by] = (await tx.execute(sql`
    select p.label
      from sessions s2
      join pos_tablet_pairings p on p.id::text = s2.device_id
      join pos_tablet_pairings me on me.id = ${pairingId}::uuid
     where s2.id = ${last.superseded_by_session_id}::uuid
       and p.store_id = me.store_id and p.org_id = me.org_id
     limit 1
  `)) as unknown as { label: string }[];
  return { byTablet: by?.label ?? null };
}
