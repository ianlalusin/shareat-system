'use server';

/**
 * Server actions for the staff-onboarding screens. T-202 / DEF-131.
 *
 * Thin adapters: parse `FormData`, call the domain, redirect with a message. ⭐ The actor comes
 * from the session, never the form (T-138) — authorization is `createPerson` / `createEmployment`
 * / `endEmployment` / `setEmploymentPositions` / `upsertStorePosition`'s own first statement, not
 * repeated here. Every mutation runs under the org's RLS principal (`withOrgPrincipal`), the same
 * way the items and commissary-catalogue actions do.
 */
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { STAFF_POSITIONS, STAFF_RENAME } from './typed-forms';
import {
  activateAccount,
  createEmployment,
  createPerson,
  endEmployment,
  reinstateAccount,
  suspendAccount,
  removeStaffPhoto,
  removeStaffSignature,
  renamePerson,
  setEmploymentPositions,
  setGovernmentIds,
  setStatutoryDeductions,
  setStaffPhoto,
  setStaffSignature,
  upsertStorePosition,
  assertFieldRules,
  cancelDeductionAgreement,
  recordDeductionAgreement,
  type CreateEmploymentInput,
} from '@shareat/domain';
import {
  PAYROLL_DEDUCTION_AGREEMENT_RULES,
  STAFF_END_RULES,
  STAFF_HIRE_RULES,
  STAFF_PIN_RULES,
  STAFF_POSITION_RULES,
  STAFF_SUSPEND_RULES,
} from '@shareat/domain/field-rules';
import type { EmploymentStatus } from '@shareat/db/schema';
import { authorize, can, isStoreManagerOrAbove, reopenEmployeeIdPins, reopenPinSignIn, setPin, type Actor } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { accessRepo, auditLogRepo, employmentRepo, refuse, storesRepo, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import { listStores, withOrgPrincipal } from './lib';
import { requireActor } from '../../lib/session';
import { errorMessage as sharedErrorMessage } from '@/lib/constraint-messages';
import { isPresentable } from '../../lib/error-shape';
import { verifyAdminApproval } from '@shareat/auth';
import { loadDestructiveTarget, recordApproval, retypeRefusalError } from '@/lib/destructive';
import { retypeMatches } from '@/lib/retype';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** Repeated fields — one per checked position. */
function strs(fd: FormData, key: string): string[] {
  return fd.getAll(key).map((v) => (typeof v === 'string' ? v.trim() : '')).filter((v) => v.length > 0);
}

/** Strips the throwing function's name and turns a known refusal into a readable sentence —
 *  invariant 1: "the form surfaces createEmployment's refusal as a readable error, not a raw
 *  exception." */
function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = pgMessageOf(err);
  if (/already has an open employment/.test(raw)) return raw;
  if (/needs a terminal status/.test(raw)) return raw;
  if (/before the start date/.test(raw)) return raw;
  if (/primary position must be one of/.test(raw)) return raw;
  if (/is a canonical position/.test(raw)) return raw;
  if (/A person needs a name/.test(raw)) return raw;
  if (/is already in the system\. Search for them/.test(raw)) return raw; // T-438 N4
  if (/has no personal name to change/.test(raw)) return raw;
  if (/store scope, so you may not search/.test(raw)) return raw;
  if (/must be exactly 6 digits/.test(raw)) return raw;
  // ⭐ T-302 — the sentence `setPin` throws dropped "at this store" when the lookup key became
  // org-scoped. ⛔ This regex had to change WITH it: a mapping that still matched the old wording
  // would silently stop matching and fall through to `sharedErrorMessage`, replacing an actionable
  // "pick different digits" with a generic failure. Matched on the stable half of the sentence.
  if (/already in use\. Please choose another/.test(raw)) return raw;
  // ⭐ **DEF-177 was fixed at the source by T-237 (DEF-228), and this mapping outlived its original
  // case.** It used to mean *"that is already this person's own PIN"*: `setPin`'s pre-check refused
  // only a PIN held by a DIFFERENT person, so re-entering your own reached the unique index and
  // raised a raw Postgres message. `setPin` now retires the person's own live PIN — ⭐ **since
  // T-302 org-wide, not "for that store"** — BEFORE inserting the new one, and the index is partial
  // on `revoked_at is null`, so re-issuing the same six digits succeeds; this branch can no longer
  // be the same person's PIN at any branch.
  //
  // ⚠️ **Kept, because one path still reaches it**: two administrators issuing the same digits, to
  // two different people, at the same store, in the same moment — the pre-check reads before either
  // insert, so both pass it and the index refuses the second. Rare, real, and the sentence now says
  // what actually happened instead of describing a case that can no longer occur.
  if (/person_credentials_lookup_hash_unique/.test(raw)) {
    // ⭐ T-302 — no longer "at this store": the index is org-wide now, so the race is two admins
    // issuing the same digits to two different people anywhere in the business, in the same moment.
    return 'That PIN was just taken — try another.';
  }
  return sharedErrorMessage(err);
}

