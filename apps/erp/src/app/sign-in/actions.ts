'use server';

/**
 * Sign in and out. docs/tasks/138-identity-and-sessions.md.
 *
 * ⭐ **Note what this file does NOT read from the form: a person.** The browser supplies a store
 * and a PIN — a *credential* — and the server decides who that is. That is the entire difference
 * from the "acting as" picker it replaces, and `tests/unit/no-client-supplied-actor.test.ts`
 * enforces it repo-wide.
 *
 * T-232 adds a second credential shape to the same rule: `signInWithEmailAction` takes a Firebase
 * **ID token** and derives the uid from its signature. Still a credential, still never a name the
 * browser chose.
 */
import { redirect } from 'next/navigation';
import { redirectWithFlash } from '@/lib/flash';
import {
  signInWithPin,
  signOut,
  resolveTerminalIdentity,
  signInOnPairedTablet,
  AuthenticationError,
} from '@shareat/auth';
import { raiseItemOnTillCeiling } from '@shareat/domain';
import {
  setSessionCookie,
  clearSessionCookie,
  readSessionToken,
  setSetupIdentityCookie,
  readPosTabletToken,
  setPosTabletCookie, setPosPromoteCookie,
} from '../../lib/session';
import { verifyFirebaseIdToken } from '../../lib/firebase-auth-admin';
import { NOT_LINKED_MESSAGE, resolveVerifiedSignIn, safeNext } from './lib';
import { landingForToken } from './landing';
// ⭐ T-235 / DEF-222 — the one environment gate both pre-session screens share.
import { preSessionMessage, SIGN_IN_POLICY } from '../../lib/pre-session-message';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * T-304 layer 1 — verifies the terminal's Firebase credential and confirms it belongs to a
 * store terminal (`resolveTerminalIdentity`, `@shareat/auth`), so the client can advance to the
 * PIN step. **Returns a value rather than redirecting**: it is called directly from
 * `TerminalSignInForm`'s submit handler, not as a `<form action>`.
 *
 * ⛔ **No org, no store, no tenancy id of any shape reaches the response** (invariant 9) — only
 * `{ ok }` or `{ ok: false, message }`. The server re-resolves the identity again, from scratch,
 * on the actual PIN submission below; this call exists purely so the terminal form can tell a
 * wrong terminal credential from a correct one before asking for a PIN.
 */
export async function verifyTerminalAction(
  idToken: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const identity = await verifyFirebaseIdToken(idToken);
    await resolveTerminalIdentity(null, identity.uid);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: preSessionMessage(err, SIGN_IN_POLICY) };
  }
}

/**
 * T-304 layer 2 — identifies the person. The browser posts the terminal's Firebase ID token
 * AGAIN (never cached from layer 1 — see `TerminalSignInForm`'s header) and the PIN; the server
 * re-resolves `{orgId, storeId}` from the token every time, so revoking the terminal credential
 * takes effect on the very next PIN attempt rather than only the next full sign-in (orchestrator's
 * carrier ruling, 2026-09-13 — this is what `TerminalSignInForm`'s test 12 encodes).
 *
 * ⚠️ **The auth door is now touched on every PIN submission, not once per sign-in.** That is a
 * real change in how hot this path runs, and it is the ordering the ruling asks for: resolve the
 * terminal, THEN throttle-check that store, THEN the PIN lookup and the KDF — `signInWithPin`
 * does the throttle-before-lookup half; this function supplies the org/store the throttle needs.
 */
export async function signInWithTerminalPinAction(formData: FormData): Promise<void> {
  const idToken = str(formData, 'idToken');
  const pin = str(formData, 'pin');
  const next = safeNext(str(formData, 'next'));

  let redirectTo: string;
  try {
    const identity = await verifyFirebaseIdToken(idToken);
    const { orgId, storeId, deviceId } = await resolveTerminalIdentity(null, identity.uid);
    const result = await signInWithPin(null, { orgId, storeId, pin, deviceId });
    await setSessionCookie(result.token, result.expiresAt);
    redirectTo = await landingForToken(result.token, str(formData, 'next'));
  } catch (err) {
    // ⚠️ A wrong PIN and an unknown one still say the SAME thing — `signInWithPin` decides that,
    // and nothing here distinguishes them.
    //
    // ⭐ T-235 / DEF-222: what changed is everything that is NOT an `AuthenticationError`. This
    // catch used to put `err.message` straight into the URL of an unauthenticated page with no
    // production gate, and — worse, and unrecorded until T-235 — no log line at all, so an
    // infrastructure failure on the path every store terminal uses was simultaneously leaked to
    // the browser and absent from the server log.
    const message = preSessionMessage(err, SIGN_IN_POLICY);
    // T-760 S-16: the reason travels in the signed flash cookie, never as text in the address.
    return await redirectWithFlash('/sign-in', { next }, { error: message });
  }
  redirect(redirectTo);
}

