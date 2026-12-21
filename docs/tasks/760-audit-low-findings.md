# T-760 — the audit's low findings: fix the cheap ones, write down the rest (S-14 to S-22, without S-18)

**Status (21 Dec 2026):** shipped, PR #608. **Earlier:** spec, AUDIT-approved 20 Dec with one change (folded in). **Branch:** `fix/t760-audit-lows`. **Register:** DEF-1052 (S-14), 1053 (S-15), 1054 (S-16), 1055 (S-17),
1057 (S-19), 1058 (S-20), 1059 (S-21), 1060 (S-22). S-18 (DEF-1056) is in T-754 slice 2. Source: AUDIT security audit 19 Dec 2026.

Three slices. **A** is code with no outside step. **B** changes the build files and needs GitHub's own run as proof. **C** is what
only Ian can do. Everything not listed under a slice is **accepted** with its reason at the end. Register rows and PR text stay
neutral: what was tightened, never how to misuse it (the repository is public).

## Slice A — code (one builder, one commit)
1. **S-15a: signing out really ends the member's session.** `handleMemberSignOut` (`apps/customer/src/server/diner/member-handlers.ts:133`)
   only clears the cookie; the 30-day cookie stays good if copied. Change: the handler takes the request; when the cookie is a
   CURRENT session (`requireCurrentSession`, `packages/domain/src/loyalty/members.ts:206`) it sets `loyalty_member_logins.set_at = now()`
   for that member (new domain action `signOutMember`, repo update beside `updateOwnLogin`, `packages/db/src/repo/loyalty.ts:254`;
   the diner role already has UPDATE on `set_at` and its row policy, migration 0336:55-57, so NO migration and no grant). A missing,
   stale or forged cookie bumps nothing and still gets the cleared cookie and `200`. Stated consequence: signing out on one phone
   signs the member out on all their phones.
2. **S-16: sign-in and set-up stop showing text taken from the address bar.** `sign-in/page.tsx:45-46,72,90` and `setup/page.tsx`
   pass raw `searchParams` to `FlashBanner`. Change: both pages use `withFlash` and every writer uses `redirectWithFlash`
   (`apps/erp/src/lib/flash.ts:322,415`; signed, HTTP-only, 60 s, needs no session). Writers: `sign-in/actions.ts:99,128,177`,
   `setup/page.tsx:60,63`, `setup/actions.ts:60`, `setup/lib.ts:74,82`. `?next=` must survive: add a `next` nav key shaped by the
   existing `safeNext` check. Remove the four files from the pre-session exemption list in `tests/no-typed-values-in-urls.ts:42-52`
   and update `apps/erp/tests/setup-failure-redirect.test.ts` and `setup-lib.test.ts` to the new redirect shape. `redirect()` stays
   outside `try`.
3. **S-19a: the clock-face routes cap the body while reading it.** `_terminal.ts:23-33` trusts `Content-Length`, then reads it all.
   Change: `readCappedText` (`apps/erp/src/lib/pos-api.ts:29-46`) takes an optional byte cap (default unchanged, 512 KB);
   `readTerminalCall` uses it at its own 256 KB and answers 413 through its own `reply()`.
4. **S-19b: revoking a terminal also revokes its refresh tokens.** `disable()` (`packages/sync-firestore/src/index.ts:170-176`) adds
   `revokeRefreshTokens(uid)` after `updateUser({disabled:true})`. The server path already refuses at once (`verifyIdToken(_, true)`,
   `:247-258`). Accepted remainder: a token already issued still passes Firestore's own rules until it expires (about an hour).
5. **S-19c: the clock inbox caps its text fields.** `firebase/firestore.rules:62-101`: `credentialRef`, `credentialKind`, `method`,
   `assertedIntent` each get `is string && size() <= 200` (check the real longest values first and report them; raise the cap if
   one is longer). Rules tests added beside the existing inbox tests. It takes effect only when Ian deploys the rules (Slice C).
