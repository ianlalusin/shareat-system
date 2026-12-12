> **Status:** RULED 10 Dec 2026, not started.

# T-695 — Two permission screens with one look: the PERSON table and the JOB table (rebuilt Access defaults), each with a "Reset to job defaults" batch
Status: RULED (Ian, 10 Dec 2026) — build in the next BOSS session, after the wrap-up. No migration. Sonnet builder; Sonnet auth audit mandatory before merge.

## Ian's words (10 Dec 2026)
- "why do we have so many places to set these? i am imagining something like this: STORE (on the nav bar) · ROLE: Cashier (Primary), Server · columns Permission | Org Wide (toggle) | This Store (toggle) | Explanation ('This staff can record sales org wide but not on this store') | reason to revoke (activate only when any tickbox is unticked)".
- "yes to both" — keep Access defaults as the job page; an "All stores" switch on a store-level permission also covers stores the person is assigned to later.
- "add a role base permission reset button to reset all permission based on current role the user holds, when clicked will pop up a modal listing affected permissions current state and after reset state, admin can tick untick … so batch permission update can be executed".
- "create a separate screen where admin can manage permissions by role … choose cashier … then apply to all current cashier" → BOSS proposed rebuilding Access defaults instead of a third screen → Ian: "yes rebuild access defaults that way plan now execute after wrap up make plan as detailed as possible that the agent to read it will need no questions".

## Facts (origin/main 80718a93; details in specs/research/695-permissions-facts.md)
- Person page: apps/erp/src/app/admin/users/[personId]/page.tsx — T-688 Permissions component permissions.tsx rendered ~L370; old "Capability grants" table ~L373-516 (revoke grant with reason; "Hold in their own right" for position-sourced rows).
- Person actions: apps/erp/src/app/admin/users/actions.ts — setCapabilityGrantAction ~L150 (incl. positionGrantId "hold in own right"), blockCapabilityAction ~L367 + the unblock action. Grant/revoke/block/unblock gated by grant_capability; role assignment by manage_users.
- Job page: apps/erp/src/app/admin/access-defaults/{page.tsx, grid.tsx (DesktopGrid/MobileSections), actions.ts (toggleDefaultAction, sameForEveryStoreAction, copyDefaultsAction), lib.ts}. Store chosen by ?store= with its own Select (page.tsx ~L100). Route gate: route-capability.ts '/admin/access-defaults': 'grant_capability'; '/admin/users': 'manage_users'.
- Shared capability list: apps/erp/src/app/admin/capability-list.ts L12-60 (groups + order; mirror test t688-permissions-mirror).
- Domain: packages/domain/src/people/position-defaults.ts setPositionDefault ~L318 (reconciles holders), reconcilePositionGrants ~L227; packages/domain/src/people/capability-blocks.ts block ~L76 / unblock ~L136 (both bump POS state_version — reuse that helper); packages/auth roles.ts grantCapabilityAsActor ~L657; packages/auth authorize.ts heldCapabilities ~L372 (effective access incl. blocks); CAPABILITY_SCOPE = 'store' | 'org' per capability.
- Store picker: apps/erp/src/components/ui/StorePicker.tsx (remembers the last store). Use it on BOTH pages.
- Audit catalogue (packages/db/src/audit/catalogue.ts ~L466-470) has capability.granted, capability.blocked, capability.unblocked, position_default.backfilled. ADD (same def() style, category 'security', severity 'high', scope 'org', task 'T-695', ADMIN): `capability.grant_revoked` (entity 'persons'), `position_default.set` (entity 'position_capability_defaults'), `permissions.reset_applied` (entity 'persons'; after = {batchId, reason, personIds, changes}). Every row a batch writes carries after.batchId (uuid). No new column (audit `after` is json). Re-measure the catalogue count caps (t402-s1b, t453).

## What to build

### 1. Shared pieces — new folder apps/erp/src/app/admin/permissions/
1.1 `effective.ts` (server-only): `loadPermissionRows(tx, actor, {personId, storeId})` → one row per capability in capability-list order:
  `{capability, label, group, scope, jobHere: boolean, jobAllStores: boolean|'mixed', personHere: boolean, personAllStores: boolean|'mixed', jobNames: string[], exceptions: Array<{kind:'grant'|'block', storeId: string|null, id, reason, by, at}>}`.
  Built from existing reads only: role matrix, position defaults of the person's open employments per assigned store, non-position person_grants, person_capability_blocks; personHere must equal heldCapabilities(…, storeId) (assert in a test).
1.2 `sentence.ts` (pure): the "What it means" text. Exact phrases (tests pin them):
  "From Cashier at Lipa" · "From Cashier and Server at Lipa" · "From their role (Manager)" · "Given to this person at Lipa" · "Given to this person at all their stores" · "Off for this person at Lipa (still on at Malvar)" · "Off for this person at all their stores" · "Not given". Org-level permissions drop the store part ("Given to this person", "Off for this person").
