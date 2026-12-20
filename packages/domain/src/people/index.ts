/**
 * The staff master record — hiring, ending, and what work someone does. T-154.
 * `docs/tasks/154-positions-and-employments.md`, `docs/plans/phase-4-attendance.md` §2.
 *
 * ## ⭐ Every function here takes an `Actor`, and never a person id it believes
 *
 * Bible §7.1, binding: *"Acting identity is read from that token, server-side. **No server action
 * ever accepts an actor identity as a parameter.**"* The `Actor` reaching these functions comes from
 * `resolveActor` (T-138), which is why `created_by` on an employment is worth anything at all —
 * v1's equivalent is a client-supplied parameter on ~24 server actions (landmine #17).
 */
import { authorize, AuthorizationError, can, holdsSuperAdminAuthority, isAdministrative, isStoreManagerOrAbove, type Actor } from '@shareat/auth';
import {
  accessRepo,
  auditLogRepo,
  attendanceCredentialsRepo,
  employmentRepo,
  personsRepo,
  sessionsRepo,
  type EmploymentRow,
  type PersonRow,
  type PositionRow,
  type RosterRow,
  type Tx,
} from '@shareat/db';
import { DEFAULT_POSITION, type EmploymentStatus } from '@shareat/db/schema';
// T-289 — the primitive used internally at moments 3, 4, 5 (hire / positions changed / end),
// and the two screen-facing entry points re-exported below. `reconcilePositionGrants` itself is
// NOT re-exported here — `tests/unit/position-defaults-callers.test.ts` is the closed-importer
// guard that keeps it reachable only from this file, its own definition, and its integration test.
import { reconcilePositionGrants } from './position-defaults';
import { assertNotOutranked } from './rank';
import { assertFieldRules } from '../shared/field-rules-assert';
import { STAFF_RENAME_RULES } from '../field-rules/staff';
// `OFFERABLE_TO_POSITIONS` crosses the barrel too: T-290's screen renders from it and the spec
// says "import it, never re-derive it" — a second derivation in apps/erp is a second source of
// truth. (T-289's own file list missed this line; T-290's build found it.)
export {
  OFFERABLE_TO_POSITIONS,
  CANONICAL_POSITION_DEFAULTS,
  retireStorePosition,
  setPositionDefault,
  setPositionDefaultAllStores,
  seedStoreAccessDefaults,
} from './position-defaults';

// T-438: name parts - the formatter and the comparison key.
import { formatDisplayName, nameKey, normaliseName, type NameParts } from './person-name';
export { formatDisplayName, nameKey, normaliseNamePart, normaliseName, type NameParts } from './person-name';

// T-434: staff photo and signature (upload / replace / remove / guarded view).
export * from './staff-media';
// T-612: activate / suspend / reinstate a person's account.
export * from './account-status';
// T-695: the two permission screens' writers and the rows the person table shows.
export * from './permission-reset';
export * from './permission-rows';
// T-754: the rank rule's yes/no twin, for screens.
export { canActOnRank } from './rank';

/** DEF-504: the ONE sentence for an employment id that does not exist, is another organisation's, or sits at a store the caller cannot manage. */
const EMPLOYMENT_OUT_OF_REACH = 'That employment does not exist, or it is not at a store where you manage staff.';

/**
 * DEF-504: read the employment and authorise `enrol_staff` at its store, with ONE refusal for "no such id" and "not yours", so
 * the reply cannot be used to probe ids (the DEF-497 shape, as `recordAdjustment` does it). The real reason goes on `cause`.
 */
async function employmentForEnrolment(tx: Tx, actor: Actor, employmentId: string, context: string): Promise<EmploymentRow> {
  const out = (why: string, cause?: unknown) => {
    const err = new AuthorizationError(`${context}: ${why}`, 'enrol_staff', EMPLOYMENT_OUT_OF_REACH);
    if (cause !== undefined) err.cause = cause;
    return err;
  };
  const existing = await employmentRepo.getEmployment(tx, employmentId);
  if (!existing || existing.orgId !== actor.orgId) throw out(`no employment ${employmentId} in org ${actor.orgId}`);
  try {
    await authorize(tx, actor, 'enrol_staff', { storeId: existing.storeId, orgId: existing.orgId });
  } catch (err) {
    if (err instanceof AuthorizationError) throw out(err.message, err);
    throw err;
  }
  return existing;
}

export class EmploymentError extends Error {
  /** A sentence a person at the screen (or Ian at the terminal) can act on. Set where the refusal is about their input. */
  readonly userReason?: string;
  constructor(message: string, userReason?: string) {
    super(message);
    this.name = 'EmploymentError';
    if (userReason !== undefined) this.userReason = userReason;
  }
}