/**
 * ⭐ Contract §3. Find-or-create the person, then hire — ONE transaction, so a person created here
 * is never left with no employment to show for it if the employment half fails (a second open
 * employment at this store, most commonly).
 */
export async function hireAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff/hire');
  const storeId = str(formData, 'storeId');
  // Each existing-person radio carries `existing:<personId>` as its OWN value — a shared literal
  // "existing" value could not tell two search results apart once more than one existed.
  const personChoiceRaw = str(formData, 'personChoice');
  const isExisting = personChoiceRaw.startsWith('existing:');
  const existingPersonId = isExisting ? personChoiceRaw.slice('existing:'.length) : '';
  // T-438: a new person is typed as last / first / middle name; the "new person" radio is gone.
  const lastName = str(formData, 'lastName');
  const firstName = str(formData, 'firstName');
  const middleName = str(formData, 'middleName');
  const sameNameConfirmed = formData.get('sameNameConfirmed') !== null && str(formData, 'sameNameConfirmed') !== 'false';
  const typed = lastName !== '' || firstName !== '' || middleName !== '';
  const employmentStatus = str(formData, 'employmentStatus') as EmploymentStatus;
  const startedOn = str(formData, 'startedOn');
  const positionIds = strs(formData, 'positionIds');
  const primaryPositionId = str(formData, 'primaryPositionId');

  // T-440: the start date's rule is the one the screen shows live.
  try {
    // S9 (iii): judged only once the actor holds the gate; capability copied from createEmployment's first authorize().
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'enrol_staff', { storeId })) assertFieldRules(STAFF_HIRE_RULES, formData);
    });
  } catch (err) {
    return await redirectWithFlash('/staff/hire', { store: storeId }, { error: errorMessage(err) });
  }

  // N5: picked AND typed is refused, never guessed; neither is refused; one half of a name is refused.
  if (isExisting && (lastName !== '' || firstName !== '')) {
    return await redirectWithFlash('/staff/hire', { store: storeId }, { error: 'You picked a person from the search and also typed a new name. Keep only one.' });
  }
  if (!isExisting && !typed) {
    return await redirectWithFlash('/staff/hire', { store: storeId }, { error: 'Pick a person from the search, or type their last and first name.' });
  }
  if (isExisting && !existingPersonId) {
    return await redirectWithFlash('/staff/hire', { store: storeId }, { error: 'Pick which existing person to hire.' });
  }
  if (!isExisting && (lastName === '' || firstName === '')) {
    return await redirectWithFlash('/staff/hire', { store: storeId }, { error: 'A new person needs both a last name and a first name.' });
  }

  // ⚠️ A "primary" radio checked without its checkbox is a UI slip, not a rejection — the person
  // clearly meant that one included. Reconciled here rather than surfaced as `resolvePositions`'s
  // own refusal, which exists for a genuinely CONTRADICTORY submission, not a missed tick.
  const resolvedPositionIds =
    primaryPositionId && !positionIds.includes(primaryPositionId)
      ? [...positionIds, primaryPositionId]
      : positionIds;

  let employmentId = '';
  try {
    const employment = await withOrgPrincipal(actor.orgId, async (tx) => {
      const personId = isExisting
        ? existingPersonId
        : (await createPerson(tx, actor, { storeId, name: { lastName, firstName, middleName }, sameNameConfirmed })).id;

      const input: CreateEmploymentInput = {
        storeId,
        personId,
        employmentStatus,
        startedOn,
        ...(resolvedPositionIds.length > 0 ? { positionIds: resolvedPositionIds } : {}),
        ...(primaryPositionId ? { primaryPositionId } : {}),
      };
      return createEmployment(tx, actor, input);
    });
    employmentId = employment.id;
  } catch (err) {
    return await redirectWithFlash('/staff/hire', { store: storeId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Hired.' });
}

export async function setPositionsAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const positionIds = strs(formData, 'positionIds');
  // ⚠️ Unlike `createEmployment`'s `CreateEmploymentInput`, `setEmploymentPositions`'s
  // `primaryPositionId` is REQUIRED, not optional — so a submission with positions checked but no
  // primary radio picked defaults to the first checked one here, in the UI, rather than reaching
  // `resolvePositions` as an empty string (which is neither nullish, so its own `??` default never
  // fires, nor a member of the assigned set, so it would be refused as a contradiction it never was).
  const primaryPositionId = str(formData, 'primaryPositionId') || positionIds[0] || '';

  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      setEmploymentPositions(tx, actor, { employmentId, positionIds, primaryPositionId }),
    );
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, STAFF_POSITIONS, employmentId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Positions saved.' });
}

