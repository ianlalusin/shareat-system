/**
 * Environment contract — validated once, at import time, and FAIL-CLOSED.
 *
 * PROJECT_BIBLE.md §7 rule 9: "Secrets fail closed. A missing secret aborts startup.
 * It never falls back to a default, a public value, or a dev constant."
 *
 * This exists because of two real production incidents in v1:
 *   - a deploy shipped with blank env vars and went live broken, undetected
 *     (the .env was gitignored and untracked)
 *   - the passcode HMAC secret fell back to a PUBLIC value when unset — it failed OPEN
 *
 * Anything required here must abort the process when missing. Do not add a `.default()`
 * to a secret. Do not add a `||` fallback at a call site.
 */
import { z } from 'zod';
import { BUSINESS_TIMEZONE } from './datetime';

const isServer = typeof window === 'undefined';

/**
 * Not-yet-required config. An unset variable in a .env file arrives as the EMPTY
 * STRING, not `undefined`, so a bare `.optional()` does not accept it — `.min(1)`
 * still rejects `''`. Normalise blank to undefined first, then allow absence.
 * This never substitutes a value; absent stays absent.
 */
const blankAsAbsent = () =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).optional(),
  );

/** A secret that must be present and non-trivial. No default, ever. */
const requiredSecret = (minLength = 16) =>
  z
    .string({ error: (iss) => (iss.input === undefined ? 'is required' : undefined) })
    .trim()
    .min(minLength, `must be at least ${minLength} characters`);

const serverSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /** IANA zone driving every business-day boundary. See src/lib/datetime.ts. */
  APP_TIMEZONE: z.string().trim().min(1).default('Asia/Manila'),

  DATABASE_URL: z
    .string()
    .trim()
    .min(1, 'is required')
    .refine((v) => v.startsWith('postgres://') || v.startsWith('postgresql://'), {
      message: 'must be a postgres:// or postgresql:// connection string',
    }),

  DATABASE_POOL_MAX: z.coerce.number().int().positive().max(100).default(10),

  /**
   * The SYSTEM connection `systemTransaction()` uses (T-251a, bible §13 row 185) — optional,
   * same postgres:// shape as `DATABASE_URL`. Post the 2026-09-12 role swap this is no longer a
   * safe-by-default variable (DEF-416): production MUST set it explicitly, and `systemTransaction()`
   * silently falls back to `DATABASE_URL` — the RLS-ENFORCING role — when it is unset or blank, not
   * to some inert "not production, not local dev" state. Callers that need the system role (e.g.
   * `scripts/provision-terminal.ts`) must verify it is set themselves before trusting a lookup.
   */
  SYSTEM_DATABASE_URL: blankAsAbsent().refine(
    (v) => v === undefined || v.startsWith('postgres://') || v.startsWith('postgresql://'),
    { message: 'must be a postgres:// or postgresql:// connection string' },
  ),

  /**
   * Firebase Admin credentials — the IdP side of §7.1.
   *
   * REQUIRED IN PRODUCTION, optional in development/test until the auth bridge
   * lands (Phase 0 T-006). Nothing reads these yet, and Phase 1 is schema and the
   * posting engine — no auth on the path. Demanding them now blocks local dev on
   * credentials the code does not use, which is what HANDOFF.md §4 already promised
   * you would not have to supply ("Firebase values can stay blank until T-006").
   *
   * This is NOT a §7 rule 9 fallback: nothing is defaulted, and no insecure value is
   * substituted. The variable is simply not yet required by any code path. In
   * production it stays hard-required, enforced by the superRefine below.
   */
  FIREBASE_PROJECT_ID: blankAsAbsent(),

  /**
   * The one sign-in project the admin email-invite driver may write to. Optional, no default, never required:
   * while it is absent (or differs from the project the server's service account belongs to) the driver refuses.
   */
  LOGIN_INVITE_FIREBASE_PROJECT_ID: blankAsAbsent(),
  FIREBASE_SERVICE_ACCOUNT_KEY: blankAsAbsent(),

  /**
   * The same credential as above, given as a PATH instead of a value — the form `capture.ts`
   * already prefers, for the reason it gives: the key never enters an env var, a shell history, a
   * process listing, or a `printenv` dump. `secrets/` is gitignored.
   *
   * ⛔ Setting BOTH this and `FIREBASE_SERVICE_ACCOUNT_KEY` is rejected where they are consumed,
   * not silently resolved — a precedence rule is a rule nobody remembers under pressure.
   */
  FIREBASE_SERVICE_ACCOUNT_KEY_FILE: blankAsAbsent(),

  /**
   * The PRIVATE bucket holding accounting documents — receipts, proofs, exports. T-141, bible
   * row 155.
   *
   * ⛔ **This is NOT `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, and the two must never hold the same
   * value.** That one is client-visible by construction and names the project's DEFAULT bucket,
   * whose rule is `allow read;` — world-readable, unauthenticated. That is correct for menu photos
   * and catastrophic for supplier invoices, which carry suppliers, prices and volumes and are kept
   * for years. Storage splits by what the FILE is, not by which app wrote it.
   *
   * ⚠️ Server-only on purpose: the bucket is deny-all and reachable only through the Admin SDK,
   * so a browser has no use for its name — and shipping it to one advertises the target.
   *
   * Blank means storage is not configured; `resolveStorageDriver()` then serves the in-memory
   * driver and refuses to do so the moment this IS set.
   */
  FIREBASE_STORAGE_BUCKET: blankAsAbsent(),

  /**
   * T-177. POS's external, key-scoped API (`docs/CROSS-APP-MAP.md` §3) — `GET
   * {POS_API_URL}/api/external/sold-items`, the daily usage pull's snapshot source. Optional for
   * the same reason `FIREBASE_*` is above: nothing calls it outside this one feature, and demanding
   * it blocks local dev on a credential most work does not touch.
   */
  POS_API_URL: blankAsAbsent(),
  POS_API_KEY: blankAsAbsent(),
  /**
   * T-707. PATH to a Firebase service-account JSON for the v1 ERP's Firestore project (read-only role: Datastore Viewer). The day import reads the
   * v1 ERP's typed Grab/Foodpanda daily totals with it. A PATH, never the key itself. Absent = the pull is off and the POS import is unchanged.
   */
  V1_ERP_FIRESTORE_KEY_PATH: blankAsAbsent(),
  /**
   * T-734/T-735. PATH to a READ-ONLY (Cloud Datastore Viewer) service-account JSON for the v1 POS / loyalty Firebase project `shareat-hub-v2`. The loyalty replay and the
   * nightly drift check read customers, rewards, ledgers and logs with it. A PATH, never the key itself. Absent or unreadable = "no v1 loyalty reader" and nothing else changes.
   */
  V1_POS_FIRESTORE_KEY_PATH: blankAsAbsent(),

  /**
   * T-640. The MASTER KEY that encrypts the AI provider keys a super admin types on Settings > AI hub (AES-256-GCM): 32 random bytes as 64 hex characters or as
   * base64. It lives ONLY in the server environment (`/srv/shareat-shared/.env.local`), never in git and never in the database. OPTIONAL on purpose: while it is
   * absent the AI hub refuses to store or use a key, in a sentence, and nothing else in the app is affected. ⛔ Never log it, never echo it. Its shape is judged
   * where it is used (the hub says "the server key is not valid"), not here, so a mistyped value cannot stop the whole app from starting.
   */
  AI_KEYS_MASTER_KEY: blankAsAbsent(),

  /**
   * T-659 S4 (H2). The PRIVATE half of the key an offline clock tablet seals a face punch's secrets to (RSA-OAEP, PKCS#8, base64; `packages/core/src/face-seal.ts`). Server-only,
   * never in git, never on a device. OPTIONAL on purpose: while it is absent the tablets cannot park a punch offline (the online route is unaffected) and a sealed event waits,
   * unprocessed, until it is set. Make one with `npm run face-seal-key`. ⛔ Never log it, never echo it.
   */
  FACE_SEAL_PRIVATE_KEY: blankAsAbsent(),

  /** Signs shared-terminal session tokens (bible §7.1). Never defaulted. */
  SESSION_SECRET: requiredSecret(32),

  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),
})
  .superRefine((cfg, ctx) => {
    // Fail closed in production: the auth bridge is live there, so a missing
    // credential must abort startup rather than degrade silently.
    if (cfg.NODE_ENV !== 'production') return;
    if (!cfg.FIREBASE_PROJECT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIREBASE_PROJECT_ID'],
        message: 'is required in production',
      });
    }
    // ⚠️ EITHER form satisfies this. Requiring the inline one specifically would mean a production
    // deploy using the safer file form fails to boot — which would push people back to pasting the
    // key into an env var, the exact thing the file form exists to avoid.
    if (!cfg.FIREBASE_SERVICE_ACCOUNT_KEY && !cfg.FIREBASE_SERVICE_ACCOUNT_KEY_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIREBASE_SERVICE_ACCOUNT_KEY'],
        message: 'is required in production (or FIREBASE_SERVICE_ACCOUNT_KEY_FILE)',
      });
    }
  });

