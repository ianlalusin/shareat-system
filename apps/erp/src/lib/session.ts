import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { flashCookieName } from '@/lib/flash';
import { requestMemo } from './request-memo';
import { beginSpeed, markOutcome, speedWho } from './speed';
import { POS_PROMOTE_COOKIE } from '@/app/pos/_shell/constants';
import { transaction } from '@shareat/db';
import {
  resolveActor,
  POS_TABLET_COOKIE,
  AuthenticationError,
  signSetupIdentity,
  setupIdentitySignatureMatches,
  type ResolvedSession,
} from '@shareat/auth';

/**
 * The request boundary. **The only place `apps/erp` turns a browser request into an `Actor`.**
 * docs/tasks/138-identity-and-sessions.md, bible §7.1.
 *
 * ⭐ Everything above this line asks *"who is signed in?"* and gets an answer or a redirect.
 * Nothing anywhere asks the browser who it is — that is invariant 1, and
 * `tests/unit/no-client-supplied-actor.test.ts` holds it closed repo-wide.
 *
 * ## Cookie flags, and why each one
 *
 * - **`httpOnly`** — script cannot read it, so an XSS bug cannot become a stolen session.
 * - **`sameSite: 'lax'`** — a cross-site POST cannot carry it, which is CSRF defence that costs
 *   nothing. `strict` would break returning from an external sign-in link; `lax` is the right
 *   trade for a back-office app.
 * - **`secure` in production only** — required over HTTPS, and omitted on `localhost` because
 *   otherwise the cookie silently never sets in development and the failure looks like a bug in
 *   the sign-in code.
 * - **`path: '/'`** — one session for the whole app.
 */

const LEGACY_SESSION_COOKIE = 'shareat_session';
const LEGACY_SETUP_COOKIE = 'shareat_setup';

/**
 * In production (HTTPS), bind ERP session & setup cookies to this exact host with the `__Host-`
 * prefix (`Secure`, `Path=/`, no `Domain`) so a compromised sibling subdomain cannot inject or
 * overwrite them. In dev/test (`http://localhost`) browsers drop `__Host-` without HTTPS, so the
 * unprefixed name is used. Never fall back to the unprefixed name in production.
 */
export function sessionCookieName(prod: boolean = process.env.NODE_ENV === 'production'): string {
  return prod ? '__Host-shareat_session' : LEGACY_SESSION_COOKIE;
}

export function setupCookieName(prod: boolean = process.env.NODE_ENV === 'production'): string {
  return prod ? '__Host-shareat_setup' : LEGACY_SETUP_COOKIE;
}

export function sessionCookieOptions(expiresAt: Date, prod: boolean = process.env.NODE_ENV === 'production') {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: prod,
    path: '/',
    expires: expiresAt,
  };
}

/**
 * A plain `jar.delete(name)` emits no `Secure`, and browsers ignore any `Set-Cookie` for a `__Host-` name without
 * `Secure; Path=/` - so sign-out would leave the production cookie alive. Delete with the same flags it was set with.
 */
function hostDeleteOptions(name: string, prod: boolean = process.env.NODE_ENV === 'production') {
  return { name, path: '/', secure: prod };
}

/** Called by the sign-in action after `signInWithPin` / `signInWithFirebase` mints a token. */
export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(sessionCookieName(), token, sessionCookieOptions(expiresAt));
}

export async function clearSessionCookie(): Promise<void> {
  const jar = await cookies();
  const name = sessionCookieName();
  jar.delete(hostDeleteOptions(name));
  if (name !== LEGACY_SESSION_COOKIE) jar.delete(LEGACY_SESSION_COOKIE);
  // T-380: the next person on a shared PC inherits no banner or refill from the last one.
  jar.delete(flashCookieName());
}

// =======================================================================================
// The POS tablet pairing cookie - T-464. docs/tasks/464-pos-tablet-sign-in.md s1.
// =======================================================================================

/**
 * 400 days: the longest a browser keeps a cookie. It is only the carrier - the SERVER decides whether the pairing is live (not
 * revoked, used within 30 days), and the cookie is refreshed on each successful tablet sign-in.
 *
 * `httpOnly`, `sameSite: 'lax'`, `path: '/'` as the session cookie; `secure` in production only, for the reason given there
 * (a Secure cookie silently never sets over http://localhost). Nothing else is stored on the device: no org, store or label (T-304 invariant 9).
 */
const POS_TABLET_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

export async function setPosTabletCookie(token: string): Promise<void> {
  (await cookies()).set(POS_TABLET_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: POS_TABLET_MAX_AGE_SECONDS,
  });
}