export async function endEmploymentAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const endedOn = str(formData, 'endedOn');
  const employmentStatus = str(formData, 'employmentStatus') as EmploymentStatus;

  try {
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const target = await loadDestructiveTarget(actor, 'employment', employmentId, ['enrol_staff']);
    assertFieldRules(STAFF_END_RULES, formData);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(formData, 'adminPin'), capability: 'enrol_staff' });
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await endEmployment(tx, actor, { employmentId, endedOn, employmentStatus });
      await recordApproval(tx, actor, approval, { capability: 'enrol_staff', entityType: 'employment', entityId: employmentId, storeId: target.storeId });
    });
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Employment ended. The record stays visible.' });
}

/** T-612: pending -> active. A plain step (nothing is lost by it); who may do it is `activateAccount`'s own decision. */
export async function activateAccountAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => activateAccount(tx, actor, { employmentId }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Account activated. They can sign in with their PIN.' });
}

/** T-612: active -> suspended. T-412 Tier R: the person's name is retyped; the server compares it with the name IT loads. Ends every open session in the same transaction. */
export async function suspendAccountAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const reason = str(formData, 'reason');
  try {
    const target = await loadDestructiveTarget(actor, 'employment', employmentId, ['enrol_staff', 'manage_users']);
    assertFieldRules(STAFF_SUSPEND_RULES, formData);
    if (!retypeMatches(str(formData, 'confirmName'), target.name ?? '')) throw retypeRefusalError(target.name ?? '');
    await withOrgPrincipal(actor.orgId, (tx) => suspendAccount(tx, actor, { employmentId, reason }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Account suspended. Their role and access are kept, paused, and they are signed out.' });
}

/** T-612: suspended -> active, with exactly the rights they had. */
export async function reinstateAccountAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => reinstateAccount(tx, actor, { employmentId }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Account reinstated.' });
}

/**
 * T-217 / DEF-174. `setPin` (`packages/auth/src/sessions.ts`) has no `authorize()` call of its
 * own — it sits one layer below the domain, alongside `signInWithPin`, which correctly has no
 * actor yet to check. Issuing or re-issuing a person's sign-in credential is a "granting system
 * access" action, so this gates on `enrol_staff` (the same capability hiring already uses) rather
 * than shipping it ungated.
 */
const SUPER_ONLY = 'Only a super administrator can set a super administrator’s PIN.';

/** T-412 audit M5: a super_admin target's PIN may only be set by a super_admin (else an admin could choose it and approve in their place). */
async function requireSuperForSuperTarget(tx: Tx, actor: { personId: string; orgId: string }, targetPersonId: string): Promise<void> {
  const target = await accessRepo.activeRoleForPerson(tx, targetPersonId, actor.orgId);
  if (target?.role !== 'super_admin') return;
  const mine = await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId);
  if (mine?.role !== 'super_admin') throw refuse(`issuePin: actor ${actor.personId} is not a super_admin and the target ${targetPersonId} is`, SUPER_ONLY);
}

const MANAGER_PIN_ADMIN_ONLY = 'Only an administrator can set this person’s PIN. Ask an administrator.';

/** T-603 S1: a refused PIN set, written in its own transaction after the refused one has ended. Never throws. No PIN in the payload. */
async function recordPinSetRefused(actor: Actor, targetPersonId: string, storeId: string, targetRole: string | undefined): Promise<void> {
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      auditLogRepo.append(tx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'credential.pin_set_refused',
        storeId,
        entityId: targetPersonId,
        before: null,
        after: { targetRole },
        source: 'web',
      }),
    );
  } catch (err) {
    logger.error({ kind: 'fault', errorName: err instanceof Error ? err.name : typeof err }, 'staff: could not record a refused PIN set');
  }
}