export type ServerEnv = z.infer<typeof serverSchema>;

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
}

/**
 * T-292 / DEF-315 — a value can pass `serverSchema` (present, non-blank, well-formed) and still
 * disagree with what this repo documents it OUGHT to be, or with another value it must match. Two
 * such contracts, found by the T-280/DEF-311 sweep:
 *
 * ⚠️ **`APP_TIMEZONE` is checked against `BUSINESS_TIMEZONE`, not against a hand-copied literal.**
 * `BUSINESS_TIMEZONE` (`./datetime.ts:19`) is the REAL source every business-day calculation uses
 * today — `APP_TIMEZONE` itself is currently DECORATIVE, read by nothing (T-292's own spec has the
 * full trace). Comparing against the live constant has no staleness risk; comparing against a
 * copied `'Asia/Manila'` string here would have exactly the residual `scripts/lib/
 * config-contract.ts`'s own doc comment already names for `STORAGE_BUCKET_EXPECTATION`.
 *
 * ⚠️ **This exact comparison shape is DUPLICATED, deliberately, in `scripts/lib/
 * config-contract.ts`'s `checkValuesMatch`.** That file lives under `scripts/`; this one is a
 * package; the monorepo's dependency direction (RULES §1 rule 13 / `tests/unit/
 * app-boundaries.test.ts`) forbids a package importing from `scripts/`. So this is three plain
 * lines re-implemented locally rather than an import across a boundary that must not be crossed.
 * If either copy's behaviour changes, check the other.
 *
 * ⚠️ **Runs in every `NODE_ENV`, not gated to production** — unlike the Firebase-credential
 * `superRefine` above, which is about PRESENCE being optional pre-T-006 (HANDOFF.md §4). This is
 * about VALUE correctness, a different axis: neither check below can legitimately fail in a
 * correctly-configured environment, dev or prod, so there is no reason to relax either anywhere.
 *
 * ⛔ **What this does NOT do, said plainly:** it does not make `APP_TIMEZONE` affect anything. It
 * proves the documented lever and the real lever agree; it does not connect the documented lever
 * to actual behaviour. Re-wiring `datetime.ts` to consume this variable is a separate, larger task.
 * And the `FIREBASE_PROJECT_ID` check below fires only when `NEXT_PUBLIC_FIREBASE_PROJECT_ID` is
 * ALSO visible in this same process — measured (T-292's spec, Finding 2) to never be true in
 * production today, since that value is a GitHub Secret inlined at CI build time and never reaches
 * the droplet's runtime `process.env`. A green boot proves nothing about whether production's two
 * values actually agree.
 */
function checkValueContracts(cfg: ServerEnv): string[] {
  const failures: string[] = [];

  if (cfg.APP_TIMEZONE !== BUSINESS_TIMEZONE) {
    failures.push(
      `APP_TIMEZONE is "${cfg.APP_TIMEZONE}" but packages/core/src/datetime.ts's ` +
        `BUSINESS_TIMEZONE — the value every business-day calculation actually uses — is ` +
        `"${BUSINESS_TIMEZONE}". DEF-315: these must match, or one of them is silently wrong.`,
    );
  }

  const nextPublicProjectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() || undefined;
  if (cfg.FIREBASE_PROJECT_ID && nextPublicProjectId && cfg.FIREBASE_PROJECT_ID !== nextPublicProjectId) {
    failures.push(
      `FIREBASE_PROJECT_ID is "${cfg.FIREBASE_PROJECT_ID}" but NEXT_PUBLIC_FIREBASE_PROJECT_ID is ` +
        `"${nextPublicProjectId}". .env.example:46-47: if the browser signs in against one ` +
        'project and the server verifies against another, every correct password is rejected as ' +
        'unverifiable.',
    );
  }

  return failures;
}