export async function setPosPromoteCookie(): Promise<void> {
  // T-526 R4: not a secret and not httpOnly on purpose - the /pos shell reads it, promotes the pending PIN verifier only if it is present, then deletes it.
  (await cookies()).set(POS_PROMOTE_COOKIE, '1', { httpOnly: false, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/pos', maxAge: 300 });
}

// T-785 S3: the stockroom phone's session has its own cookie, so nothing that reads the ERP cookie ever sees it. `proxy.ts` names both forms literally.
export function stockroomCookieName(prod: boolean = process.env.NODE_ENV === 'production'): string {
  return prod ? '__Host-shareat_stockroom' : 'shareat_stockroom';
}

export async function setStockroomCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(stockroomCookieName(), token, sessionCookieOptions(expiresAt));
}

export async function readStockroomToken(): Promise<string | null> {
  return (await cookies()).get(stockroomCookieName())?.value ?? null;
}

export async function clearStockroomCookie(): Promise<void> {
  (await cookies()).delete(hostDeleteOptions(stockroomCookieName()));
}

/** T-766 S1: a waiting tablet whose request was declined, cancelled, contested or timed out forgets its cookie (it opens nothing anyway; this just stops asking). */
export async function clearPosTabletCookie(): Promise<void> {
  (await cookies()).delete(POS_TABLET_COOKIE);
}

export async function readPosTabletToken(): Promise<string | null> {
  return (await cookies()).get(POS_TABLET_COOKIE)?.value ?? null;
}

export async function readSessionToken(): Promise<string | null> {
  return (await cookies()).get(sessionCookieName())?.value ?? null;
}

/**
 * The signed-in session, or `null`.
 *
 * ⚠️ **An expired session and an absent one return the same thing**, because they need the same
 * action from the user. v1 reached the same conclusion the hard way: *"a missing cookie now means
 * re-authenticate, not 'trust me'."*
 *
 * T-602 S3: memoised for ONE render of ONE request (React `cache`), so the shell, the page gate and the page share one token lookup.
 * Not a gate: every domain service still calls `authorize()` itself. Actions and route handlers must not rely on this memo to see a change made earlier in the same request.
 */
export const currentSession = requestMemo(async (): Promise<ResolvedSession | null> => {
  const token = await readSessionToken();
  if (!token) return null;
  try {
    // ⛔ `null`, so `resolveActor` opens its own `authTransaction` — DEF-288, bible row 194.
    // Handing it a bare `transaction()` here is what made EVERY authenticated request fail
    // under a non-bypassing role: the session read is org-scoped via `persons`.
    return await resolveActor(null, token);
  } catch (err) {
    if (err instanceof AuthenticationError) return null;
    throw err;
  }
});

/**
 * The actor behind a session token the server just issued (sign-in's landing decision). The cookie set in the same
 * request is not readable yet, so the token is resolved directly. Same `resolveActor(null, ...)` shape as `currentSession`.
 */
export async function actorForToken(token: string): Promise<ResolvedSession['actor']> {
  return (await resolveActor(null, token)).actor;
}

/**
 * The session, or a redirect to sign in. **Use this in every page and action that acts.**
 *
 * ⚠️ It redirects rather than returning null on purpose: a caller that has to remember to check
 * is a caller that will one day forget, and forgetting here means acting as nobody.
 */
export async function requireSession(returnTo?: string): Promise<ResolvedSession> {
  const probe = await beginSpeed(returnTo); // T-703: first thing, so the session lookup is inside the timing
  const session = await currentSession();
  if (!session) {
    markOutcome('refused');
    const qs = returnTo ? `?next=${encodeURIComponent(returnTo)}` : '';
    redirect(`/sign-in${qs}`);
  }
  speedWho(probe, { storeId: session.storeId, cred: session.credentialKind });
  return session;
}

/** Shorthand for the common case — the actor alone. */
export async function requireActor(returnTo?: string) {
  return (await requireSession(returnTo)).actor;
}

// =======================================================================================
// The first-run setup identity — T-232 §2.4. Lane E issues it; lane B's /setup consumes it.
// =======================================================================================

/**
 * ## ⭐ What this is, and what it is NOT
 *
 * `/sign-in` verifies a Firebase ID token, finds **no credential row** for that uid, finds **zero
 * organizations**, and sends the browser to `/setup`. This cookie is how the verified identity
 * survives that redirect — `{ uid, email, displayName }` plus an expiry, signed.
 *
 * ⛔ **It is not a session and it authorises nothing.** It carries a *name* that `verifyIdToken`
 * already vouched for. The only thing it unlocks is a screen whose write — `bootstrapOrganization`
 * — refuses outright once an organization exists, under an advisory lock. So a copied cookie can
 * do exactly one thing: create the first organisation, of which there is only ever one.
 * §2.4: *"the guarantee is the database, not the cookie."*
 *
 * ## Why a signed cookie rather than a table or a Map
 *
 * A table means a migration and both slices are "migration: none". An in-process `Map` dies on
 * redeploy and is wrong the moment there is a second worker. A signed cookie is stateless,
 * survives a deploy mid-setup, and carries no secret.
 *
 * ## The key
 *
 * ⛔ The HMAC is **not** computed here. `@shareat/auth`'s `signSetupIdentity` derives a key from
 * `SESSION_SECRET` under the label `'setup-identity'`, so this value can never be confused with a
 * session token hash or a PIN lookup key. Credential crypto lives in `packages/auth`; this file
 * owns the cookie and its flags, and nothing else.
 */

/** The 10-minute window in which a verified-but-unknown Firebase identity may create the org. */
export const SETUP_IDENTITY_TTL_MS = 10 * 60 * 1000;

export interface SetupIdentity {
  /** The Firebase uid, ALREADY verified by `verifyIdToken`. Never an unverified assertion. */
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly expiresAt: Date;
}

/** The wire form. ⚠️ Readable by anyone holding the cookie — nothing secret goes in here. */
interface SetupIdentityPayload {
  uid: string;
  email: string | null;
  displayName: string | null;
  /** Epoch milliseconds. The signature covers it, so the browser cannot extend its own window. */
  exp: number;
}

/**
 * Called after verifying the ID token, finding no credential row, and finding zero organizations.
 *
 * ⚠️ `maxAge` and the payload's own `exp` both say 10 minutes, and they are not redundant: the
 * cookie attribute is a request the browser may ignore, and `exp` is the one the server enforces.
 */
export async function setSetupIdentityCookie(identity: {
  uid: string;
  email: string | null;
  displayName: string | null;
}): Promise<void> {
  const payload: SetupIdentityPayload = {
    uid: identity.uid,
    email: identity.email,
    displayName: identity.displayName,
    exp: Date.now() + SETUP_IDENTITY_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const value = `${encoded}.${signSetupIdentity(encoded)}`;

  (await cookies()).set(setupCookieName(), value, {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SETUP_IDENTITY_TTL_MS / 1000,
  });
}

/**
 * The verified setup identity, or `null`.
 *
 * ⚠️ **Absent, expired, malformed and TAMPERED all return `null`** — the flat-refusal idiom
 * `signInWithPin` already uses. They need the same action from the user (sign in again), so
 * distinguishing them would only tell an attacker which half of the value to keep working on.
 */
export async function readSetupIdentity(): Promise<SetupIdentity | null> {
  const raw = (await cookies()).get(setupCookieName())?.value;
  if (!raw) return null;

  const dot = raw.indexOf('.');
  if (dot <= 0 || dot === raw.length - 1) return null;
  const encoded = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);

  // ⭐ Signature FIRST, before the payload is parsed. Parsing attacker-controlled bytes that have
  // not been authenticated is how a decoder bug becomes a vulnerability.
  if (!setupIdentitySignatureMatches(encoded, signature)) return null;

  let payload: SetupIdentityPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (typeof payload?.uid !== 'string' || !payload.uid) return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
  if (payload.exp <= Date.now()) return null;

  return {
    uid: payload.uid,
    email: typeof payload.email === 'string' ? payload.email : null,
    displayName: typeof payload.displayName === 'string' ? payload.displayName : null,
    expiresAt: new Date(payload.exp),
  };
}

/**
 * ⚠️ **Hygiene, not the control.** `/setup`'s action clears this **after its transaction commits, on
 * the success path only** (amended 2026-09-08; §2.4 originally said "before"). A failed attempt — a
 * PIN the database refuses, an organisation code already taken — deliberately KEEPS the window, so a
 * typo is re-submitted rather than costing Ian a trip back through Firebase sign-in. Nothing is given
 * away by that: the transaction rolled back, so the system is still un-set-up and the cookie still
 * unlocks nothing but that one screen.
 *
 * ⛔ What actually stops a replay is `bootstrapOrganization` refusing, under an advisory lock, once
 * an organization exists — §2.4: *the guarantee is the database, not the cookie.* Clearing it earlier
 * looked stricter and bought nothing, because a copied cookie is not a threat a deletion can address.
 */
export async function clearSetupIdentityCookie(): Promise<void> {
  const jar = await cookies();
  const name = setupCookieName();
  jar.delete(hostDeleteOptions(name));
  if (name !== LEGACY_SETUP_COOKIE) jar.delete(LEGACY_SETUP_COOKIE);
}