/** The statuses that MEAN the person has left, and therefore require an end date. */
const ENDED_STATUSES: readonly EmploymentStatus[] = ['resigned', 'terminated'];

export interface CreateEmploymentInput {
  storeId: string;
  personId: string;
  employmentStatus: EmploymentStatus;
  startedOn: string;
  notes?: string | null;
  /** Omitted ⇒ the least-privileged default. See below. */
  positionIds?: string[];
  primaryPositionId?: string;
  /** Where the hire came from, for the audit row. */
  source?: 'web' | 'etl';
}

/**
 * Hire someone.
 *
 * ⭐ **With no position given, they get `Server`** — v1's `DEFAULT_POSITION_NAME`, chosen because
 * *"'Server' is not referenced by any nav group or server-side gate, so an unspecified role lands on
 * the floor-crew baseline instead of silently inheriting someone else's permissions"*
 * (`ERP-rebuild/src/types/position.ts:58-64`). Fail-closed, applied to a taxonomy.
 */
export async function createEmployment(
  tx: Tx,
  actor: Actor,
  input: CreateEmploymentInput,
): Promise<EmploymentRow> {
  await authorize(tx, actor, 'enrol_staff', { storeId: input.storeId });

  if (ENDED_STATUSES.includes(input.employmentStatus)) {
    throw new EmploymentError(
      `Cannot hire someone as '${input.employmentStatus}' — that status means they have left, and ` +
        'an ended employment needs an end date. Hire them, then end it.',
    );
  }

  // T-612: the person row first (lock order persons -> employments -> org lock, shared with sign-in and endEmployment).
  const statusBefore = await personsRepo.lockAccountStatus(tx, actor.orgId, input.personId);

  // T-754: an EXISTING person who already works at another store is changed for the whole organisation, so adding them here needs the
  // authority over those stores too (`enrol_staff` at each, or `manage_users`), and never over someone whose role outranks the actor.
  const elsewhere = (await employmentRepo.listOpenForPerson(tx, input.personId)).filter((o) => o.storeId !== input.storeId);
  if (elsewhere.length > 0 && !(await can(tx, actor, 'manage_users', { orgId: actor.orgId }))) {
    for (const storeId of new Set(elsewhere.map((o) => o.storeId))) {
      try {
        await authorize(tx, actor, 'enrol_staff', { storeId });
      } catch (err) {
        if (err instanceof AuthorizationError) {
          throw new AuthorizationError(err.message, 'enrol_staff', 'This person already works at another store. Someone who manages staff at both stores has to add them here.');
        }
        throw err;
      }
    }
  }
  await assertNotOutranked(tx, actor, input.personId, 'createEmployment');

  // ⛔ Checked here for a comprehensible message, and enforced by a partial unique index regardless
  // (bible §16.4's principle: the database enforces the rule, the service explains it).
  const open = await employmentRepo.findOpenEmployment(tx, input.personId, input.storeId);
  if (open) {
    throw new EmploymentError(
      `This person already has an open employment at this store (${open.staffCode}). End it before ` +
        'starting a new one — two open employments is how a punch lands on the wrong one.',
    );
  }

  // T-464: the code is ALWAYS allocated (never typed): two people can never be handed one number, and the tablet's Employee ID is unambiguous.
  const staffCode = await employmentRepo.allocateStaffCode(tx, input.storeId, input.personId);
  const employment = await employmentRepo.insertEmployment(tx, {
    orgId: actor.orgId,
    storeId: input.storeId,
    personId: input.personId,
    staffCode,
    employmentStatus: input.employmentStatus,
    startedOn: input.startedOn,
    notes: input.notes ?? null,
    createdBy: actor.personId,
  });

  const { positionIds, primaryPositionId } = await resolvePositions(tx, actor, input);
  await employmentRepo.replaceEmploymentPositions(tx, {
    employmentId: employment.id,
    positionIds,
    primaryPositionId,
  });

  // T-336, Ian's ruling 2026-09-24 — a hire is inert without this: `authorize()` refuses anyone
  // with no active role at all, before it ever looks at a position-sourced grant
  // (`packages/auth/src/authorize.ts`, axis 1), so T-336's whole per-position defaults table would
  // grant nothing to a plain hire without a baseline role to carry it. Guarded, not unconditional —
  // a person hired at a SECOND store who already holds admin/manager/super_admin/staff in this org
  // must never be touched here. `accessRepo.insertRole` is the bare primitive (no revoke-prior-role
  // logic, no elevation logic — see its own doc comment); `assignRoleAsActor`
  // (`packages/auth/src/roles.ts`) is for an explicit admin-initiated role CHANGE and does not apply
  // to a brand-new hire's baseline role.
  //
  // ⛔ Race-safe: `accessRepo.lockOrgAccess` (T-237, DEF-232's shape) serialises this check-then-act
  // per ORG, so two concurrent hires of the same person at two different stores in this org cannot
  // both read "no active role" and both insert — the second waits, then sees the first's row and
  // skips. `insertRole` itself stays a bare primitive with no `on conflict` of its own (its other
  // caller, `createFirstAdmin`, wants a real 23505 if a role somehow already exists there); the lock
  // is what makes the check trustworthy instead of the insert forgiving.
  await accessRepo.lockOrgAccess(tx, actor.orgId);
  if (!(await accessRepo.activeRoleForPerson(tx, input.personId, actor.orgId))) {
    await accessRepo.insertRole(tx, {
      personId: input.personId,
      orgId: actor.orgId,
      role: 'staff',
      grantedBy: actor.personId,
    });
  }

  // T-336 — the auto-role above satisfies authorize()'s axis 1, but a store-scoped capability
  // (`CAPABILITY-MATRIX.md` rule 4) still needs axis 2, a `person_store_scope` row, checked
  // SEPARATELY and ALWAYS. Without this, a fresh hire with a real position grant is refused "no
  // store scope" — role and scope are different axes on purpose (invariant 6), so satisfying one
  // does not imply the other. `source: 'employment'` (SCOPE LIFECYCLE fix, migration 0156) is what
  // lets `endEmployment` later tell "this row exists because of THIS hire" apart from an admin's
  // deliberate grant or the new-admin/new-store fan-out — never overwrites an existing row of any
  // source, so calling it here unconditionally is safe: nothing changes if this hire (e.g. the
  // org's own admin, hired at their own store) already holds scope some other way.
  await accessRepo.grantStoreScope(tx, {
    personId: input.personId,
    storeId: input.storeId,
    grantedBy: actor.personId,
    source: 'employment',
  });
  // T-695 - "All stores" turn-offs reach a newly added store inside grantStoreScope itself (rulings 3+4).

  // T-612 (BOSS ruling 20 Nov): ONLY a person whose account ENDED (T-609, or the 0268 backfill of pre-T-609 leavers) is re-hired as `pending` - a manager activates
  // them again. Anyone else keeps their status: `active` stays active (a franchise owner / manager with no job ever, an administrator, a person with another job) and a
  // `suspended` person stays suspended. A brand-new person is already `pending` (createPerson).
  if (statusBefore === 'ended') await personsRepo.setAccountStatus(tx, actor.orgId, input.personId, ['ended'], 'pending');

  // T-289 moment 3 — a hire applies whatever position defaults the assigned positions carry.
  await reconcilePositionGrants(tx, actor, { personId: input.personId, storeId: input.storeId });

  // T-402 S2 - last, so a refused hire (every throw above) leaves no row, and a rolled-back hire takes it with it.
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'employment.created',
    storeId: input.storeId,
    entityId: employment.id,
    before: null,
    after: {
      personId: input.personId,
      storeId: input.storeId,
      staffCode,
      employmentStatus: input.employmentStatus,
      startedOn: input.startedOn,
    },
    source: input.source ?? 'web',
  });

  return employment;
}

