/**
 * The Firestore adapters for the hot lane. T-159 and T-181.
 *
 * ## ⭐ Why this is its own package
 *
 * `packages/storage-firebase` states the rule and this follows it exactly:
 *
 * > *"`packages/domain` owns the `StorageDriver` interface and **must not own a cloud SDK** — the
 * > same isolation `@shareat/etl-firestore` exists for. Domain code depends on the shape; exactly
 * > one package depends on `firebase-admin`."*
 *
 * ⚠️ `CLAUDE.md` puts the publisher and ingestor at `packages/domain/sync/`. That line is read here
 * as *the logic*, not *the adapter* — the precedent above is set twice already, and a `firebase-admin`
 * import inside `packages/domain` would make every consumer of the domain package carry a cloud SDK.
 * Reported in T-159 §1 rather than done silently.
 *
 * ## ⛔ The Admin SDK bypasses security rules entirely
 *
 * That is what makes `allow write: if false` on every mirror path free — the publisher is not
 * subject to it. It also means **this file is the only thing standing between a bug and a rewritten
 * mirror**, so it writes exactly the paths the driver interface hands it and constructs none of
 * its own.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { MirrorDocument, MirrorDriver } from '@shareat/domain';
import type { TerminalIdentityDriver } from '@shareat/domain';
import type { InboxDriver } from '@shareat/domain';
import type { LoginInviteDriver } from '@shareat/auth';

/** Fixed name so a second call reuses the app — `initializeApp` is a singleton-per-name API. */
const APP_NAME = 'shareat-sync';

interface ServiceAccountJson {
  project_id: string;
  client_email: string;
  private_key: string;
}

function loadServiceAccount(env: NodeJS.ProcessEnv = process.env): ServiceAccountJson {
  const inline = env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  const file = env.FIREBASE_SERVICE_ACCOUNT_KEY_FILE?.trim();

  // ⛔ Setting BOTH is rejected rather than silently resolved — "which key did it actually use" is
  // the worst question to have to ask about a production credential (.env.example says so too).
  if (inline && file) {
    throw new Error(
      'Both FIREBASE_SERVICE_ACCOUNT_KEY and FIREBASE_SERVICE_ACCOUNT_KEY_FILE are set. Set exactly one.',
    );
  }
  // ⛔ T-204/DEF-151 fix: `??` treats `''` as PRESENT (nullish-coalescing only falls through on
  // null/undefined), so `FIREBASE_SERVICE_ACCOUNT_KEY=` set-but-blank in `.env.local` (the normal
  // shape when `_FILE` is the one actually configured, per this project's own "preferred" env
  // convention) fed `JSON.parse('')` an empty string and failed every real call with a misleading
  // "did not parse as JSON" — never caught before because DEF-132 established nothing had ever
  // called this outside a test. `||` treats blank the same as absent, matching `file`'s own
  // truthiness check three lines up.
  const raw = inline || readKeyFile(file);
  try {
    return JSON.parse(raw) as ServiceAccountJson;
  } catch {
    // ⚠️ Never include the parse error's own message: some engines echo a snippet of the offending
    // text, and a credential file is exactly the content that must never reach a log.
    throw new Error('The Firebase service account did not parse as JSON.');
  }
}

function readKeyFile(path: string | undefined): string {
  if (!path) {
    throw new Error(
      'No Firebase service account configured. Set FIREBASE_SERVICE_ACCOUNT_KEY_FILE (preferred) ' +
        'or FIREBASE_SERVICE_ACCOUNT_KEY. See .env.example.',
    );
  }
  const resolved = isAbsolute(path) ? path : join(process.cwd(), path);
  if (!existsSync(resolved)) throw new Error(`Firebase service account file not found at ${resolved}`);
  return readFileSync(resolved, 'utf8');
}

let cached: App | undefined;