1.3 `ResetModal.tsx` (client): props `{rows: Array<{key, personName?, label, where: string, now: 'On'|'Off', after: 'On'|'Off'}>, action, hidden, mode: 'person'|'job'}`. House FormModal + DialogActions (T-691 action row: primary rightmost). One checkbox per row, all ticked by default; "Select all" / "Select none"; one Reason field (FormGrid Field size L, required, ≥ 8 chars); primary text "Reset N permissions" (N = ticked; disabled at 0). Empty-state text exactly: person — "Nothing to reset — this person has only what their jobs give."; job — "Nothing to reset — everyone in this job has exactly the job's permissions."
1.4 Domain `packages/domain/src/people/permission-reset.ts`: `applyPermissionReset(tx, actor, {storeId, items: Array<{personId, kind:'grant'|'block', id}>, reason})`:
  - authorize grant_capability at storeId (org-level items: org);
  - refuse self: "You cannot reset your own permissions."; refuse a super_admin target; an admin target needs super_admin authority (reuse the rank rule in capability-blocks assertMayChangeBlocksOn);
  - reason ≥ 8 chars else "Give a reason of at least 8 characters.";
  - ONE transaction: lock and re-read every item first; if any item is gone or changed since the modal opened, refuse the WHOLE batch with "Someone changed these permissions while the window was open — reopen and try again." (nothing saved); then revoke each grant / lift each block with the reason;
  - audit: one permissions.reset_applied + one capability.grant_revoked / capability.unblocked per item, all with the same after.batchId;
  - bump POS state_version once per affected store;
  - never touches position defaults, employments or roles.

### 2. Person page — /admin/users/[personId]
2.1 Replace BOTH the T-688 Permissions component and the old "Capability grants" table with one "Permissions" section:
  - Header: "Looking at" + StorePicker; then "Jobs: Cashier (primary), Server · Role: Staff".
  - Toolbar: search box (filters labels); chips "All" / "Changed for this person"; "Reset to job defaults" button (secondary; hidden for self and for a target the viewer may not change).
  - Table grouped by capability-list groups (collapsible). Columns: Permission | This store | All stores | What it means. When a pending switch change makes an exception, an inline Reason field (≥ 8 chars) and Save/Cancel appear on that row only.
  - Store-level permission: two switches. Org-level permission: one switch under "All stores"; the "This store" cell reads "works everywhere".