/**
 * ⭐ T-202 / DEF-131. The gap T-154 didn't anticipate: no domain function anywhere created a
 * `persons` row — the only writer in the whole repo was raw SQL in `scripts/dev-seed.ts:102`, and
 * `createEmployment` above requires an existing `personId`. A real onboarding screen cannot work
 * without this.
 *
 * Authorises `enrol_staff` scoped to `input.storeId` — **the same capability `createEmployment`
 * already checks**, not a new one. `storeId` is context for the authorize call only; it is never
 * persisted on `persons` (bible §4.2 — a person has no store of its own, an employment does).
 */
export type CreatePersonInput =
  | { storeId: string; displayName: string; name?: undefined; sameNameConfirmed?: undefined }
  | { storeId: string; name: NameParts; sameNameConfirmed?: boolean; displayName?: undefined };

export async function createPerson(tx: Tx, actor: Actor, input: CreatePersonInput): Promise<PersonRow> {
  await authorize(tx, actor, 'enrol_staff', { storeId: input.storeId });

  // T-438 (master-data form): one string, parts stay NULL, and the same-name guard does NOT run - the v1 load has its own
  // same-person sheet, and a guard here would break it.
  if (input.name === undefined) {
    const displayName = (input.displayName ?? '').trim();
    if (!displayName) throw new EmploymentError('A person needs a name.');
    return personsRepo.insertPerson(tx, { orgId: actor.orgId, displayName, accountStatus: 'pending' }); // T-612: a hire starts pending
  }

  const name = normaliseName(input.name);
  if (!name.lastName || !name.firstName) {
    throw new EmploymentError('A person needs a name.', 'A new person needs both a last name and a first name.');
  }
  const display = formatDisplayName(name);
  // N4: legacy "Maria Santos", new-style "Santos, Maria C." and a typed Santos / Maria share one key. Initials do not count.
  const key = nameKey(`${name.lastName} ${name.firstName}`);
  const match = (await personsRepo.nameCandidates(tx, { orgId: actor.orgId })).find(
    (c) => nameKey(c.displayName) === key,
  );
  if (match && input.sameNameConfirmed !== true) {
    // Name the existing person only to an actor who may read staff where that person works (or who covers the whole org); anyone else
    // learns only that the name is taken - a duplicate check must not become a way to read other branches' staff.
    let mayName = await accessRepo.personCoversWholeOrg(tx, actor.personId, actor.orgId);
    if (!mayName) {
      const held = new Set<string>();
      for (const storeId of await accessRepo.storeIdsForPerson(tx, actor.personId)) {
        if (await can(tx, actor, 'enrol_staff', { storeId })) held.add(storeId);
      }
      const emps = await personsRepo.employmentStoresFor(tx, [match.id]);
      mayName = emps.some((e) => held.has(e.storeId));
    }
    const who = mayName ? `Someone named ${match.displayName}` : 'Someone with this name';
    const reason = `${who} is already in the system. Search for them and pick them, or tick 'This is a different person with the same name'.`;
    throw new EmploymentError(reason, reason);
  }
  const person = await personsRepo.insertPerson(tx, { orgId: actor.orgId, name, accountStatus: 'pending' }); // T-612: a hire starts pending
  if (match) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'person.same_name_confirmed',
      storeId: input.storeId,
      entityId: person.id,
      before: null,
      after: { displayName: display, sameNameConfirmed: true },
      source: 'web',
    });
  }
  return person;
}