function app(): App {
  // T-760 S-21: an emulator host makes the Admin SDK accept UNSIGNED tokens. Checked on every call (before the cache), the same guard as apps/erp/src/lib/firebase-auth-admin.ts.
  if (process.env.NODE_ENV === 'production' && (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error('A Firebase emulator host is set in a production build: refusing to use the Firebase Admin SDK.');
  }
  if (cached) return cached;
  const existing = getApps().find((a) => a.name === APP_NAME);
  if (existing) {
    cached = existing;
    return cached;
  }
  const sa = loadServiceAccount();
  cached = initializeApp(
    {
      credential: cert({
        projectId: sa.project_id,
        clientEmail: sa.client_email,
        privateKey: sa.private_key.replace(/\\n/g, '\n'),
      }),
      projectId: sa.project_id,
    },
    APP_NAME,
  );
  return cached;
}

const db = (): Firestore => getFirestore(app());

// -------------------------------------------------------------------------------------
// T-181 — the mirror driver
// -------------------------------------------------------------------------------------

/**
 * ⭐ **A write that would go backwards is refused inside the transaction**, not before it.
 *
 * §5.1: *"The publisher writes only when `srcVersion` is newer."* Checking then writing outside a
 * transaction loses the race between two relay instances, and the loser silently overwrites the
 * winner with older truth — which is the one thing a mirror must never do.
 */
export function createFirestoreMirrorDriver(): MirrorDriver {
  return {
    async publish(documents: readonly MirrorDocument[]): Promise<void> {
      const firestore = db();
      for (const document of documents) {
        const ref = firestore.doc(document.path);
        await firestore.runTransaction(async (t) => {
          const snapshot = await t.get(ref);
          const existing = snapshot.exists ? (snapshot.data()?.srcVersion as string | undefined) : undefined;
          if (existing !== undefined && BigInt(existing) >= BigInt(document.srcVersion)) return;

          if (document.deleted) {
            // ⛔ A tombstone, never a hard delete. §5.1: an offline device must be able to LEARN
            // that a record went away; a deletion it never saw leaves it holding the stale row.
            t.set(ref, { deletedAt: FieldValue.serverTimestamp(), srcVersion: document.srcVersion });
            return;
          }
          t.set(ref, {
            ...document.data,
            srcVersion: document.srcVersion,
            syncedAt: FieldValue.serverTimestamp(),
            deletedAt: null,
          });
        });
      }
    },
  };
}

// -------------------------------------------------------------------------------------
// T-159 — the terminal identity driver
// -------------------------------------------------------------------------------------

/**
 * Mints the one-time custom token a terminal exchanges for a real Firebase session, and disables
 * the auth user on revocation.
 *
 * ⚠️ The claims minted here are exactly what `firestore.rules` reads: `deviceId` and `storeId`.
 * Changing either name breaks the rules silently, which is why the rules suite asserts a
 * cross-store read fails rather than only asserting the happy path.
 */
export function createFirestoreTerminalDriver(): TerminalIdentityDriver {
  return {
    async mintCustomToken({ firebaseUid, claims }) {
      // ⚠️ Returned to the caller once and never stored. It is displayed as a QR code and is not
      // logged — the same rule `sessions.tokenHash` already follows for a person's token.
      return getAuth(app()).createCustomToken(firebaseUid, claims);
    },
    async disable(firebaseUid) {
      // ⛔ DISABLE, never delete. Deleting frees the uid for reuse and loses the audit link from
      // every event the terminal ever wrote. Disabling makes the next token refresh fail, which is
      // what revocation actually needs.
      try {
        const auth = getAuth(app());
        await auth.updateUser(firebaseUid, { disabled: true });
        // T-760 S-19: also end the refresh tokens already issued, so the tablet cannot mint a new ID token from one.
        await auth.revokeRefreshTokens(firebaseUid);
      } catch (error) {
        // A terminal provisioned but never signed in has no auth user yet. Revoking it is still a
        // legitimate act — and the Postgres row is what the ingestor checks, so nothing is weaker.
        if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
      }
    },
  };
}

// -------------------------------------------------------------------------------------
// T-759 — the login invite driver (an administrator makes a person's email login)
// -------------------------------------------------------------------------------------

/** Thrown by every method of the login-invite driver when the server's sign-in project is not the configured one. */
export class InviteProjectNotAllowedError extends Error {
  readonly code = 'invite/project-not-allowed';
  constructor() {
    super('The sign-in project of this server is not the one configured for email invites.');
    this.name = 'InviteProjectNotAllowedError';
  }
}

/**
 * The gate for the login-invite driver: returns the Admin app only when its OWN project id equals, character for character,
 * the LOGIN_INVITE_FIREBASE_PROJECT_ID setting. Absent setting, absent app project id or any difference: throws, before any `getAuth(`.
 * Strict `===` on purpose: no trimming and no case folding on the compare.
 */
function inviteApp(): App {
  const a = app();
  const allowed = process.env.LOGIN_INVITE_FIREBASE_PROJECT_ID;
  const own = a.options.projectId;
  if (!allowed || !allowed.trim() || own === undefined || own !== allowed) throw new InviteProjectNotAllowedError();
  return a;
}

/**
 * Makes a password-less account, makes a set-password link for it, says whether it was ever used, and deletes one.
 * No password is ever set here, so nobody can sign in until the person uses the link.
 *
 * Never logs, and never lets a link into an error: the link is the credential until it is used.
 */
export function createLoginInviteDriver(): LoginInviteDriver {
  return {
    async createUser(email) {
      const a = inviteApp();
      // Rejects with code 'auth/email-already-exists' when the email has an account; the domain turns that into a sentence.
      const user = await getAuth(a).createUser({ email, emailVerified: false });
      return { uid: user.uid };
    },
    async passwordLink(email) {
      const a = inviteApp();
      // shortcut: Firebase's own page, no redirect back to the ERP; add a continue URL once the ERP origin is an authorized domain.
      // If a continue URL is ever added it is a constant on the server, never taken from input.
      return getAuth(a).generatePasswordResetLink(email);
    },
    async hasSignedIn(uid) {
      const a = inviteApp();
      const user = await getAuth(a).getUser(uid);
      // lastSignInTime is null (typed as a string) for an account that has never signed in.
      return Boolean(user.metadata.lastSignInTime) || Boolean(user.metadata.lastRefreshTime);
    },
    async emailOf(uid) {
      const a = inviteApp();
      // A missing user rejects with a code; the domain logs the code only.
      const user = await getAuth(a).getUser(uid);
      return user.email ?? null;
    },
    async deleteUser(uid) {
      const a = inviteApp();
      await getAuth(a).deleteUser(uid);
    },
  };
}

// -------------------------------------------------------------------------------------
// T-204 — the inbox driver, T-182's own missing half. DEF-132: nothing has ever called
// `ingestEvents` against a live stream of real `/inbox` documents; this is what reads them.
// -------------------------------------------------------------------------------------

/**
 * ⚠️ **Deliberately no `orderBy` and no composite index.** `where('processedAt','==',null)` alone
 * needs no `firestore.indexes.json` entry — Firestore auto-indexes single-field equality. Adding
 * an `orderBy(occurredAt)` would need a composite index, which needs a real deploy
 * (`firebase deploy --only firestore:indexes`) against the project (`shareat-system` since T-625; was the shared `shareat-hub-v2`), and
 * this project has already recorded a live incident of a blind index deploy deleting ~44
 * unrelated indexes (`reference_pos_firestore_indexes_drift`). Not worth it for a job that
 * reprocesses whatever's left every run regardless of order.
 *
 * ⚠️ **A quarantined event is still "processed" for this driver's purposes.** `markProcessed` with
 * `punchId: null` on anything `ingestEvents` decided NOT to turn into a punch (malformed, unknown
 * device, etc.) — T-182 invariant 6 already establishes that a quarantined event keeps its
 * document; this driver just needs to stop re-reading it every run. The quarantine TABLE itself,
 * not this Firestore flag, is what a manager's screen reads to act on it.
 */
export function createFirestoreInboxDriver(): InboxDriver {
  return {
    async readUnprocessed({ limit }) {
      const snap = await db().collection('inbox').where('processedAt', '==', null).limit(limit).get();
      // T-659 S4 fix pass: `receivedAt` is the document's own server CREATE time (a tablet cannot write that key: the rules allow a fixed key list), the clock for the 24 h deferral cap.
      return snap.docs.map((d) => ({ docId: d.id, data: { ...d.data(), receivedAt: d.createTime?.toMillis() ?? null } }));
    },
    async markProcessed({ docId, punchId, faceVerdict }) {
      await db().collection('inbox').doc(docId).update({
        processedAt: FieldValue.serverTimestamp(),
        ...(punchId ? { punchId } : {}),
        // T-659 S2: the verdict WORD of a new face punch (never a score), so the tablet that filed it can say the right sentence.
        ...(faceVerdict ? { faceVerdict } : {}),
        // T-659 S2: a face punch carries the staff passcode, a manager's passcode (an override) and the selfie's embedding on the document. They are needed
        // only until the server has read them: scrub them the moment the event is decided, so they never sit in Firestore for good. Deleting a field that
        // is not there is a no-op, so every other event is unaffected.
        facePasscode: FieldValue.delete(),
        overridePasscode: FieldValue.delete(),
        faceEmbedding: FieldValue.delete(),
        // T-659 S4: the sealed blob goes the same way (it is useless once read, and ciphertext of a biometric has no business lingering).
        faceCipher: FieldValue.delete(),
      });
    },
    async noteTransient({ docId, attempts }) {
      await db().collection('inbox').doc(docId).update({ relayTransientAttempts: attempts });
    },
    async scrubExpired({ limit }) {
      // T-659 S4 (M3): the backstop under the Firestore TTL policy on `expireAt`. A face punch document that is still here past its expiry (never resolved: an unknown terminal, a
      // sealed blob the server could not open, a pause that outlived it) is deleted outright, decided or not. Single-field range query: served by the automatic index.
      const snap = await db().collection('inbox').where('expireAt', '<', new Date()).limit(limit).get();
      await Promise.all(snap.docs.map((d) => d.ref.delete()));
      return snap.size;
    },
  };
}

// -------------------------------------------------------------------------------------
// T-659 S2 - who is this tablet? (the face clock's "who is this" route)
// -------------------------------------------------------------------------------------

/**
 * Verifies a clock terminal's Firebase ID token and returns the two claims T-159 minted into it. Public-key work on the sync project (the one terminals sign in
 * to), NOT the identity project `verifyFirebaseIdToken` serves. Returns null for any token that does not verify or lacks either claim: a person's token has no
 * `deviceId`, so it can never pass for a terminal. The caller still re-checks the terminal row in Postgres (revoked, store).
 */
export async function verifyTerminalIdToken(idToken: string): Promise<{ deviceId: string; storeId: string } | null> {
  if (!idToken) return null;
  try {
    const decoded = await getAuth(app()).verifyIdToken(idToken, true);
    const deviceId = decoded.deviceId;
    const storeId = decoded.storeId;
    if (typeof deviceId !== 'string' || !deviceId || typeof storeId !== 'string' || !storeId) return null;
    return { deviceId, storeId };
  } catch {
    // The reason is never echoed to the caller (a flat refusal); the route logs nothing about the token.
    return null;
  }
}