export async function issuePinAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const pin = str(formData, 'pin');
  // T-667 S5: the Tablets page issues PINs from its staff list and lands back there. ONE allow-listed address, never an address taken from the form.
  const back = str(formData, 'returnTo') === '/settings/tablets' ? '/settings/tablets' : `/staff/${employmentId}`;

  // Set inside the transaction when the PIN rule refuses; the row is written after that transaction has ended.
  let refused = null as { personId: string; storeId: string; targetRole: string | undefined } | null;
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const employment = await employmentRepo.getEmployment(tx, employmentId);
      if (!employment || employment.orgId !== actor.orgId) {
        throw new Error('That employment does not exist.');
      }
      await authorize(tx, actor, 'enrol_staff', { storeId: employment.storeId });
      assertFieldRules(STAFF_PIN_RULES, formData);
      // T-412 / T-603 S1: one ladder (`ROLE_RANK`). A manager's or administrator's PIN approves destructive actions, so setting
      // it is administrator work (`manage_users`), except a manager resetting their own. Runs BEFORE `setPin`: a refusal changes nothing.
      const targetRole = (await accessRepo.activeRoleForPerson(tx, employment.personId, actor.orgId))?.role;
      const ownManagerPin = targetRole === 'manager' && employment.personId === actor.personId;
      if (isStoreManagerOrAbove(targetRole) && !ownManagerPin && !(await can(tx, actor, 'manage_users', {}))) {
        refused = { personId: employment.personId, storeId: employment.storeId, targetRole };
        throw refuse(`issuePin: actor ${actor.personId} lacks manage_users for ${targetRole} target ${employment.personId}`, MANAGER_PIN_ADMIN_ONLY);
      }
      try {
        await requireSuperForSuperTarget(tx, actor, employment.personId);
      } catch (err) {
        refused = { personId: employment.personId, storeId: employment.storeId, targetRole };
        throw err;
      }
      // ⭐ T-302 — `orgId` from the ACTOR, never from the form (T-231). It is also already known
      // to equal the employment's org: the guard three lines up refused `employment.orgId !==
      // actor.orgId`, so the two cannot disagree here.
      await setPin(tx, {
        orgId: actor.orgId,
        personId: employment.personId,
        storeId: employment.storeId,
        pin,
        actorPersonId: actor.personId,
      });
    });
  } catch (err) {
    if (refused) await recordPinSetRefused(actor, refused.personId, refused.storeId, refused.targetRole);
    return await redirectWithFlash(back, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(back, {}, { ok: 'Sign-in PIN issued.' });
}

/** T-438 S2b - retype a person's name as last / first / middle. Writes the parts and display_name together; audit `person.renamed`. */
export async function renamePersonAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      renamePerson(tx, actor, {
        employmentId,
        lastName: str(formData, 'lastName'),
        firstName: str(formData, 'firstName'),
        middleName: str(formData, 'middleName'),
      }),
    );
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, STAFF_RENAME, employmentId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Name saved.' });
}

/** T-190 - SSS / PhilHealth / Pag-IBIG / TIN. A blank box clears that number; an agency with no number is not deducted on the payslip. T-636: plus the three Deduct ticks. */
export async function setGovernmentIdsAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const employment = await employmentRepo.getEmployment(tx, employmentId);
      if (!employment || employment.orgId !== actor.orgId) {
        throw new Error('That employment does not exist.');
      }
      await setGovernmentIds(tx, actor, {
        personId: employment.personId,
        storeId: employment.storeId,
        sssNo: str(formData, 'sssNo'),
        philhealthNo: str(formData, 'philhealthNo'),
        pagibigNo: str(formData, 'pagibigNo'),
        tin: str(formData, 'tin'),
      });
      // T-636: the three Deduct ticks, saved with the numbers (same right, same transaction). Only when the form carries them: an unticked checkbox is absent
      // from the form, so the marker tells "unticked" apart from "this form has no ticks".
      if (formData.get('statutoryTicks') === '1') {
        await setStatutoryDeductions(tx, actor, {
          personId: employment.personId,
          storeId: employment.storeId,
          deductSss: formData.get('deductSss') === 'on',
          deductPhilhealth: formData.get('deductPhilhealth') === 'on',
          deductPagibig: formData.get('deductPagibig') === 'on',
        });
      }
    });
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Government numbers saved.' });
}

