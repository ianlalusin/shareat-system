# T-759 — "Invite": an admin makes a person's email login from the Users screen (bible row 591)

**Status (21 Dec 2026):** b and c shipped, PR #618. Admin invites stay off until Ian sets the server setting LOGIN_INVITE_FIREBASE_PROJECT_ID. **Earlier:** spec, AUDIT-approved with conditions 20 Dec (all folded in below). **Branch:** `feat/t759-admin-invite`.
**Register:** DEF-1065 (audit S-23, MED). **Owner ruling (Ian, 19 Dec, row 591):** no public sign-up; every login is
made by an admin or super admin, or by an admin-sent invite link. Self sign-up is off in the Firebase project.

## What is wrong today
To give a manager an email login, somebody opens the Firebase console, makes the account, copies its id, and pastes it into
"Link an email account" (`apps/erp/src/app/admin/users/[personId]/page.tsx:311-323`, `linkFirebaseCredential`,
`packages/auth/src/credentials-admin.ts:146`). Only Ian can do the console half. The app never creates a Firebase user and has no
"forgot password" (`createUser`, `generatePasswordResetLink`: no caller anywhere).

## The goal
An admin types the person's email on the Users screen, presses Invite, and gets a set-password link to hand over. No console.

## Also fixed here: S-23 (DEF-1065), the existing link and unlink have no rank rule
`linkFirebaseCredential` (`credentials-admin.ts:146-170`) and `unlinkCredential` (`:195`) check only `manage_users` and same org.
So an admin can attach an account they control to a more senior person and sign in as them, or remove a senior person's login.
**Ruling 0:** link, unlink, invite and new link all refuse when the target person outranks the actor (equal rank allowed, as
T-242 rules for role changes; one shared helper on the `ROLE_RANK` ladder, `packages/auth/src/roles.ts:339-378`). Unlink keeps
`refuseIfLastWayIn`. The refusal writes nothing. Keep the register row and PR text neutral (what was tightened, not how to misuse it).

## Rulings
1. **One domain action, `inviteEmailLogin(actor, driver, { personId, email })`,** beside `linkFirebaseCredential` in
   `packages/auth/src/credentials-admin.ts`. Refusals, in this order, each with its own plain sentence:
   - `authorize(manage_users)`; `requirePersonInOrg`; never for yourself.
   - **Rank (ruling 0):** the person's role may not outrank the actor's (sentence shaped like `roles.ts:521`). Whoever holds the
     link sets the password, so without this an admin could make a super admin's login and sign in as them. Accepted and written
     in the register: with equal rank allowed, an admin who invites another admin holds that person's link; that is why the link
     is shown once and every link is on the audit trail.
   - **Role may use email sign-in** (`accessRepo.personMayUseEmailSignIn`, the same check sign-in uses, `sessions.ts:475`):
     otherwise "Staff sign in with a PIN. Issue a PIN from Staff."
   - The person already has a live email login: "This person already has an email login."
   - Email shape (new `ADMIN_INVITE_RULES` in `packages/domain/src/field-rules/admin.ts`, trimmed, lower-cased, 254 max), and the
     email belongs to another person (`personsRepo.findPersonByEmail`): "That email belongs to somebody else."
2. **The Firebase half goes through an injected driver,** exactly as terminals do (`TerminalIdentityDriver`,
   `packages/domain/src/attendance/terminals.ts:28`; made by `createFirestoreTerminalDriver()` in `packages/sync-firestore`, the only
   Admin app that holds a service account). New port `LoginInviteDriver { createUser(email): Promise<{ uid }>;
   passwordLink(email): Promise<string>; hasSignedIn(uid): Promise<boolean>; deleteUser(uid): Promise<void> }` and
   `createLoginInviteDriver()` in `packages/sync-firestore/src/index.ts`. Sign-in itself stays credential-free
   (`apps/erp/src/lib/firebase-auth-admin.ts`, T-232 decision 2): the driver is passed only into this admin action.
   - `createUser` makes the account with the email and NO password, so nobody can sign in until the link is used.
   - The email already has a Firebase account: refused, "That email already has an account. Check whose it is, then link it by hand
     below." (The paste-an-id form stays for that case. Auto-linking an account whose password somebody already knows would hand
     them this person's access.)
3. **Order, because two systems cannot share one transaction:**
   (a) all checks of ruling 1 in a transaction; (b) `driver.createUser`; (c) one transaction: link the credential (the existing
   insert and the existing `credential.linked` audit row, payload gains `via: 'invite'`) and save the email as the person's email
   identity (`personsRepo.insertEmailIdentity`, skipped when it is already theirs); (d) `driver.passwordLink`.
   - (c) fails: `driver.deleteUser(uid)` so the next Invite is not blocked by a stray account. It deletes ONLY the uid this same
     call just created (held in a local variable); it never looks an account up by email. If that also fails, log it with the
     uid and say "The login was not made. Tell an administrator: a stray account was left behind."
   - (d) fails: the login exists; the screen says "Login made. The link could not be made; press New link."
4. **New link.** A second action `newPasswordLink(actor, driver, { personId })`, same gates and rank rule, allowed ONLY while
   `driver.hasSignedIn(uid)` is false. Firebase's link runs out (about an hour), so an invite that was not used in time needs this.
   Once the person has signed in, no admin can make a link for their account from this screen (that would be a silent takeover).
   A forgotten password after that stays what it is today (Ian, in the console): not in this task, listed for Ian below.
   Known and written in the register: a new link does not cancel an older one that has not run out yet (Firebase's codes live
   until used or expired).
