# T-754 — back-office scope checks (audit S-02 DEF-1040, S-03 DEF-1041)

**Status (21 Dec 2026):** slices 1 to 3 shipped, PR #617. Known nit for the handoff: the staff page check for a non-staff target ignores rank.

**Source:** security audit 19 Dec 2026, findings S-02 and S-03. Ian, 19 Dec, via AUDIT: "ok do 1 and 2 and close other gaps too". Rulings below are BOSS, 19 Dec, security-default; Ian may amend.

## S1 — pay rate only for an employment at the gated store (S-03)
`packages/domain/src/payroll/index.ts` `setPayRate` authorizes `set_pay_rate` at `input.storeId` but never checks that `input.employmentId` belongs to that store.
- After `authorize`, load the employment (`employmentRepo.getEmployment`). Refuse unless it exists, `orgId === actor.orgId` and `storeId === input.storeId`. Copy the shape and wording of `previewSeparation` in `packages/domain/src/payroll/separation.ts` ("that employment does not exist at this store").
- Grep every other caller that writes pay rates or reads `employmentId` from input next to a store-gated `authorize` in `packages/domain/src/payroll/` and list any with the same gap in the report. Fix only `setPayRate` unless the fix is the same three lines.
- Tests (integration): store-A `set_pay_rate` grant + store-B employment is refused and writes no row; same-store succeeds.

## S2 — store scope changes: scope rule, rank rule, audit row (S-02)
`apps/erp/src/app/admin/users/actions.ts` `setStoreScopeAction` checks only `manage_users` and that the store is in the org.
Move the decision into the domain as `setStoreScopeAsActor(tx, actor, { personId, storeId, granted })`, beside `assignRoleAsActor` (same file or folder, same style). The action keeps only form reading, the retype check for removal, and the flash message.
Rules, all enforced in the domain function:
1. `authorize(manage_users)` and store-in-org, as today.
2. **Scope rule:** the actor may grant or remove only a store inside the actor's own store scope. An actor with org-wide scope (admin, super_admin: use the same helper `authorize()` uses to decide store scope) may change any store.
3. **Rank rule:** the actor may not change the scope of a person whose role outranks the actor's. Reuse the rank comparison `assignRoleAsActor` uses; do not write a second ladder.
4. **Audit row** for every grant and every removal: actor, target person, store, direction, in the same audit mechanism `assignRoleAsActor` uses.
5. Refusals use the house refusal helper with a plain sentence (no blaming the internet).
- Tests (integration), one per rule, each proving the refusal fires and nothing was written: out-of-scope store grant to self; out-of-scope store grant to another; removal against a higher rank; plus one success that asserts the audit row.
- `docs/decisions/CAPABILITY-MATRIX.md`: no new capability. If the matrix describes `manage_users`, add one line for the scope and rank limits.

## Not in scope
S-11 (slicer rate org-wide) and S-18 (shortage charge target): next slice of this task.

## Gates
`tsc -p apps/erp` · the new/changed test files (typecheck them too) · unit project · CI runs the full suite.

## Slice 2 (S3, S4, S5) — audit S-11 DEF-1049 and S-18 DEF-1056
Rulings are BOSS, 20 Dec 2026, security-default; Ian may amend. New branch stacked on slice 1 (`fix/t754-scope-checks`). No migration, no new capability, no screen redesign.

### S3 — the slicer per-kg rate is an org-wide setting, so it needs an org-wide right (S-11)
`packages/domain/src/production/slicer-pay.ts` `setSlicerPayRate` writes a rate every store's slicer pay reads, but authorizes `set_pay_rate` at `input.storeId` only.
- **AUDIT ruling, 20 Dec:** `set_pay_rate` is a STORE-scoped capability, and `authorize()` with no store on a store-scoped capability refuses everyone, admins included. So the gate is "holds `set_pay_rate` at EVERY store in the org": loop `authorize(tx, actor, 'set_pay_rate', { storeId })` over every store of the actor's org, and on the first refusal throw this sentence: "The slicer rate applies to every store, so only someone who sets pay for the whole organisation can change it." This reuses the one real gate (role scope, store grants and per-store blocks all count). An org with no stores is refused. Do not import anything from `apps/erp` into the domain.
- The page's display check runs the same loop with `can()`.
- `storeId` leaves `SetSlicerRateInput` if nothing else reads it; the action (`apps/erp/src/app/inventory/production/slicer-pay/actions.ts`) and the page stop sending it. If the page hides or shows the form by a store-scoped check, switch that display check to the same org-wide question so nobody sees a form they cannot save.
- Tests (integration): a store-scoped `set_pay_rate` grant is refused and no row and no audit row is written; an admin whose ROLE is limited to some stores is refused; an org-wide admin BLOCKED for `set_pay_rate` at one store is refused; an org-wide holder succeeds. Mutation proof: drop the loop, and check only the first store; each must turn a test red.

### S4 — a till shortage may only be charged to someone who works at that store (S-18, first half)
`packages/domain/src/till/index.ts` `chargeTillShortage` accepts any person in the org.
- Find the list the Till screen's person picker offers for that store (`apps/erp/src/app/till/`). The domain check must accept exactly the people that list can offer and refuse everyone else: reuse the same repo read (or a by-id form of it) inside `chargeTillShortage`, after `authorize` and after the exists-in-org check. Do not write a second definition of "works at this store".
- AUDIT musts: the store comes from the count line (`line.storeId`), never from input; the by-id read is the picker's own query, not a copy. Report whether the picker lists only CURRENT staff (then a shortage cannot be charged to someone who has left: BOSS tells Ian; do not widen it here).
- If the picker today offers people from other stores, STOP and report what it offers and why; do not narrow the screen on your own.
- Refusal: "That person does not work at this store - choose someone from the list."
- The same check goes on any sibling in the same file that charges a named person for a count at a store (grep `personId` next to `resolve_till_variance`); list what you found.
- Tests (integration): a person with an employment only at store B is refused for a store-A count and nothing posts; a store-A person still posts as before.

### S5 — government numbers and deduction ticks only for a person employed at the gated store (S-18, second half)
`packages/domain/src/payroll/rates.ts` `setGovernmentIds` and `setStatutoryDeductions` authorize `enrol_staff` at `input.storeId` and then trust `input.personId`. Today's only caller derives both from one employment, so this is a missing guard, not a live hole.
- After `authorize`, refuse unless the person has an employment at `input.storeId` in the actor's org. Same shape and wording as slice 1's `setPayRate` check; use slice 1's helper exactly, including how it treats ENDED employments, so the three checks behave the same.
- Tests (integration), one per function: `enrol_staff` at store A plus a person employed only at store B is refused and nothing is written (no number, no tick, no audit row); the same-store case still saves.

### Gates and report
`tsc -p apps/erp` · the new and changed test files (typecheck them too) · the till, payroll and production integration folders · every guard test the change trips. Fail-before by mutation for each of the four new checks (commit first, mutate, restore with `git checkout -- <file>`). Also list (no fixes) every other write to an org-wide table that is gated by a store-scoped `authorize` (the S-11 shape). Report: what the Till picker offers; siblings found; totals; anything not run.