2.2 Switch rules — server action `setPersonPermissionAction` → domain `setPersonPermission(tx, actor, {personId, storeId, capability, where: 'here'|'all', on, reason?})`, which only calls the existing grant / revoke / block / unblock functions (no new authorisation logic):
  - OFF something the job gives → block. "This store": block at storeId. "All stores": org-level capability → block with store null; store-level capability → a block at every store the person is currently assigned to.
  - ON something the job does not give → hand grant (grantCapabilityAsActor). "This store": at storeId. "All stores": org-level → org grant; store-level → a grant at every assigned store.
  - Back to the job's value → remove the exception (revoke the grant / lift the block). No reason needed.
  - Every exception needs the reason (≥ 8 chars).
  - LATER STORES (Ian: yes): when a person is assigned a new store, copy their "all stores" exceptions to it. Store the intent as the exception reason prefix "[all stores] " on each row written by an "All stores" switch, and in the existing store-assignment flow (find the function that adds a store to a person's scope / opens an employment at a store) call a new `inheritAllStoreExceptions(tx, actor, personId, newStoreId)` that copies every live grant/block whose reason starts with "[all stores] " to the new store. Test both grant and block inheritance.
  - "Hold in their own right" is removed (a job-given row just reads "From Cashier at Lipa").
2.3 "Reset to job defaults" → ResetModal (person mode) with one row per exception of this person at the picked store, plus org-level exceptions; Now/After from 1.1; submit → applyPermissionReset.
2.4 Everything else on the page stays (role assignment, employment, credentials); keep the T-683 card order.

### 3. Job page — /admin/access-defaults (rebuilt)
3.1 Header: StorePicker (replaces the ?store Select; keep ?store= working as a deep link) and a Job picker (Select of the store's positions, standard positions first). Keep "Copy from another store" (copyDefaultsAction) and "Same for every store" (sameForEveryStoreAction) as secondary actions with their current confirm behaviour.
3.2 Table for the picked job, same look as the person table: Permission | This store | All stores | What it means ("Every Cashier at Lipa gets this" · "Cashiers get this at every store" · "Not part of this job") | blocked note ("3 people blocked" link, from T-688).
  - This store switch → toggleDefaultAction (position, store) as today (holders reconciled).
  - All stores switch → set the default at every active store in ONE transaction by calling setPositionDefault per store (standard positions only; a store-made position shows "This store only" and has no All stores switch).
  - No reason needed for job defaults. Each change audited with position_default.set (add the write inside setPositionDefault if it is not there; keep reconcile behaviour unchanged).
3.3 "Apply to everyone in this job" (secondary button) → ResetModal (job mode): rows = every current holder of the job at this store × each of their personal exceptions on capabilities this job covers; row text "Maria Santos — Verify a sales day — Lipa — Now Off — After On"; all ticked; untick to keep one person's exception; one reason; submit → applyPermissionReset with all ticked items.
3.4 Phone (390px): the wide grid is replaced by stacked rows (label; the two switches on one line; the sentence). 44px taps.

### 4. Rules every screen follows
FormGrid + action row (T-691), spacing 8/16/32 (T-687), icon buttons keep words (T-690), no arrows, plain words, compact; errors say "check the internet" only when offline (T-663 interim rule).

## Tests (each red without its fix; run the mutants and list them)
1. Both tables list exactly the capability-list set and order (extend t688-permissions-mirror to the new components).
2. personHere equals heldCapabilities for a fixture with role + two jobs + a grant + a block.
3. Switch rules: OFF-from-job → block; ON-not-from-job → grant; back-to-job removes the exception; reason required only for exceptions; org-level single switch.
4. "All stores" OFF and ON on a store-level permission write one row per assigned store; assigning a new store later copies them (grant and block).
5. Person reset: rows = exactly the exceptions; unticked rows kept; all-or-nothing (fail item 3 → nothing changed); stale item → whole batch refused with the exact sentence; self refused; super_admin target refused; admin target needs super_admin; reason < 8 refused; audit = one reset_applied + per-item rows with one batchId; POS state_version bumped for each store.
6. Job reset: rows = holders × exceptions; unticked person kept; same atomicity, staleness and audit checks.
7. Job table: This store switch behaves as toggleDefaultAction (holders reconciled); All stores sets every active store; store-made position has no All stores switch; position_default.set audited.
8. Gates: a person without grant_capability gets ✗ on both pages and every action by direct POST; route-capability rows unchanged.
9. Update, never weaken, existing pinned tests: unit position-defaults-callers (add the new callers), t336/t337 render tests, t688 mirror and audit tests, access-defaults page tests; label/COMMANDS census; touch-target, t691, t687 baselines via census:write only.

## Gates and Done
tsc -p apps/erp (+ temp tsconfig for package tests); unit; census write; all guards; integration for people, auth (full group), access-defaults and admin users on a fresh _test DB. Screenshots 1280 + 390: person table (normal, "Changed for this person", inline reason), person reset modal, job table, job "Apply to everyone" modal. CR = 0. Branch feat/t695-permissions-tables, bundle, ≤ 10-line report with mutants and screenshot paths.

## Out of scope
Role-assignment UI, new capabilities, creating/removing positions, any migration, permission templates.

## BOSS rulings from the audit (fix job, 11 Dec 2026)

1. **Escalation guard.** `setPersonPermission` (turning ON) and `grantCapabilityAsActor` refuse a permission the actor does not hold (at that store for a store-level one) and any `SUPER_ADMIN_ONLY_CAPABILITIES` member unless the actor holds super-admin authority: "You cannot give a permission you do not have yourself." One helper, `assertMayGiveCapability` (packages/auth).
2. **Refusal tests added** for every allowed path named in the audit (other org's person/store, reset and position default with another org's store, atStoreId branch in the auth tests, self, admin-on-admin, manager with `manage_users` only).
3+4. **"[all stores]" blocks** are copied to a store ONLY when it is NEWLY added to the person's scope, from one place: `accessRepo.grantStoreScope` (every path: hire, re-hire, fan-out, manual scope, the admin-appointment fan_out in `assignRole`, new store). `inheritAllStoreExceptions` and its three call sites are gone. The marker is stripped (`stripAllStoresMarker`) from the person's remaining blocks for that capability when the permission goes back ON (any store, or all stores) or a reset lifts one. Because `person_capability_blocks.reason` is immutable (app role may only lift), stripping = lift + re-insert unmarked, same setter. Reading of "All stores turned OFF": the all-stores switch going back to the job's setting; switching OFF at one store leaves the other marked blocks marked.
5. **Revoke guard.** Turning "All stores" OFF on a permission held by a person-level hand grant (and the job gives nothing, so no reason panel appears) opens `ConfirmDestructive tier="confirm"` (no retype, one sentence naming the permission). Store-level switches stay one tap (reversible, audited). t412 census row restored (C, `PersonTable.tsx`). NOT covered: a hand grant under a job-given permission goes through the existing Reason panel instead.
6. Job table "blocked" links are 44px (`min-h-11`).
7. **Dead doors deleted:** `setCapabilityGrantAction`, `blockCapabilityAction`, `unblockCapabilityAction` and the tests that only pinned them. FOLLOW-UP: the old DesktopGrid / MobileSections / users-lib helpers that fed them may go in a later cleanup; their names stay in `docs/production-caller-baseline.txt` until deleted. The "hold in own right" (`positionGrantId`) screen path left with the old action; `grantCapabilityAsActor` still supports it.
8. A reset or "All stores" for a person with no store refuses: "This person works at no store yet."