6. **S-20: the Meta webhook does less work before it knows the caller is Meta.** `packages/domain/src/social/inbound.ts:66-78`,
   `channels.ts:240-260`: on POST decrypt only each channel's app secret (the verify token is needed only on GET). And the route
   (`apps/erp/src/app/api/meta/webhook/route.ts`) passes an address limiter before any database work, reusing the limiter the
   clock-face routes already use (report its name and window; if it cannot be reused without a new dependency, stop and report).
   A request with a good signature is never refused by the limiter's answer text in a way Meta would retry-storm: answer 429.
7. **S-21a: the terminal token verifier refuses an emulator in production.** `packages/sync-firestore/src/index.ts:84-104` `app()`:
   the same guard as `apps/erp/src/lib/firebase-auth-admin.ts:83-88`, for `FIREBASE_AUTH_EMULATOR_HOST` and `FIRESTORE_EMULATOR_HOST`.
8. **S-21d: the logger hides more secret-shaped keys.** `packages/core/src/logger.ts:30-49`: add `passwordHash`, `secretHash`,
   `lookupHash`, `v1BcryptHash`, `staffPasscode`, `appSecret`, `appSecretEnc`, `verifyToken`, `verifyTokenEnc`, `keystore`,
   `oobCode` (never `link`: too common a key). Grep `packages/db/schema` for other `*_hash` / `*_enc` / `*secret*` /
   `*token*` column names and add their camelCase forms; list what you added.
9. **S-22: cashier member look-ups are rate-limited per cashier.** `lookupMembersForCashier` (`packages/domain/src/loyalty/redeem.ts:59-75`)
   has no limit. Change: in the POS server action (`apps/erp/src/app/pos/loyalty/actions.ts:32-41`), 30 look-ups a minute per
   signed-in person, the same in-memory limiter as item 6; over it: "Too many searches. Wait a minute." Accepted remainder: any
   cashier may link any member's card to a sale (earn only, `redeem.ts:142,221`; audited `loyalty.card_linked`); a pattern check
   (the same card linked by a cashier many times a day) goes on T-762's manager list.

**Tests, slice A (each with a fail-before by mutation):** sign-out then the old cookie is refused, and a forged or stale cookie
bumps nothing; a crafted `?error=` shows nothing on sign-in and set-up, and real refusals still show, with `next` kept; a chunked
body over 256 KB is cut off without `Content-Length`; `disable()` calls both Firebase calls (stand-in); inbox rule refuses a 201-char
field and accepts today's real values; webhook POST decrypts no verify token and the 121st request in a minute from one address
gets 429 before any database call; production + emulator host throws; the logger hides each added key; the 31st look-up is refused.
**Gates:** `npx tsc --noEmit -p apps/erp` and `-p apps/customer` exit 0; the touched test files; `t734-*`; `t659-s2-face-clock`;
the social webhook tests; `firebase/` rules tests if the emulator runs on the build machine (if not, say so: DEF-1061).

## Slice B — the build files (after slice A; proof is GitHub's own run)
1. **Least-privilege token everywhere.** `app-build.yml`, `ci.yml`, `deploy.yml`, `firebase-rules.yml` get a top-level
   `permissions: contents: read` (`flake-loop.yml` and `pos-shell-build.yml` have it). Read each job first: if one needs more
   (checks, pull-requests, id-token), give that job exactly that and say why in a comment.
2. **Every `uses:` pinned to a full commit id** with the tag in a comment (`actions/checkout@<40 hex> # v4`): checkout, setup-node,
   setup-java, upload-artifact, cache. Get each id from the action's own repository (`git ls-remote https://github.com/actions/<name> refs/tags/v4*`),
   never from memory. New guard test in `tests/unit`: no `uses:` line with a tag or branch ref, except the local `./.github/workflows/…`.