/**
 * T-438 S2b. Retype a person's name as last / first / middle (the way a legacy single-string name is fixed, spec N3). Authorises
 * `enrol_staff` at the EMPLOYMENT's store. A terminal is not a person and is refused. The duplicate guard (N4) does not run: this
 * is the same person. Audit carries displayName before/after only (bible row 353).
 */
export async function renamePerson(
  tx: Tx,
  actor: Actor,
  input: { employmentId: string; lastName: string; firstName: string; middleName?: string | null },
): Promise<PersonRow> {
  const employment = await employmentRepo.getEmployment(tx, input.employmentId);
  if (!employment || employment.orgId !== actor.orgId) throw new EmploymentError('That employment was not found.');
  await authorize(tx, actor, 'enrol_staff', { storeId: employment.storeId });
  // T-754: a name belongs to the whole organisation, so the job this rests on must be a current one, and nobody renames a person who outranks them.
  if (employment.endedOn) {
    throw new EmploymentError(`renamePerson: employment ${employment.id} has ended`, 'This person no longer works at this store.');
  }
  await assertNotOutranked(tx, actor, employment.personId, 'renamePerson');
  // T-440 S9 (ii): the screen's own rules, only once the gate has passed.
  assertFieldRules(STAFF_RENAME_RULES, { lastName: input.lastName, firstName: input.firstName });

  const person = await personsRepo.getPersonById(tx, actor.orgId, employment.personId);
  if (!person) throw new EmploymentError('That person was not found.');
  if (person.kind !== 'person') throw new EmploymentError('A terminal has no personal name to change.');

  const name = normaliseName(input);
  if (!name.lastName || !name.firstName) {
    throw new EmploymentError('A person needs a name.', 'A person needs both a last name and a first name.');
  }
  const displayName = await personsRepo.setPersonName(tx, actor.orgId, person.id, name);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'person.renamed',
    storeId: employment.storeId,
    entityId: person.id,
    before: { displayName: person.displayName },
    after: { displayName },
    source: 'web',
  });
  return { ...person, displayName };
}