/**
 * T-464 - sign in on a PAIRED POS tablet with Employee ID + PIN.
 *
 * ⭐ Reads ONLY `staffCode` and `pin` (and `next`) from the form. The pairing - and through it the org and store - comes from the
 * httpOnly cookie `shareat_pos_tablet`, never from the form, and is re-resolved on EVERY submit so a revoke bites on the very next
 * attempt. With no live pairing the sentence is flat and nothing is written. The pairing cookie is refreshed on a success. T-667 S2: it is NEVER cleared
 * here - a dead cookie is harmless (the sign-in page tells the truth about it) and tablet set-up overwrites it.
 *
 * ⚠️ `redirect()` after the `try`, never inside it (see `signInWithEmailAction`).
 */
export async function signInWithTabletPinAction(formData: FormData): Promise<void> {
  const staffCode = str(formData, 'staffCode');
  const pin = str(formData, 'pin');
  const next = safeNext(str(formData, 'next'));

  let redirectTo: string;
  try {
    const cookieToken = await readPosTabletToken();
    // T-761 (C2): when the ID's daily ceiling is the reason, the manager's item is raised (once per ID per day) before the sentence is shown.
    const result = await raiseItemOnTillCeiling(() => signInOnPairedTablet(null, { cookieToken, staffCode, pin }));
    await setSessionCookie(result.token, result.expiresAt);
    if (cookieToken) await Promise.all([setPosTabletCookie(cookieToken), setPosPromoteCookie()]); // keep the cookie fresh; T-526: the promote flag
    redirectTo = await landingForToken(result.token, str(formData, 'next'), { tabletStoreId: result.pairing.storeId }); // T-526 R2: only this action passes the store
  } catch (err) {
    const message = preSessionMessage(err, SIGN_IN_POLICY);
    // T-761 (C3): after a wrong try the form waits a few seconds; the server's own number rides along as a nav value (digits only) so the form can count down.
    const wait = err instanceof AuthenticationError && err.waitSeconds !== undefined ? { wait: String(err.waitSeconds) } : {};
    // T-760 S-16: the reason travels in the signed flash cookie, never as text in the address.
    return await redirectWithFlash('/sign-in', { next, ...wait }, { error: message });
  }
  redirect(redirectTo);
}

/**
 * The email path: a **verified Firebase ID token** in, one of three outcomes out. T-232 slice 1.
 *
 * ⭐ The form posts a token, never a uid and never a person — the server derives who this is with
 * `verifyIdToken` and then asks the database what that identity means here (`./lib.ts`). The three
 * outcomes and the reasoning behind each are in that file; this function is the side effects:
 * a session cookie, or a setup-identity cookie, or a sentence.
 *
 * ⚠️ **`redirect()` is called after the `try`, never inside it.** Next signals a redirect by
 * throwing, so a `redirect()` inside this try block would be caught by its own error handler and
 * turned into `?error=NEXT_REDIRECT`. `signInAction` above is shaped the same way for the same
 * reason.
 */
export async function signInWithEmailAction(formData: FormData): Promise<void> {
  const idToken = str(formData, 'idToken');
  const next = safeNext(str(formData, 'next'));

  let redirectTo: string;
  try {
    const identity = await verifyFirebaseIdToken(idToken);
    // No transaction here — `resolveVerifiedSignIn` opens the right one for each half of the
    // question it asks (DEF-288, bible row 194).
    const outcome = await resolveVerifiedSignIn(identity.uid);

    if (outcome.kind === 'signed-in') {
      await setSessionCookie(outcome.token, outcome.expiresAt);
      redirectTo = await landingForToken(outcome.token, str(formData, 'next'));
    } else if (outcome.kind === 'first-run') {
      // ⭐ The one door to `/setup`, and it opens only because the database holds ZERO
      // organizations. The cookie carries the verified identity across the redirect; it authorises
      // nothing else, and `bootstrapOrganization` refuses under an advisory lock the moment an
      // organization exists. T-232 §2.4: *the guarantee is the database, not the cookie.*
      await setSetupIdentityCookie({
        uid: identity.uid,
        email: identity.email,
        displayName: identity.displayName,
      });
      redirectTo = '/setup';
    } else {
      // A verified account that this system does not know, on a system that is already set up.
      throw new AuthenticationError(NOT_LINKED_MESSAGE);
    }
  } catch (err) {
    const message = preSessionMessage(err, SIGN_IN_POLICY);
    // T-760 S-16: the reason travels in the signed flash cookie, never as text in the address.
    return await redirectWithFlash('/sign-in', { next }, { error: message });
  }
  redirect(redirectTo);
}

export async function signOutAction(): Promise<void> {
  const token = await readSessionToken();
  if (token) {
    // End the SERVER session first. Clearing only the cookie would leave a live token that a
    // copy of it could still use — the browser forgetting is not the session ending.
    // `null` — DEF-288. With a bare transaction the session read returned nothing and
    // sign-out silently did not end the session.
    await signOut(null, token);
  }
  await clearSessionCookie();
  redirect('/sign-in');
}