3. **The deploy job names an environment.** `deploy.yml`: `environment: production` on the job that reads `DEPLOY_SSH_KEY` /
   `DEPLOY_HOST`. GitHub creates the environment empty and the job keeps reading today's repository-level secrets, so nothing
   breaks; it lets Ian lock the secrets to `main` (Slice C), the same fix as T-753. Update `tests/unit/deploy-secrets-list.test.ts`.
4. **Pinned server key for the deploy.** `deploy.yml:133` trusts whatever answers (`ssh-keyscan`). Change: when the secret
   `DEPLOY_KNOWN_HOSTS` is SET, write it to `known_hosts` and use it only: no scan, strict host-key checking, and the job fails if
   the server's key does not match (AUDIT, 20 Dec). The scan with a `::warning::` runs ONLY while the secret is absent.
   (`// shortcut: falls back to ssh-keyscan until Ian adds DEPLOY_KNOWN_HOSTS; then delete the fallback.`) The guard test pins
   "set means no keyscan"; the register row notes that the fallback is removed once the secret exists.
   The repository is public, so items 1 and 2 are worth more than their LOW label: they stay in this task.

## Slice C — Ian's steps (BOSS walks him through; none blocks A or B)
- After B is merged: Settings, Environments, `production`: limit to `main`, add `DEPLOY_SSH_KEY`, `DEPLOY_HOST` and
  `DEPLOY_KNOWN_HOSTS` there, run one deploy, then delete the repository-level copies.
- `DEPLOY_KNOWN_HOSTS` value: `ssh-keyscan -t ed25519 159.223.46.224`, compared by eye with the key the server shows
  (`ssh root@159.223.46.224 'cat /etc/ssh/ssh_host_ed25519_key.pub'`).
- Turn on "Require actions to be pinned to a full-length commit SHA" (Settings, Actions) once B is on main.
- S-19c takes effect at the rules deploy (move runbook step 0.3b), from a clean copy of `main`.
- S-21c: read the live Caddy file (`grep -n -A3 erp2 /etc/caddy/Caddyfile`); if the ERP block has no `request_body`, add
  `request_body { max_size 26MB }` and reload. `docs/ops/provision.sh:156-159` gets the same line in slice A's commit.

## Accepted, with the reason (register status `accepted`, no code)
- **S-14 (DEF-1052).** The line-action PIN rule (`pos.require_pin_line_actions`) is off by default; an offline till has to be
  trusted to say it was offline, and every such action is audited (`pos.line_action_unapproved`). Receipt numbers chosen by the
  device are how offline numbering works. T-755 S2/S3 and T-761 narrow who the actor can be. Look again if the rule is turned on.
- **S-15b (DEF-1053, second half).** Member passwords use the same scrypt as PINs. With 8-character passwords and the wrong-try
  limit this is adequate; raising the cost needs a new hash format that carries its settings. Not now.
- **S-17 (DEF-1055): deferred, not refused.** Renaming the session and pairing cookies to the `__Host-` form would sign everyone
  out and un-pair every tablet (the 400-day cookie is the only thing that carries a pairing). It needs a read-both, write-new
  change and a tablet test. Do it after Lipa's switch (1 Feb 2027), as its own task.
- **S-21e.** The `drizzle-orm` advisory is not reachable from this code (AUDIT). Upgrade with the next dependency pass.
- **S-21 backups.** Backups are not encrypted before they leave the server. Accepted ONLY if the place they are kept is private:
  the builder reads `docs/ops` and the backup script and states in the register row where backups go and who can read that place
  (if the repo cannot say, write "not determined" and it becomes a question for Ian).
- **S-17, optional split (AUDIT):** the customer app's lobby and diner cookies could move to `__Host-` earlier at a quiet hour
  (it signs out only waiting guests and diners). Not in this task.

## For Ian to confirm
Signing out on one phone signs a member out on all their phones. 30 member searches a minute per cashier. The `__Host-` cookie
change waits until after Lipa's switch.