/**
 * ⭐ T-202. Finds "the same Maria who already works Lipa" so the hire flow can offer the existing
 * person back instead of minting a duplicate — T-154 invariant 8 (one person, two stores, two
 * employments) only works if the UI ever does.
 *
 * `enrol_staff` has store scope (Contract §2), and this call carries no single store to check —
 * a manager searching for someone to hire may cover several. Authorised against **every store the
 * actor covers**, refused only if none of them pass — the same sweep
 * `statutoryDiscounts/authorizeRead` already uses for a store-scoped capability with no one store
 * named.
 */
/** A hire-search hit at the searcher's own stores (or unemployed) is the full row; one who works only elsewhere is name + branch. */
export type PersonSearchHit = PersonRow | { id: string; displayName: string; branches: string[] };

export async function searchPersons(
  tx: Tx,
  actor: Actor,
  input: { query: string },
): Promise<PersonSearchHit[]> {
  const storeIds = await accessRepo.storeIdsForPerson(tx, actor.personId);
  if (storeIds.length === 0) {
    throw new EmploymentError('You have no store scope, so you may not search for staff to hire.');
  }

  // T-402 S2 (A2): each store is asked with the non-logging `can()`; only when none passes is `authorize()` called ONCE
  // on the first store, so a refused search logs one real denial and throws the usual refusal (like trade's authorizeEither).
  let authorized = false;
  const enrolStoreIds: string[] = [];
  for (const storeId of storeIds) {
    if (await can(tx, actor, 'enrol_staff', { storeId })) {
      authorized = true;
      enrolStoreIds.push(storeId);
    }
  }
  if (!authorized) {
    await authorize(tx, actor, 'enrol_staff', { storeId: storeIds[0]! });
    throw new EmploymentError('Not authorized to search staff.');
  }

  // T-435 (bible row 353, Ian 16 Oct): passing on enrol_staff at ONE store must not open every person's record. Someone who works
  // only at branches the searcher does not hold is still FOUND (so a hire does not duplicate them) but as NAME + BRANCH ONLY.
  const rows = await personsRepo.searchPersons(tx, { orgId: actor.orgId, query: input.query });
  if (await accessRepo.personCoversWholeOrg(tx, actor.personId, actor.orgId)) return rows;
  const held = new Set(enrolStoreIds);
  const emps = await personsRepo.employmentStoresFor(tx, rows.map((r) => r.id));
  const out: PersonSearchHit[] = [];
  for (const r of rows) {
    const mine = emps.filter((e) => e.personId === r.id);
    if (mine.length === 0 || mine.some((e) => held.has(e.storeId))) out.push(r);
    else out.push({ id: r.id, displayName: r.displayName, branches: [...new Set(mine.map((e) => e.storeName))] });
  }
  return out;
}

/**
 * End an employment. **Never a delete** — the row, its positions and its punches are the audit
 * trail for everything the person did.
 */