/**
 * T-412 (Ian Q1 "a", recommended): Staff issues a PIN to ANY administrator, including one who signs in by email only and has
 * no employment page. That PIN is how an administrator approves a destructive action (Tier P). Gated on `manage_users`
 * (admin work: whoever can set an administrator's PIN could otherwise approve in their place). The target must be an active
 * administrator of THIS organisation and `storeId` a store of it - `setPin` records the store the PIN was issued at; it
 * grants no access there. Same one-PIN-per-person rule as `issuePinAction`.
 */
export async function issueAdminPinAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const personId = str(formData, 'personId');
  const storeId = str(formData, 'storeId');
  const pin = str(formData, 'pin');

  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await authorize(tx, actor, 'manage_users', {});
      assertFieldRules(STAFF_PIN_RULES, formData);
      if (!UUID_SHAPE.test(personId) || !(await accessRepo.personIsActiveAdmin(tx, actor.orgId, personId))) {
        throw refuse(`issueAdminPin: ${personId} is not an active administrator of org ${actor.orgId}`, 'That person is not an active administrator.');
      }
      if (!UUID_SHAPE.test(storeId) || !(await storesRepo.getById(tx, actor.orgId, storeId))) {
        throw refuse(`issueAdminPin: store ${storeId} is not a store of org ${actor.orgId}`, 'Pick a store.');
      }
      await requireSuperForSuperTarget(tx, actor, personId);
      await setPin(tx, { orgId: actor.orgId, personId, storeId, pin, actorPersonId: actor.personId });
    });
  } catch (err) {
    return await redirectWithFlash('/staff', storeId ? { store: storeId } : {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/staff', { store: storeId }, { ok: 'Administrator PIN issued.' });
}

export async function upsertStorePositionAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const storeId = str(formData, 'storeId');
  const name = str(formData, 'name');

  let outcome: string | undefined;
  try {
    outcome = (
      await withOrgPrincipal(actor.orgId, async (tx) => {
        // S9 (iii): judged only once the actor holds the gate; capability copied from upsertStorePosition's first authorize().
        if (await can(tx, actor, 'manage_store_settings', { storeId })) assertFieldRules(STAFF_POSITION_RULES, formData);
        return upsertStorePosition(tx, actor, { storeId, name });
      })
    )?.outcome;
  } catch (err) {
    return await redirectWithFlash('/staff', { view: 'positions', store: storeId }, { error: errorMessage(err) });
  }
  const verb = outcome === 'reactivated' ? 're-activated' : outcome === 'existing' ? 'already exists' : 'added';
  return await redirectWithFlash('/staff', { view: 'positions', store: storeId }, { ok: `Position "${name}" ${verb}.` });
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * T-395 S2 (R5, R6). A manager reopens a store whose PIN sign-in the daily budget stopped.
 * ⭐ The actor comes from the session; `storeId` is only the resource. `reopenPinSignIn`'s first
 * statement is `authorize(enrol_staff, { storeId })`, so nothing is repeated here.
 */
export async function reopenPinSignInAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const storeId = str(formData, 'storeId');
  if (!UUID_SHAPE.test(storeId)) {
    return await redirectWithFlash('/staff', {}, { error: 'Pick a store to reopen PIN sign-in for.' });
  }

  let reopened: boolean;
  try {
    reopened = (await withOrgPrincipal(actor.orgId, (tx) => reopenPinSignIn(tx, actor, storeId))).reopened;
  } catch (err) {
    return await redirectWithFlash('/staff', { store: storeId }, { error: errorMessage(err) });
  }
  const name = (await listStores(actor.orgId)).find((s) => s.id === storeId)?.name ?? 'this store';
  const message = reopened
    ? `PIN sign-in reopened at ${name}.`
    : `PIN sign-in was not stopped at ${name}. Nothing changed.`;
  return await redirectWithFlash('/staff', { store: storeId }, { ok: message });
}

/**
 * T-761 (1.6b). A manager clears the wrong-PIN stop on ONE person's Employee ID (the clock's pause and the daily ceiling the clock and the till share), from that person's staff page.
 * The actor comes from the session; the store and the ID come from the EMPLOYMENT row, never the form. `reopenEmployeeIdPins` is the gate (`enrol_staff` at that store).
 */
export async function reopenEmployeeIdPinsAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const back = `/staff/${employmentId}`;
  let cleared = false;
  try {
    cleared = (
      await withOrgPrincipal(actor.orgId, async (tx) => {
        const employment = await employmentRepo.getEmployment(tx, employmentId);
        if (!employment || employment.orgId !== actor.orgId) throw new Error('That employment does not exist.');
        return reopenEmployeeIdPins(tx, actor, { storeId: employment.storeId, staffCode: employment.staffCode });
      })
    ).cleared;
  } catch (err) {
    return await redirectWithFlash(back, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(back, {}, { ok: cleared ? 'Wrong-PIN stop cleared for this Employee ID.' : 'Nothing was stopped for this Employee ID. Nothing changed.' });
}

// ---------------------------------------------------------------------------------------------------------------------
// T-434 - staff photo and signature. Thin adapters: the file part and the ids come from the form, the ACTOR from the session,
// and every gate (enrol_staff at the store, no self-service, PNG-only signature, audit) is the domain function's own.
// The signature arrives as a file part drawn on the pad, never a data URL.
// ---------------------------------------------------------------------------------------------------------------------

async function filePart(fd: FormData, key: string): Promise<{ contentType: string; bytes: Uint8Array } | null> {
  const f = fd.get(key);
  if (!(f instanceof File) || f.size === 0) return null;
  return { contentType: f.type, bytes: new Uint8Array(await f.arrayBuffer()) };
}

export async function setStaffPhotoAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    // T-441: the control's uploaded id is claimed by setStaffPhoto AFTER its gates. With JavaScript off the File's bytes go to
    // setStaffPhoto's own bytes path, which uploads only after those gates - so a refused save never leaves orphan bytes in storage.
    const posted = str(formData, 'photoFileId');
    const part = posted ? null : await filePart(formData, 'photo');
    if (!posted && !part) throw new Error('Choose or take a photo first.');
    await withOrgPrincipal(actor.orgId, (tx) => setStaffPhoto(tx, actor, posted ? { employmentId, fileId: posted } : { employmentId, ...part! }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Photo saved.' });
}

export async function removeStaffPhotoAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => removeStaffPhoto(tx, actor, { employmentId }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Photo removed.' });
}

export async function setStaffSignatureAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const personId = str(formData, 'personId');
  try {
    const part = await filePart(formData, 'signature');
    if (!part) throw new Error('Draw the signature first.');
    await withOrgPrincipal(actor.orgId, (tx) => setStaffSignature(tx, actor, { personId, ...part }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Signature saved.' });
}

export async function removeStaffSignatureAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  const personId = str(formData, 'personId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => removeStaffSignature(tx, actor, { personId }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Signature removed.' });
}

/**
 * T-519 R7: record that the employee signed an agreement to repay a charge from pay. The person and store are the EMPLOYMENT's, read
 * from the database (never from the form); the domain re-checks the right, the recorder, the charge and the scan.
 */
export async function recordDeductionAgreementAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    const fileId = str(formData, 'scanFileId');
    if (!fileId) throw new Error('Upload the scan of the signed paper first.');
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const emp = await employmentRepo.getEmployment(tx, employmentId);
      if (!emp || emp.orgId !== actor.orgId) throw new Error('That employment could not be found.');
      if (await can(tx, actor, 'run_payroll', { storeId: emp.storeId })) assertFieldRules(PAYROLL_DEDUCTION_AGREEMENT_RULES, formData);
      await recordDeductionAgreement(tx, actor, {
        personId: emp.personId,
        storeId: emp.storeId,
        sourceEntryId: str(formData, 'sourceEntryId'),
        amount: str(formData, 'amount'),
        perPayrollLimit: str(formData, 'perPayrollLimit'),
        noticeGivenAt: str(formData, 'noticeGivenAt'),
        employeeExplanation: str(formData, 'employeeExplanation'),
        signedOn: str(formData, 'signedOn'),
        evidenceFileId: fileId,
      });
    });
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Agreement recorded. Payroll can now recover this charge, within the limits set here.' });
}

/** T-519 R7: cancels an active agreement. The charge goes back to "waiting for a signed agreement"; what was already repaid stays repaid. */
export async function cancelDeductionAgreementAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/staff');
  const employmentId = str(formData, 'employmentId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => cancelDeductionAgreement(tx, actor, { agreementId: str(formData, 'agreementId'), reason: str(formData, 'reason') }));
  } catch (err) {
    return await redirectWithFlash(`/staff/${employmentId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/staff/${employmentId}`, {}, { ok: 'Agreement cancelled. The charge is waiting for a signed agreement again.' });
}