5. **The link is shown once and kept nowhere.** Not in a URL, not in a flash cookie, not in a log, not in the audit row. No logger
   call may take the driver's return value, and a thrown driver error is logged by its code only, never its message (a message
   could carry the link). The response is not cached. The action
   returns it to the form (`useActionState`; read the Next docs in `node_modules/next/dist/docs` first), which shows it with a
   "Copy link" button and one line: "Send this to the person. It works once and runs out in about an hour."
   No continue URL is set; if one is ever added it is a constant on the server, never taken from input (`// shortcut: Firebase's own page, no redirect back to the ERP; add a continue URL once the ERP origin is an authorized domain`).
6. **Audit.** `credential.linked` (existing) for the login. One new action `credential.invite_link_made` (security, high, org,
   persons, ADMIN) for EVERY link made, first or new: person id, whether first or new. Never the email, the uid or the link.
7. **Screen** (`apps/erp/src/app/admin/users/[personId]/page.tsx`, "Sign-in accounts" card; nothing else on the page moves):
   - No email login and the role may use one: an "Email" field and an "Invite" button above the paste-an-id form, which stays but
     moves under a "Link by hand" disclosure.
   - Email login exists and has never been used: a "New link" button on that row.
   - Compact, table rows not cards, button faces one or two words, no arrows, 44px taps. "Invite" is a plain button (not
     `ConfirmDestructive`), so `t412-destructive-census` numbers do not move; if they do, stop and report.
   - Actions in `apps/erp/src/app/admin/users/actions.ts` follow `linkFirebaseAction` (`:152`): `requireActor`, `withOrgPrincipal`,
     field rules, domain action, with `createLoginInviteDriver()` passed in.
8. **Not in this task:** sending the email from the app (no mail library exists; the admin sends the link), a "has a login" column
   on the Users list, forgotten-password after first sign-in, any change to PIN sign-in.

## The Firebase move (T-625)
⚠️ The live ERP still signs in on the OLD system's Firebase project, where public sign-up is still open. Invite works there too,
but "only an admin or an invite makes a login" becomes true only after the move. Build now; Ian decides whether it goes live
before or after the move night (recommended: after).
Invite works on whichever Firebase project the server is pointed at. The move copies accounts by the ids in `person_credentials`
(`scripts/firebase-move/select-uids.ts`), so an invited login is carried over. A LINK made before the move is dead after it: press
New link. Not proven: that an account with no password yet imports cleanly; AUDIT checks one such account after the move, or Ian
simply does not invite anyone in the hours before it.

## For Ian
- After this is live: invite one test manager, open the link, set a password, sign in. That is the only proof against the real
  Firebase; every automated test uses a stand-in driver.
- Decide later: who may reset a forgotten password once someone has signed in (today only you, in the console).

## Files the builder must reach
- `packages/auth/src/credentials-admin.ts` (+ its index export), `packages/domain/src/field-rules/admin.ts`,
  `packages/sync-firestore/src/index.ts`, `packages/db/src/repo/persons.ts` only if `insertEmailIdentity` needs an "already theirs" guard.
- `apps/erp/src/app/admin/users/actions.ts`, `[personId]/page.tsx` (+ one small client form component for the shown-once link).
- `packages/db/src/audit/catalogue.ts` (+1) and both ceilings (`packages/db/tests/t402-s1b-catalogue.test.ts:95`,
  `t453-item-audit-catalogue.test.ts:23`: 456 on main; other unmerged branches add 2, 1 and 1: report the number set).
- `docs/decisions/CAPABILITY-MATRIX.md:150`: `manage_users` now also covers inviting; note the rank rule on link, unlink and invite.
- `docs/DEFECTS-REGISTER.md`: DEF-1065 row (S-23, found 20 Dec 2026 by the AUDIT security audit), `fixed` (T-759).
- `tests/unit/domain-actions-have-callers.test.ts` if the two new actions fall under it.

## Tests (stand-in driver that records calls)
- Each refusal of ruling 1 fires and the driver was NOT called: no `manage_users`; other org; self; a person who outranks the
  actor (admin inviting a super admin); a staff-role person; a person who already has an email login; bad email; email of another person.
- Happy path: driver `createUser` once, one live firebase credential with that uid, the email identity saved, `credential.linked`
  with `via: 'invite'`, one `credential.invite_link_made`, the link returned and present in NO audit row.
- Email already has a Firebase account: refused, nothing written.
- (c) fails (force the unique-uid clash): `deleteUser` called with the uid, no credential row, no audit row.
- (d) fails: credential stays, the "press New link" answer.
- New link: allowed when `hasSignedIn` is false; refused when true; refused for a senior person; one audit row each time.
- Sign-in with the invited uid resolves to the person through the existing `resolveVerifiedSignIn` (no change there).
- Screen: Invite shows only when ruling 7 says so; the link never appears in the redirect URL.
- S-23: an admin linking an account to a super admin is refused and nothing is written; an admin unlinking a super admin's login
  is refused; equal rank is allowed for both; the existing link and unlink tests still pass unedited.
- The link appears in no log line (spy on the logger across the happy path and a thrown driver error whose message holds a link).
- Fail-before by mutation: remove the rank check from invite, from link and from unlink (three runs); remove the `hasSignedIn`
  gate; remove the compensation `deleteUser`.

## Gates
`npx tsc --noEmit -p apps/erp` exit 0; `packages/auth/tests/integration/credentials-admin.test.ts`, `t402-s2-security-events`,
`roles.test.ts`; `apps/erp/tests/admin-users-lib.test.ts`, `t343-s7-admin-refusals`, `t343-s6b-admin-users-labels`,
`t412-destructive-census`, `t440-s9-*`; t402-s1b and t453; new package test files typechecked with a temporary tsconfig.