export async function endEmployment(
  tx: Tx,
  actor: Actor,
  input: { employmentId: string; endedOn: string; employmentStatus: EmploymentStatus },
): Promise<EmploymentRow> {
  const existing = await employmentForEnrolment(tx, actor, input.employmentId, 'endEmployment');

  if (!ENDED_STATUSES.includes(input.employmentStatus)) {
    throw new EmploymentError(
      `Ending an employment needs a terminal status (${ENDED_STATUSES.join(' or ')}), not ` +
        `'${input.employmentStatus}'. An end date with a live status is the shape that makes ` +
        '"when did they leave" unanswerable, which is exactly what v1 does.',
    );
  }
  if (input.endedOn < existing.startedOn) {
    throw new EmploymentError(
      `End date ${input.endedOn} is before the start date ${existing.startedOn}.`,
    );
  }

  // T-612: the person row first (a racing sign-in holds it `for share`; lock order persons -> employments -> org lock).
  await personsRepo.lockAccountStatus(tx, existing.orgId, existing.personId);
  // T-407 Inv 21: serialise concurrent ends for the same person BEFORE writing (no lock-order deadlock).
  await employmentRepo.lockPersonEmployments(tx, existing.personId, existing.orgId);

  // T-609: no other open employment in the org means this end switches off the person's whole way in (role, PIN, every
  // scope and grant), so the refusals that protect an organisation's authority run BEFORE anything is written.
  // Re-read under the lock: ending a job that is already closed must not run the revocation (the person may have been re-hired
  // at the same store since, and that new job is the one that would lose its access).
  if ((await employmentRepo.getEmployment(tx, existing.id))?.endedOn) {
    throw new EmploymentError(`endEmployment: employment ${existing.id} already ended`, 'This employment has already ended.');
  }
  const lastJob = (await employmentRepo.countOtherOpenEmployments(tx, existing.personId, existing.orgId, existing.id)) === 0;
  if (lastJob) await refuseIfEndWouldStripAuthority(tx, actor, existing.personId, existing.orgId);

  const closed = await employmentRepo.closeEmployment(tx, input);
  // T-612: ending the person's LAST open job ends the account in the same transaction (employment and status can never disagree).
  if (lastJob) await personsRepo.setAccountStatus(tx, existing.orgId, existing.personId, ['pending', 'active', 'suspended'], 'ended');

  // T-289 moment 5 — ending the employment leaves no open employment at this store, so
  // `wanted` computes empty and every position-sourced row for THIS store is revoked; other
  // stores are untouched (a person may hold two open employments, one per store).
  await reconcilePositionGrants(tx, actor, { personId: existing.personId, storeId: existing.storeId });

  // T-609 (Ian, 19 Nov 2026: "terminating a staff employment must deactivate all its erp and pos access immediately").
  // Supersedes T-336's "a manual scope survives": ending the person's LAST open employment in the org deletes every scope
  // row and revokes every grant, the role and the PIN; while another job remains, only what is tied to THIS store goes
  // (the scope of any source but the role's own `fan_out` materialisation, and grants honoured at this store).
  const revoked = { storeScopes: 0, grants: 0, roles: 0, credentials: 0, badges: 0, sessions: 0 };
  if (lastJob) {
    revoked.storeScopes = await accessRepo.deleteStoreScopesForPerson(tx, existing.personId);
    revoked.grants = await accessRepo.revokeActiveGrantsForPerson(tx, existing.personId, ACCESS_REVOKED_REASON);
    revoked.roles = (await accessRepo.revokeActiveRole(tx, existing.personId, existing.orgId)) ? 1 : 0;
    // Every way in: PIN, Firebase (email) and biometric alike.
    for (const cred of await sessionsRepo.listLiveForPerson(tx, existing.personId)) {
      await sessionsRepo.revokeCredential(tx, { id: cred.id, by: actor.personId, reason: ACCESS_REVOKED_REASON });
      revoked.credentials += 1;
    }
  } else {
    // `fan_out` is the admin role's own materialisation: kept only while the person still holds an administrative role (a demoted
    // ex-admin's stale row must not keep a way in at the ended store).
    const stillAdmin = isAdministrative((await accessRepo.activeRoleForPerson(tx, existing.personId, existing.orgId))?.role);
    revoked.storeScopes = await accessRepo.deleteStoreScopesForPerson(tx, existing.personId, { storeId: existing.storeId, keepSources: stillAdmin ? ['fan_out'] : [] });
    revoked.grants = await accessRepo.revokeActiveGrantsForPerson(tx, existing.personId, ACCESS_REVOKED_REASON, existing.storeId);
  }

  // The ended job's clock badges (card / fingerprint), whatever the store: the terminals drop them on their next mirror sync.
  for (const badge of await attendanceCredentialsRepo.listLiveForEmployment(tx, existing.id)) {
    await attendanceCredentialsRepo.revokeCredential(tx, { id: badge.id, at: new Date(), by: actor.personId, reason: ACCESS_REVOKED_REASON });
    revoked.badges += 1;
  }

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'employment.ended',
    storeId: existing.storeId,
    entityId: existing.id,
    before: { employmentStatus: existing.employmentStatus, endedOn: existing.endedOn },
    after: { employmentStatus: input.employmentStatus, endedOn: input.endedOn, personId: existing.personId },
    source: 'web',
  });

  // T-407 R4 (DEF-649): a person who can no longer sign in loses the sessions they already hold, in THIS transaction -
  // the end and the revocation commit or roll back together (a failure here refuses the whole termination, visibly).
  // The two checks take `for share` on the person's employment rows (R7), so a racing sign-in is either seen here or
  // refused by the closed row.
  let endedSessions = 0;
  let endedAtStore: string | null = null;
  // T-609: the last job's end always signs the person out of everything; the derived check stays as the backstop for the rest.
  if (lastJob || !(await accessRepo.personMaySignInToOrg(tx, existing.personId, existing.orgId))) {
    endedSessions = await sessionsRepo.endAllForPerson(tx, existing.personId, 'revoked');
  } else if (!(await accessRepo.personMaySignInAtStore(tx, existing.personId, existing.storeId))) {
    endedAtStore = existing.storeId;
    endedSessions = await sessionsRepo.endAllForPerson(tx, existing.personId, 'revoked', existing.storeId);
  }
  revoked.sessions = endedSessions;
  if (endedSessions > 0) {
    // Built outside the call: the T-402 S1b static guard reads any `storeId:` inside an append call as the row's store.
    const after = { reason: 'employment_ended', employmentId: existing.id, storeId: endedAtStore, ended: endedSessions };
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'session.ended_all',
      storeId: null,
      entityId: existing.personId,
      before: null,
      after,
      source: 'web',
    });
  }

  // T-609: one row saying what was switched off (counts only; no ids, no PIN material). Built outside the call: the T-402 S1b
  // static guard reads any `storeId:` inside an append call as the row's store.
  const accessAfter = { personId: existing.personId, reach: lastJob ? 'everywhere' : 'this_store', ...revoked };
  if (Object.values(revoked).some((n) => n > 0)) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'employment.access_revoked',
      storeId: existing.storeId,
      entityId: existing.id,
      before: null,
      after: accessAfter,
      source: 'web',
    });
  }

  return closed;
}

