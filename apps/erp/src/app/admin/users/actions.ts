'use server';

/**
 * Server actions for user/role management. T-219 / DEF-167.
 *
 * Thin adapters, exactly like `apps/erp/src/app/staff/actions.ts`: parse `FormData`, call the
 * gated function, redirect with a message. ⭐ The actor comes from the session, never the form
 * (T-138, `tests/unit/no-client-supplied-actor.test.ts`).
 *
 * ⚠️ **The authorization for role assignment is NOT written here.** It lives in
 * `assignRoleAsActor` (`packages/auth/src/roles.ts`) — the `authorize()` call, the §C.1 authority
 * chain and both lockout guards — precisely so it cannot be skipped by a second caller. This file
 * would be the wrong home for it: a rule in one route file is a rule the next route file misses,
 * which is how DEF-180 happened. Scope and grant writes are gated here because they have no
 * equivalent orchestration layer and `accessRepo` deliberately holds no capability knowledge.
 */
import { accessRepo } from '@shareat/db';
import { applyPermissionReset, assertFieldRules, setPersonPermission } from '@shareat/domain';
import { parseResetItems } from '../permissions/parse';
import {
  ADMIN_ASSIGN_ROLE_RULES,
  ADMIN_BLOCK_CAPABILITY_RULES,
  ADMIN_INVITE_RULES,
  ADMIN_LINK_FIREBASE_RULES,
  ADMIN_UNLINK_RULES,
} from '@shareat/domain/field-rules';
import {
  assignRoleAsActor,
  authorize,
  can,
  capabilityTitle,
  inviteEmailLogin,
  linkFirebaseCredential,
  newPasswordLink,
  resetApprovalPinCap,
  unlinkCredential,
  type Capability,
  type Role,
} from '@shareat/auth';
import { revalidatePath } from 'next/cache';
import { createLoginInviteDriver } from '@shareat/sync-firestore';
import { withOrgPrincipal } from './lib';
import { clearSessionCookie, requireActor } from '../../../lib/session';
import { errorMessage as sharedErrorMessage } from '@/lib/constraint-messages';
import { isPresentable } from '../../../lib/error-shape';
import { redirectWithFlash } from '@/lib/flash';
import { loadDestructiveTarget, retypeRefusalError } from '@/lib/destructive';
import { retypeMatches } from '@/lib/retype';
import { destructiveTargetsRepo, goneSentence, refuse } from '@shareat/db';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** A presentable error (every `authorize()` denial and every `roles.ts`/`recordGone` throw among
 *  them) already carries its own sentence — S2/S2b's, or the better ones S7 moved into `roles.ts`
 *  — and wins first. Otherwise, turn a known refusal into a readable sentence rather than leaking
 *  a function name or a raw Postgres message at the presentation edge. */
function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = err instanceof Error ? err.message : String(err);
  // T-237 — the unique index is GLOBAL, not per-organisation, so this also fires when the uid is
  // live in another org. ⛔ The sentence stays vague on purpose: naming the person, or even the
  // organisation, would disclose another franchise's staff to an administrator who cannot see them.
  if (/person_credentials_external_id_unique/.test(raw)) {
    return 'That Firebase account is already linked to somebody. Unlink it there first, then link it here.';
  }
  return sharedErrorMessage(err);
}

/**
 * ⭐ The whole point of T-219. Everything that decides whether this is allowed is inside
 * `assignRoleAsActor`; this function only reports the outcome in words a human can act on.
 */
export async function assignRoleAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const role = str(formData, 'role') as Role;

  let message = 'Role updated.';
  try {
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): judged only once the actor holds the gate; capability copied from assignRoleAsActor's first authorize().
      if (await can(tx, actor, 'manage_users', {})) assertFieldRules(ADMIN_ASSIGN_ROLE_RULES, formData);
      return assignRoleAsActor(tx, actor, { personId, role });
    });
    // Say what else the write did, rather than letting a materialisation, an elevation or a
    // revocation be invisible — all three are real rows this person's org now holds differently
    // (§C.2, §B.1, and T-248 / DEF-237). Each clause names its own verb so the sentence stays
    // correct however many of the three fire together.
    const extras: string[] = [];
    if (result.materialisedStoreIds.length > 0) {
      extras.push(`granted store scope for ${result.materialisedStoreIds.length} store(s)`);
    }
    if (result.elevatedGrants.length > 0) {
      extras.push(`granted ${result.elevatedGrants.length} elevated capability grant(s), because this org has no admin`);
    }
    if (result.revokedElevatedGrants.length > 0) {
      const affected = new Set(result.revokedElevatedGrants.map((g) => g.personId)).size;
      extras.push(
        `revoked ${result.revokedElevatedGrants.length} temporary grant(s) from ${affected} ` +
          `manager(s), now that this org has an administrator`,
      );
    }
    message = extras.length > 0 ? `Role updated, and ${extras.join(', and ')}.` : message;
  } catch (err) {
    return await redirectWithFlash(`/admin/users/${personId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/admin/users/${personId}`, {}, { ok: message });
}

