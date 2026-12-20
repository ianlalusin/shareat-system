# T-754 — back-office scope checks (audit S-02 DEF-1040, S-03 DEF-1041)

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