const ACCESS_REVOKED_REASON = 'Employment ended.';

/**
 * T-609. Ending someone's last job also revokes their role, so two refusals apply first (both plain sentences, nothing
 * written): (1) rank, the DEF-234 rule - you may not strip a role senior to your own; (2) the lockout guard - the
 * organisation keeps an administrator who can sign in (T-238/T-237's `hasOtherActiveAdminWhoCanSignIn`, under the same org lock).
 */
async function refuseIfEndWouldStripAuthority(tx: Tx, actor: Actor, personId: string, orgId: string): Promise<void> {
  // Lock first, then read: the role read and the last-admin read below are one decision (T-237/T-238 race), for every role.
  await accessRepo.lockOrgAccess(tx, orgId);
  const target = (await accessRepo.activeRoleForPerson(tx, personId, orgId))?.role;
  if (!target || target === 'staff') return;
  const mine = (await accessRepo.activeRoleForPerson(tx, actor.personId, orgId))?.role;
  const may =
    target === 'super_admin' ? await holdsSuperAdminAuthority(tx, actor, mine) : target === 'admin' ? isAdministrative(mine) : isStoreManagerOrAbove(mine);
  if (!may) {
    throw new EmploymentError(
      `endEmployment: refusing - person ${personId} holds '${target}', which outranks '${mine ?? 'no role'}'`,
      `This person is ${target === 'manager' ? 'a manager' : 'an administrator'}, and ending this job also removes that role, so it needs somebody at least as senior as them.`,
    );
  }
  if (!isAdministrative(target)) return;
  if (!(await accessRepo.hasOtherActiveAdminWhoCanSignIn(tx, orgId, personId))) {
    throw new EmploymentError(
      `endEmployment: refusing - person ${personId} is the organisation's last administrator who can sign in`,
      'This is the only administrator who can sign in. Appoint another administrator with a PIN first, then end this job.',
    );
  }
}

/** Replace the set of positions an employment holds, naming exactly one primary. */
export async function setEmploymentPositions(
  tx: Tx,
  actor: Actor,
  input: { employmentId: string; positionIds: string[]; primaryPositionId: string },
): Promise<void> {
  const existing = await employmentForEnrolment(tx, actor, input.employmentId, 'setEmploymentPositions');

  const resolved = await resolvePositions(tx, actor, {
    personId: existing.personId,
    storeId: existing.storeId,
    positionIds: input.positionIds,
    primaryPositionId: input.primaryPositionId,
    requirePrimary: true,
  });
  await employmentRepo.replaceEmploymentPositions(tx, {
    employmentId: input.employmentId,
    ...resolved,
  });

  // T-289 moment 4 — a positions change reconciles the new set: capabilities the old positions
  // defaulted and the new ones do not are revoked; capabilities the new ones default are granted.
  await reconcilePositionGrants(tx, actor, { personId: existing.personId, storeId: existing.storeId });

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'employment.positions_set',
    storeId: existing.storeId,
    entityId: existing.id,
    before: null,
    after: { personId: existing.personId, positionIds: input.positionIds, primaryPositionId: input.primaryPositionId },
    source: 'web',
  });
}