function loadServerEnv(): ServerEnv {
  const parsed = serverSchema.safeParse(process.env);

  if (!parsed.success) {
    // Deliberately loud, deliberately fatal. A half-configured ERP is worse than
    // one that refuses to start: it will silently write wrong data.
    const message =
      '\n' +
      '='.repeat(72) +
      '\nShareat System REFUSED TO START — environment is incomplete or invalid.\n' +
      '='.repeat(72) +
      '\n' +
      formatIssues(parsed.error) +
      '\n\nFix .env.local (see .env.example for the full contract).\n' +
      'Nothing is defaulted on purpose — see PROJECT_BIBLE.md §7 rule 9.\n' +
      '='.repeat(72) +
      '\n';

    throw new Error(message);
  }

  const contractFailures = checkValueContracts(parsed.data);
  if (contractFailures.length > 0) {
    const message =
      '\n' +
      '='.repeat(72) +
      '\nShareat System REFUSED TO START — a configured value disagrees with what this repo ' +
      'documents it ought to be.\n' +
      '='.repeat(72) +
      '\n' +
      contractFailures.map((f) => `  - ${f}`).join('\n') +
      '\n\nSee docs/tasks/292-def-315-timezone-and-project-id-contracts.md (DEF-315).\n' +
      '='.repeat(72) +
      '\n';

    throw new Error(message);
  }

  return parsed.data;
}

let cached: ServerEnv | undefined;

/**
 * Server-only environment. Throws on first access if anything required is missing.
 * Never call this from a Client Component.
 */
export function env(): ServerEnv {
  if (!isServer) {
    throw new Error(
      'env() is server-only. Client code must use publicEnv() — never read secrets in the browser.',
    );
  }
  cached ??= loadServerEnv();
  return cached;
}

/**
 * ⭐ **Three required, two optional, and the split is IDENTITY versus everything else** — T-232
 * slice 1, which gave this function its first caller (`sign-in/EmailSignInForm.tsx`).
 *
 * `signInWithEmailAndPassword` needs an api key, an auth domain and a project id. That is the whole
 * list; Firebase Auth never reads the other two.
 *
 * ⛔ So the other two must not be able to hide the sign-in form, and one of them **belongs to a
 * different project** until T-625: identity was v1's Firebase project and storage `shareat-hub-v2`; both are now `shareat-system`
 * (T-232 decision 1, `.env.example`). A blank storage bucket describing another project's default
 * bucket is not a reason to refuse a person their own books — it is a reason for whatever wants a
 * bucket to fail, and nothing on this path wants one. `NEXT_PUBLIC_FIREBASE_APP_ID` is optional for
 * the same reason: it identifies the app to Analytics and Installations, neither of which is on any
 * path here (`terminal/firebase.ts` already treats it as absent-able, defaulting it to `'emulator'`).
 *
 * ⚠️ **This is not a §7 rule 9 fallback.** Nothing is defaulted and no insecure value is
 * substituted: absent stays absent, and a consumer that genuinely needs one of the two must demand
 * it at its own call site. The three that identity depends on stay hard-required, so a build with a
 * blank api key fails loudly at the form rather than silently signing in against nothing.
 */
const publicSchema = z.object({
  NEXT_PUBLIC_FIREBASE_API_KEY: z.string().trim().min(1),
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: z.string().trim().min(1),
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: z.string().trim().min(1),
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: blankAsAbsent(),
  NEXT_PUBLIC_FIREBASE_APP_ID: blankAsAbsent(),
});

export type PublicEnv = z.infer<typeof publicSchema>;

/**
 * ⭐ The single source of truth for "which `NEXT_PUBLIC_FIREBASE_*` keys are required" —
 * derived from `publicSchema` itself via Zod's own `.isOptional()` (T-259/DEF-235), not a
 * hand-maintained second list. Two lists of required secrets drift, silently; one list that
 * asks the schema cannot.
 *
 * ⛔ **This must be paired with a test pinning its contents** (`env.test.ts`). If the schema
 * ever changes so every field reports optional, this array silently becomes `[]` and anything
 * built on top of it (T-259's deploy preflight) checks nothing and exits 0 — the same failure
 * shape DEF-235 exists to close, one level up.
 */
export const REQUIRED_PUBLIC_ENV_KEYS = Object.keys(publicSchema.shape).filter(
  (key) => !publicSchema.shape[key as keyof typeof publicSchema.shape].isOptional(),
) as (keyof PublicEnv)[];

/**
 * Browser-safe config. These values are public by design (Firebase client keys are
 * not secrets — access is governed by security rules and server-side authorization).
 * Must be referenced statically so Next.js can inline them at build time.
 */
export function publicEnv(): PublicEnv {
  const parsed = publicSchema.safeParse({
    NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  });

  if (!parsed.success) {
    throw new Error(
      'Public Firebase config is incomplete:\n' + formatIssues(parsed.error),
    );
  }
  return parsed.data;
}