export async function setStoreScopeAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const storeId = str(formData, 'storeId');
  const granted = str(formData, 'granted') === 'true';

  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await authorize(tx, actor, 'manage_users', {});
      // Even an org-scoped capability must not write a scope row for another org's store —
      // `accessRepo` has the check already (`storeBelongsToOrg`), used here for the same reason
      // `authorize()` uses it: a storeId arriving from a form is not evidence of anything.
      const inOrg = await accessRepo.storeBelongsToOrg(tx, storeId, actor.orgId);
      if (!inOrg) throw new Error('That store does not belong to this organisation.');

      if (granted) {
        // T-336 SCOPE LIFECYCLE fix, migration 0156 — 'manual' always wins, including over an
        // 'employment' row: a human explicitly ticking this box must survive that hire ending.
        await accessRepo.grantStoreScope(tx, { personId, storeId, grantedBy: actor.personId, source: 'manual' });
      } else {
        // T-412 Tier R: removing scope needs the PERSON's name retyped; adding scope is the safe direction and needs none.
        const target = await destructiveTargetsRepo.targetOf(tx, actor.orgId, 'person', personId);
        if (!target) throw refuse(`person ${personId} does not exist in org ${actor.orgId}`, goneSentence('person'));
        if (!retypeMatches(str(formData, 'confirmName'), target.name ?? '')) throw retypeRefusalError(target.name ?? '');
        await accessRepo.revokeStoreScope(tx, personId, storeId);
      }
    });
  } catch (err) {
    return await redirectWithFlash(`/admin/users/${personId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(
    `/admin/users/${personId}`,
    {},
    { ok: granted ? 'Store added to this person’s scope.' : 'Store removed from this person’s scope.' },
  );
}

/**
 * T-237 / DEF-224 — link a Firebase account to this person.
 *
 * ⛔ The form supplies a **uid**, which is a target's credential, never an actor: the actor is the
 * session's, as everywhere else on this screen. The gate and every rule live in
 * `linkFirebaseCredential`; this is the adapter.
 */
export async function linkFirebaseAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const uid = str(formData, 'uid');

  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): judged only once the actor holds the gate; capability copied from linkFirebaseCredential's first authorize().
      if (await can(tx, actor, 'manage_users', {})) assertFieldRules(ADMIN_LINK_FIREBASE_RULES, formData);
      return linkFirebaseCredential(tx, actor, { personId, uid });
    });
  } catch (err) {
    return await redirectWithFlash(`/admin/users/${personId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/admin/users/${personId}`, {}, { ok: 'Email account linked. They can sign in with it now.' });
}

/**
 * T-759 (DEF-1065) — what the Invite and New link forms get back. ⛔ The link lives ONLY in this return value, which the client form
 * holds in its own state: never in a URL, a flash cookie, a log or an audit row, and a reload loses it on purpose.
 */
export type InviteActionState =
  | { readonly kind: 'link'; readonly link: string }
  | { readonly kind: 'no-link'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

/** T-759 — an administrator makes this person's email login and gets a set-password link to hand over. The gate and every rule live in `inviteEmailLogin`. */
export async function inviteLoginAction(formData: FormData): Promise<InviteActionState> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const email = str(formData, 'email');
  try {
    // Judged only once the actor holds the gate, as linkFirebaseAction does (T-440 S9).
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'manage_users', {})) assertFieldRules(ADMIN_INVITE_RULES, formData);
    });
    const result = await inviteEmailLogin(actor, createLoginInviteDriver(), { personId, email });
    revalidatePath(`/admin/users/${personId}`);
    if (result.link === null) return { kind: 'no-link', message: 'Login made. The link could not be made; press New link.' };
    return { kind: 'link', link: result.link };
  } catch (err) {
    return { kind: 'error', message: errorMessage(err) };
  }
}

/** T-759 — a fresh link for an invited login that has never been used. Refused once the person has signed in. */
export async function newLinkAction(formData: FormData): Promise<InviteActionState> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  try {
    const { link } = await newPasswordLink(actor, createLoginInviteDriver(), { personId });
    return { kind: 'link', link };
  } catch (err) {
    return { kind: 'error', message: errorMessage(err) };
  }
}

/**
 * T-237 / DEF-224 — unlink a credential and end that person's sessions.
 *
 * ⭐ The count comes back from the domain and is REPORTED, never assumed: "signed out of 2
 * sessions" is the difference between a revocation somebody can trust and one they have to go and
 * check. Bible §15.6.
 */
export async function unlinkCredentialAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const credentialId = str(formData, 'credentialId');
  // T-239 / DEF-229. Trimmed and refused by the domain, so this screen and `/staff`'s revoke form
  // cannot drift apart on what counts as blank.
  const reason = str(formData, 'reason');

  let ended = 0;
  try {
    // T-412 Tier R: the person retypes the account holder's name; the server compares it with the name IT loads.
    const target = await loadDestructiveTarget(actor, 'person_credential', credentialId, ['manage_users']);
    assertFieldRules(ADMIN_UNLINK_RULES, formData);
    if (!retypeMatches(str(formData, 'confirmName'), target.name ?? '')) throw retypeRefusalError(target.name ?? '');
    const result = await withOrgPrincipal(actor.orgId, (tx) =>
      unlinkCredential(tx, actor, { personId, credentialId, reason }),
    );
    ended = result.sessionsEnded;

    // ⭐ Unlinking your own credential ended your own session server-side, so the cookie in this
    // browser is now a dead token. Clearing it makes the next page load a clean redirect to
    // `/sign-in` instead of one that resolves nothing and then redirects anyway — and it is the
    // same discipline `signOutAction` follows: the browser forgetting is not the session ending, so
    // this line is hygiene AFTER the real revocation, never instead of it.
    if (actor.personId === personId) await clearSessionCookie();
  } catch (err) {
    return await redirectWithFlash(`/admin/users/${personId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(
    `/admin/users/${personId}`,
    {},
    {
      ok:
        ended === 0
          ? 'Unlinked. They had no live session to end.'
          : `Unlinked, and signed out of ${ended} live session${ended === 1 ? '' : 's'}.`,
    },
  );
}

/**
 * T-416 / DEF-653 - an administrator clears a person's administrator-PIN approval cap. A plain button (not a Tier P action).
 * The actor is the session's; the gate (`manage_users`), the no-self-clear rule and the audit row live in `resetApprovalPinCap`.
 */
export async function resetApprovalPinCapAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  let cleared = false;
  try {
    ({ cleared } = await withOrgPrincipal(actor.orgId, (tx) => resetApprovalPinCap(tx, actor, personId)));
  } catch (err) {
    return await redirectWithFlash(`/admin/users/${personId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(
    `/admin/users/${personId}`,
    {},
    { ok: cleared ? 'Cleared. They can approve with an administrator PIN again.' : 'Nothing to clear: they are not capped.' },
  );
}

/**
 * T-695 - one switch on the person's Permissions table. Everything that decides whether it is allowed (the grant_capability gate, self, a Super admin, an Admin needing a Super admin,
 * the reason) is inside `setPersonPermission` and the grant / block / unblock functions it calls; this only reads the form and reports the outcome.
 */
export async function setPersonPermissionAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const storeId = str(formData, 'storeId');
  const capability = str(formData, 'capability') as Capability;
  const where = str(formData, 'where') === 'all' ? 'all' : 'here';
  const on = str(formData, 'on') === 'true';
  const back = `/admin/users/${personId}`;
  const nav = storeId ? { store: storeId } : {};
  let ok = '';
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const r = await setPersonPermission(tx, actor, { personId, storeId: storeId || null, capability, where, on, reason: str(formData, 'reason') });
      ok = r.changed > 0 ? `${capabilityTitle(capability)} is now ${on ? 'on' : 'off'} for this person.` : `${capabilityTitle(capability)} was already like that.`;
    });
  } catch (err) {
    return await redirectWithFlash(back, nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash(back, nav, { ok });
}

/** T-695 - "Reset to job defaults" on one person: the ticked exceptions at the picked store, one reason, all or nothing (`applyPermissionReset`). */
export async function resetPersonPermissionsAction(formData: FormData): Promise<void> {
  const actor = await requireActor('/admin/users');
  const personId = str(formData, 'personId');
  const storeId = str(formData, 'storeId');
  const back = `/admin/users/${personId}`;
  const nav = storeId ? { store: storeId } : {};
  let ok = '';
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // judged only once the actor holds the gate (T-440 S9 iii); capability copied from applyPermissionReset's authorize().
      if (await can(tx, actor, 'grant_capability', {})) assertFieldRules(ADMIN_BLOCK_CAPABILITY_RULES, formData);
      const r = await applyPermissionReset(tx, actor, { storeId, items: parseResetItems(formData), reason: str(formData, 'reason') });
      ok = `${r.applied} permission${r.applied === 1 ? '' : 's'} put back to the job's setting.`;
    });
  } catch (err) {
    return await redirectWithFlash(back, nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash(back, nav, { ok });
}