/** Add or rename a store's own position. ⛔ Canonical positions are not editable by a store. */
export async function upsertStorePosition(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; name: string },
): Promise<PositionRow & { outcome: 'created' | 'reactivated' | 'existing' }> {
  await authorize(tx, actor, 'manage_store_settings', { storeId: input.storeId });

  const name = input.name.trim();
  if (!name) throw new EmploymentError('A position needs a name.');

  const canonical = await employmentRepo.findPositionByName(tx, actor.orgId, null, name);
  if (canonical) {
    throw new EmploymentError(
      `'${name}' is a canonical position and belongs to the organisation, not to a store. ` +
        'It is already available here — assign it rather than redefining it.',
    );
  }

  const existing = await employmentRepo.findPositionByName(tx, actor.orgId, input.storeId, name);
  if (existing && existing.isActive) return { ...existing, outcome: 'existing' };
  if (existing) {
    // DEF-664 - re-adding a retired position re-activates that same row (audited), never a hidden no-op.
    const revived = await employmentRepo.reactivateStorePosition(tx, actor.orgId, existing.id);
    if (!revived) throw new EmploymentError(`Position "${name}" could not be re-activated.`);
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'position.reactivated',
      storeId: input.storeId,
      entityId: existing.id,
      before: { isActive: false },
      after: { isActive: true, name: existing.name },
      source: 'web',
    });
    return { ...revived, outcome: 'reactivated' };
  }

  const created = await employmentRepo.insertStorePosition(tx, {
    orgId: actor.orgId,
    storeId: input.storeId,
    name,
    createdBy: actor.personId,
  });
  return { ...created, outcome: 'created' };
}

export async function listPositions(
  tx: Tx,
  actor: Actor,
  input: { storeId: string },
): Promise<PositionRow[]> {
  return employmentRepo.listPositions(tx, actor.orgId, input.storeId);
}

/** Who is on the roster. Reads `v_active_employments` — there is no stored boolean to read. */
export async function listRoster(tx: Tx, input: { storeId: string }): Promise<RosterRow[]> {
  return employmentRepo.listActiveRoster(tx, input.storeId);
}

/** Seed the canonical six for an org. Idempotent. */
export async function seedCanonicalPositions(tx: Tx, orgId: string): Promise<{ inserted: number }> {
  return employmentRepo.seedCanonical(tx, orgId);
}

// -------------------------------------------------------------------------------------

/**
 * Turn the caller's position intent into a validated `{ positionIds, primaryPositionId }`.
 *
 * T-451: managers/admins use their role; explicit legacy assignments may be cleared.
 * Staff rules:
 *   - nothing given on hire ⇒ the least-privileged default, as primary; edits require a primary;
 *   - a primary outside the assigned set is refused, not silently added — "primary" would
 *     otherwise mean something the list does not say;
 *   - one primary given with no explicit list ⇒ that one, alone.
 */
async function resolvePositions(
  tx: Tx,
  actor: Actor,
  input: { personId: string; storeId: string; positionIds?: string[]; primaryPositionId?: string; requirePrimary?: boolean },
): Promise<{ positionIds: string[]; primaryPositionId: string }> {
  const requested = input.positionIds ?? (input.primaryPositionId ? [input.primaryPositionId] : []);
  const role = await accessRepo.activeRoleForPerson(tx, input.personId, actor.orgId);
  if (role && (role.role === 'manager' || role.role === 'admin' || role.role === 'super_admin')) {
    if (requested.length > 0) throw new EmploymentError('Managers and administrators use their role, not a staff position. Remove the position assignments.');
    return { positionIds: [], primaryPositionId: '' };
  }
  if (input.requirePrimary && input.positionIds?.length === 0) throw new EmploymentError('Choose a primary position for this staff member.');

  if (requested.length === 0) {
    const fallback = await employmentRepo.findPositionByName(tx, actor.orgId, null, DEFAULT_POSITION);
    if (!fallback) {
      throw new EmploymentError(
        `The default position '${DEFAULT_POSITION}' is missing for this organisation — the ` +
          'canonical positions have not been seeded. Seed them before hiring.',
      );
    }
    return { positionIds: [fallback.id], primaryPositionId: fallback.id };
  }

  const unique = [...new Set(requested)];
  const found = await employmentRepo.getPositionsByIds(tx, actor.orgId, unique);
  if (found.length !== unique.length) {
    throw new EmploymentError('One or more positions do not exist in this organisation.');
  }
  for (const p of found) {
    if (p.storeId !== null && p.storeId !== input.storeId) {
      throw new EmploymentError(`Position '${p.name}' belongs to a different store.`);
    }
  }

  const primary = input.primaryPositionId ?? unique[0]!;
  if (!unique.includes(primary)) {
    throw new EmploymentError(
      'The primary position must be one of the assigned positions — a primary the list does not ' +
        'contain is a contradiction, not a shortcut for adding it.',
    );
  }
  return { positionIds: unique, primaryPositionId: primary };
}
