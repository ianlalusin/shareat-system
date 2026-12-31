# The capability matrix

| | |
|---|---|
| **Status** | Proposed 2026-08-25 by the Opus planner, at Ian's instruction (*"for now design it as they are manager, I'm the admin. Do the matrix."*) |
| **Governs** | T-121, bible row 114 |
| **Becomes** | A typed, exhaustive table in code with a build guard — this document is the decision, that file is the enforcement |

## How to read this

**Four roles**, each strictly containing the one below it in *authority* but **not** in scope:
`super_admin` › `admin` › `manager` › `staff`.

**Scope column:** `store` means the check also tests the actor's store list; `org` means it applies
org-wide. **Scope and capability are independent** — holding a capability never implies holding it
everywhere (bible row 114).

**Every ✅ needs a test proving the ✗ fires.** A capability with no denial test is a checkbox, not
a control — DEF-051 and DEF-052 are both that failure, already shipped in v1.

**Franchise owners are `manager`** for now, and Ian is `admin` of every org. So **read the manager
column as "what a franchise owner can do to run their restaurant."** If it is missing something
they need weekly, the boundary is wrong.

---

## Sales and cash

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `record_sale` | store | ✅ | ✅ | ✅ | ✗ | The POS. Everyone on shift. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic — Ian's ruling to shrink the staff baseline |
| `submit_sales_day` | store | ✅ | ✅ | ✅ | ✗ | Cashier closes their own day. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `verify_sales_day` | store | ✅ | ✅ | ✅ | ✗ | **Segregation:** the person who submits should not be the one who verifies |
| `void_sales_day` | store | ✅ | ✅ | ✅ | ✗ | v1's `canVoidRecords`, promoted to a role-level capability |
| `record_statutory_discount` | store | ✅ | ✅ | ✅ | ✗ | T-137. **Staff-open deliberately** — until POS v2 every row is transcribed from the store's paper SC/PWD logbook, and the person holding that book is a cashier. Manager-gating it is how the register stays empty. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `void_statutory_discount` | store | ✅ | ✅ | ✅ | ✗ | T-137. **The asymmetry with the row above IS the control.** The burden of proof in a BIR audit is on the seller, so withdrawing a statutory record is supervisory — same shape as `void_sales_day` |
| `approve_pos_correction` | store | ✅ | ✅ | ✅ | ✗ | T-424 (⭐ T-671 S2, Ian 2 Dec 2026 "Like v1: reason only": voiding a whole unpaid table no longer needs this - any holder of `record_sale` voids with a reason, no PIN, online or offline; the ✗ for a person without `record_sale` is proven in `t524-pos-domain.test.ts` R8), changed by **Ian's ruling D2, 2026-11-19 (T-601)**: every store manager may approve a POS v2 refund, a wrong-tender correction, a quarantined-event replay and the end-of-day close (Z), with an ERP PIN. Store-scoped: a manager of another store is refused. Staff and cashiers hold it only by a hand grant at the store; nothing gives it to them by role. Admins hold it implicitly. (Before D2 manager was ✗, held by grant only.) Denial tests: `packages/auth/tests/integration/t424-pos-approval.test.ts` (A4-refused: the manager at another store, a cashier, a diner holding the grant; A4-role: a manager with no grant approves, a cashier with no grant does not), `packages/domain/tests/integration/t601-soak-checks.test.ts` T-800 (31 Dec 2026) adds one use: approving a lower guest count after the package was served (a server's change request the cashier approves), by the signed-in holder or a holder's passcode typed on the tablet. The staff ✗ fires in `apps/erp/tests/integration/t800-served-guests-down.test.ts` (a cashier alone is refused and nothing changes). |
| `request_pos_refill` | store | ✅ | ✅ | ✅ | ✗ | T-524. Ask the kitchen for a refill of an item in the table's package (price 0). Staff get it by POSITION (Server, Cashier, Kitchen Staff), row 211. A manager of another store is refused; so is a cashier with `record_sale` alone. ⭐ **T-671 S5 (Ian, 2 Dec 2026, "copy v1"):** also the right a server's PHONE adds ADD-ONS to an open table with (`addLines`, v1's AddonsPOSModal): a person WITHOUT `record_sale` who holds this right adds à-la-carte lines, never a package ("A package is sold at the till"). ✅ a Server adds an add-on; ✗ a person with neither right, ✗ a manager of another store, ✗ the Server adding a package (nothing written; a replayed outbox event is quarantined), ✗ a price of 0 or less, rights judged per store, and the till unchanged: proven in `packages/domain/tests/integration/t671-s5-phone-addons.test.ts` |
| `serve_pos_ticket` | store | ✅ | ✅ | ✅ | ✗ | T-524. Mark a queued kitchen line served (allowed on a paid table: a late serve). Staff get it by POSITION (Kitchen Staff, Server). A manager of another store is refused; so is a cashier with `record_sale` alone — **T-668:** also serves a PART of a line (a quantity) and CANCELS what is left on a line, with a reason (`cancelLineRemaining`: `serve_pos_ticket` OR `record_sale`); the store's manager-PIN setting for line actions still applies. ✗ proven by `t668-line-serve-cancel.test.ts` (a Server holding neither is refused; so is a manager of another store) |
| `confirm_pos_heads` | store | ✅ | ✅ | ✅ | ✗ | T-524. A server's head count for a table; the bill follows the higher of it and the cashier's count. Staff get it by POSITION (Server). A manager of another store is refused; so is a cashier with `record_sale` alone |
| `accept_remittance` | store | ✅ | ✅ | ✅ | ✗ | **DEF-052** — in v1 this grant enforced nothing. Here it must have a denial test |
| `transfer_funds` | store | ✅ | ✅ | ✅ | ✗ | Row 150. Moving money between accounts that already exist is RECORDING, not changing what the books can record against — that is `manage_chart_of_accounts` |
| `record_till_count` | store | ✅ | ✅ | ✅ | ✗ | T-186. ⭐ **Staff-open deliberately** — the person holding the drawer is the cashier, and a till is counted at open and close by whoever holds it. Manager-gating it is how the record stays empty; same reasoning as `record_statutory_discount`. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `resolve_till_variance` | store | ✅ | ✅ | ✅ | **✗** | T-186. ⛔ **The asymmetry with the row above IS the control.** Charging a counted shortage names a person and moves `1230`; a cashier must never be able to charge, forgive or write off their own count. Same shape as `submit_sales_day` / `verify_sales_day` |
| `unlink_store_from_pos` | org | ✅ | ✗ | ✗ | ✗ | T-382. Ian 2026-10-07: super-admin only, with a reason, audited. Linking stays `manage_chart_of_accounts` |
| `verify_own_sales_day` | org | ✅ | ✗ | ✗ | ✗ | T-385. Ian 2026-10-09: the person who submitted a sales day may not verify it; a super-admin may verify their own submission. Backfilled to every existing owner by 0188 |
| `upload_settlement_files` | store | ✅ | ✅ | ✅ | ✗ | T-511 S2a (2026-11-03). Upload a Grab or Foodpanda settlement statement (CSV or zip) for a store. A manager uploads their own store's statements; staff do not. Also gates reading the stored file until the review screen's own read exception (slice 5). Reading and approving the figures are separate steps |

## Expenses

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `create_expense` | store | ✅ | ✅ | ✅ | ✗ | Staff record what they spend. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `edit_own_expense` | store | ✅ | ✅ | ✅ | ✗ | **Time-boxed** — v1 gives cashiers 48h on their own. Preserve the window. ⭐ **Also gates DELETING a draft** (2026-08-25) — deleting is the last edit you can make to it, so no separate capability exists and the window cannot drift. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `edit_any_expense` | store | ✅ | ✅ | ✅ | ✗ | Also gates deleting a draft once the window has closed, or when the actor is not its creator |
| `void_expense` | store | ✅ | ✅ | ✅ | ✗ | |
| `approve_expense` | store | ✅ | ✅ | ✅ | ✗ | |

## Inventory

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `record_stock_movement` | store | ✅ | ✅ | ✅ | ✗ | Receiving, transfers, counts. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `adjust_inventory` | store | ✅ | ✅ | ✅ | ✗ | v1's `canAdjustInventory`. An adjustment is a write-off in disguise |
| `record_wastage` | store | ✅ | ✅ | ✅ | ✗ | Recording waste must be frictionless, or it goes unrecorded. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `charge_staff_for_discrepancy` | store | ✅ | ✅ | ✅ | ✗ | v1's `canChargeStaff`. Takes money off a person — never staff-level |
| `transfer_stock` | store | ✅ | ✅ | ✅ | ✗ | T-167. Room-to-room within one store — a floor worker moves crates without finding a manager first, same bar as `record_stock_movement`. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `put_away_stock` | store | ✅ | ✅ | ✅ | ✗ | WO-23 (T-785, rows 620, 621). Put goods in a room: count goods waiting in Receiving into a room, never the person who recorded them. Staff ✗ by role; **Inventory Staff ON by position default** (migration 0364 backfills every existing store); Cashier OFF. ✗ test: `t785-s2-right-transfers.test.ts` and `t785-s2-put-away.test.ts` |
| `void_transfer` | store | ✅ | ✅ | ✅ | ✗ | T-167. Voiding is supervisory — same asymmetry as `void_expense` |
| `record_supplier_return` | store | ✅ | ✅ | ✅ | ✗ | T-170. One act by one person when the goods physically leave — same bar as `record_stock_movement`. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `void_supplier_return` | store | ✅ | ✅ | ✅ | ✗ | T-170. Voiding is supervisory — same asymmetry as `void_transfer`/`void_expense` |
| `apply_supplier_credit` | store | ✅ | ✅ | ✅ | ✗ | T-170. Spending the `1240` credit inside `recordPayment` — checked separately from `record_ap_payment` even though only manager+ ever holds that one either |
| `record_customer_return` | store | ✅ | ✅ | ✅ | ✗ | T-179. One act by one person when the goods physically arrive — the AR mirror of `record_supplier_return`, same bar. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `void_customer_return` | store | ✅ | ✅ | ✅ | ✗ | T-179. Voiding is supervisory — same asymmetry as `void_supplier_return` |
| `apply_customer_credit` | store | ✅ | ✅ | ✅ | ✗ | T-179. Spending the `2140` credit inside `recordCollection` — the AR mirror of `apply_supplier_credit` |
| `refund_customer` | store | ✅ | ✅ | ✅ | ✗ | T-179. Paying out cash against a return is a financial decision distinct from recording the goods coming back |
| `confirm_receipt` | store | ✅ | ✅ | ✅ | ✗ | T-173. ⭐ **Both stores are legitimate callers** — a commissary-side and a branch-side actor, from opposite grants. A branch cook signs for the crates; requiring a manager on site is the rule people work around by sharing a login. The real control is the two-sided STORE check in `confirmReceipt`, not the role. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `resolve_trade_discrepancy` | store | ✅ | ✅ | ✅ | ✗ | T-174. ⛔ Deciding goods were lost, or charging a named person, is a judgement with a posting behind it — same class as `adjust_inventory`. ⚠️ The goods are the COMMISSARY's asset, so `resolveDiscrepancy` refuses the branch for every disposition except one: since T-372 S6 (Ian, 2026-10-01) the RETURNING store's manager may close an over-receipt as a recount `return` (DEF-574 adds its screen) |
| `set_item_threshold` | store | ✅ | ✅ | ✅ | ✗ | T-175, per v1. ⭐ The person who notices the shelf is empty is the person on the floor. An unset threshold is **invisible** — the item simply never appears on the low-stock list — so friction here has no counter-pressure and thresholds silently stay unset. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `post_order_message` | store | ✅ | ✅ | ✅ | ✗ | T-175. Either store on the order may talk about it; the thread is append-only, so the worst a wrong message can do is be answered. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `place_branch_order` | store | ✅ | ✅ | ✅ | ✗ | T-172 (DEF-136, 2026-09-03). The BRANCH side — draft, lines, submit, answer a proposed substitution, withdraw before dispatch. ⭐ Staff-open: the person who notices the shelf is empty is the one who orders, same bar as `set_item_threshold`; v1 gates none of the order flow by role. Store-scoped to the **branch** (`requested_by_store_id`), so a commissary-only login cannot edit a branch's ask — that is invariant 10's "each field has one owner", enforced by WHICH store the capability resolves at. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `fulfil_branch_order` | store | ✅ | ✅ | ✅ | ✗ | T-172. The COMMISSARY side — accept, reject, adjust quantity/rate/room, propose a substitution, mark ready. Staff-open: packing crates is floor work. Store-scoped to the **commissary** (`store_id`), so a branch login cannot touch fulfilment fields. Nothing posts. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `dispatch_branch_order` | store | ✅ | ✅ | ✅ | ✗ | T-172. ⛔ **The posting event** — stock leaves the commissary into `1340` at FIFO cost. Not staff, same asymmetry as `dispatch_wholesale_order`. ⚠️ Separate from `confirm_receipt` (phase plan §5.4): dispatch and receipt are two acts by two stores, and a person may hold one without the other |
| `manage_locations` | store | ✅ | ✅ | ✅ | ✗ | T-160 (DEF-135, 2026-09-03). Create, rename, re-role, set the default and deactivate a store's rooms. Manager+, as v1's location CRUD is (`inventory-location.actions.ts` gates on `isAdmin \|\| isManager`); v1's admin-only DELETE has no v2 counterpart because a room with history is deactivated, never deleted (T-160 invariant 7). ⚠️ `allocate_stock` (manual item→room reallocation, admin-only in v1) is NOT declared: nothing calls it — day-to-day moves are `transfer_stock` |
| `receive_delivery` | store | ✅ | ✅ | ✅ | ✗ | T-166 (DEF-135). Draft a delivery or purchase, its lines and its photo, and receive it into a room. ⭐ Staff-open, same reasoning as `confirm_receipt`: the person signing for the crates at the dock is a cook or a cashier, and a manager-only gate is the rule people work around by sharing a login. The photo gate (a CHECK) and the shortage trigger are the controls, not the role. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `allow_over_receipt` | store | ✅ | ✅ | ✅ | ✗ | T-166 invariant 3, kept from v1: *"suppliers sometimes legitimately send extra"* — allowed, but only with an explicit flag AND a manager. A cashier passing the flag is refused; the trigger refuses the line without it |
| `post_usage` | store | ✅ | ✅ | ✅ | ✗ | T-168 (DEF-135). ⭐ **Posting is the only step that moves stock and hits the P&L** — *a floor worker records; a manager posts* (T-168 §3). Drafting a usage stays under `record_stock_movement` and a wastage under `record_wastage`, both staff-open, so recording is never blocked on finding a manager |
| `void_usage_record` | store | ✅ | ✅ | ✅ | ✗ | T-168. Voiding is supervisory — same asymmetry as `void_transfer` / `void_expense` |
| `open_count_session` | store | ✅ | ✅ | ✅ | ✗ | T-169 (DEF-135). Opening a session FREEZES the room — every stock write into it is refused until the count closes — so it is a supervisory act. Recording a counted quantity stays under `record_stock_movement` ("Receiving, transfers, **counts**"), staff-open: the person holding the clipboard is on the floor |
| `commit_count` | store | ✅ | ✅ | ✅ | ✗ | T-169. Commit posts the variance to `5400` at FIFO cost — a write-off in disguise, the same class as `adjust_inventory` and held at the same level. Cancelling a session (releases the freeze, posts nothing) rides on this too |
| `post_production` | store | ✅ | ✅ | ✅ | ✗ | T-176. Manager+, same asymmetry as `post_usage` — a floor worker drafts a slicing/cooking run under `record_stock_movement`; posting moves stock and the books |
| `edit_posted_production` | store | ✅ | ✅ | ✅ | ✗ | T-176. Reverses and re-applies a posted record's legs in place, incrementing its revision — supervisory, same bar as posting |
| `void_production` | store | ✅ | ✅ | ✅ | ✗ | T-176. Voiding is supervisory — same asymmetry as `void_transfer`/`void_usage_record` |
| `record_order_wastage` | store | ✅ | ✅ | ✅ | ✗ | T-178. A refunded or remade channel/dine-in order — staff-open, same bar as `record_wastage`: the person who hits it is the person who knows. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `manage_pos_map` | store | ✅ | ✅ | ✗ | ✗ | T-177, narrowed by T-403 (Ian, 2026-10-13): manager cell was ✅. A standing "this POS item means this stock item" decision decides how much stock a sale consumes, so admin-only. Staff still `request_pos_map`; managers still `decide_pos_map_request` **RETIRED by T-685 (5 Dec 2026): no code gates anything with this word now; the row stays only because a database function lists every capability (a migration drops it, a later task).** |
| `manage_recipes` | org | ✅ | ✅ | ✗ | ✗ | T-403 (Ian, 2026-10-13). Creating or changing a production recipe. `createRecipe` authorized `manage_items` (manager ✅) before; `manage_items` itself is unchanged |
| `request_pos_map` | store | ✅ | ✅ | ✅ | ✗ | T-177 invariant 7. Staff-open, same bar as `record_stock_movement` — the person who hits an unmappable item mid-pull is the person who knows, and the request itself moves no stock. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic **RETIRED by T-685 (5 Dec 2026): no code gates anything with this word now; the row stays only because a database function lists every capability (a migration drops it, a later task).** |
| `decide_pos_map_request` | store | ✅ | ✅ | ✅ | ✗ | T-177. Approving records a `no_stock` decision; rejecting returns the item to unmapped — both are judgement calls, not staff-level **RETIRED by T-685 (5 Dec 2026): no code gates anything with this word now; the row stays only because a database function lists every capability (a migration drops it, a later task).** |
| `finalize_pos_usage_pull` | store | ✅ | ✅ | ✅ | ✗ | T-177 invariant 5. Finalizing writes real usage records and posts through the ledger — same asymmetry as `post_usage`/`post_production` **RETIRED by T-685 (5 Dec 2026): no code gates anything with this word now; the row stays only because a database function lists every capability (a migration drops it, a later task).** |
| `resolve_order_wastage` | store | ✅ | ✅ | ✅ | ✗ | T-178. Deciding platform-paid / store-absorbed / staff-charged is a judgement with a posting behind it — same class as `adjust_inventory`/`resolve_trade_discrepancy` |
| `charge_staff_for_wastage` | store | ✅ | ✅ | ✅ | ✗ | T-178. A second, stricter gate on top of `resolve_order_wastage`, checked only when the chosen disposition is `charged` — takes money off a person, same bar as `charge_staff_for_discrepancy` |
| `reverse_auto_charge` | store | ✅ | ✅ | ✅ | ✗ | T-178. Undoing the 15-day backstop's own decision, within 30 days — a reversal plus a new resolution, never an edit |

## Suppliers, buyers and credit

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `approve_supplier` | org | ✅ | ✅ | ✅ | ✗ | Ian's list. **Scope corrected to `org` by T-130**: `suppliers` has no `store_id` — org-wide master data, same shape as `customers` (ADR-008). Nothing depended on the old `store` declaration (unimplemented until T-130) |
| `create_supplier` | org | ✅ | ✅ | ✅ | ✗ | Add a NEW supplier, active at once (no pending state). Cashiers get it by position default, switchable per job or person in Roles & Access. Name, contact and address only: TIN, bank details and payment terms on a new supplier, and editing an existing one, stay `approve_supplier` (the domain refuses them, it does not drop them). A cashier reaches only `/ap/suppliers/new`; the supplier list and pages need a manager's words. Managers review each addition on /daily-review/vendors. |
| `create_customer` | org | ✅ | ✅ | ✅ | ✗ | Add a NEW EXTERNAL customer, active at once. Cashiers get it by position default, switchable in Roles & Access. Linking a customer to one of our stores or another company, and setting its price list, group or payment terms, stay `manage_chart_of_accounts` (admin; the domain refuses them from anyone else). Managers also hold this word (Ian, 22 Dec). Managers review each addition on /daily-review/vendors. |
| `approve_buyer` | store | ✅ | ✅ | ✅ | ✗ | Ian's list — **operational** judgement |
| `set_credit_limit` | org | ✅ | ✅ | ✅ | ✗ | ✅ **Ian 2026-08-25 — manager too.** Coherent: managers already approve the buyer, and a **franchise** manager setting their own buyers' limits is risking their own money. Still split from `approve_buyer` — two decisions, not one |
| `manage_expense_budgets` | store | ✅ | ✅ | ✅ | ✗ | **T-215.** Sets a spending cap per category per store per period. Same shape as `set_credit_limit` and the same reason — a manager who runs a branch's money sets that branch's caps — but **store**-scoped, because a cap is an envelope for one branch and one peso figure cannot fit a 40-cover branch and a 400-cover one. ⭐ **T-577 (Ian, 13 Nov, bible row 461): reading `/budgets` needs this capability** (`ROUTE_CAPABILITY`). It supersedes the earlier note that reading needed none. A spender still sees what is left on `/expenses/new`, which stays open, so the number is not hidden from the person it is for |
| `manage_recurring_expenses` | store | ✅ | ✅ | ✅ | ✗ | **T-216.** Creates, edits, pauses and resumes a recurring-expense TEMPLATE — which fixed bills a branch carries. Same shape and reasoning as `manage_expense_budgets`. ⛔ **It governs the template only.** Posting the expense a template produces still needs `approve_expense`, unchanged — otherwise the automation quietly becomes a way to pre-authorise spending, which is exactly the hazard v1's auto-pay created |
| `override_credit_limit` | store | ✅ | ✅ | ✅ | ✗ | Discovery 19 §2 — one gate, with an override. Every use logged |
| `record_ap_payment` | store | ✅ | ✅ | ✅ | ✗ | |
| `record_ar_collection` | store | ✅ | ✅ | ✅ | ✗ | |
| `write_off_receivable` | store | ✅ | ✅ | ✅ | ✗ | T-131. ⭐ **Manager too — Ian, 2026-08-28**, overriding v1's admin-only gate. The real control is identity, not rank: refused for whoever recorded the charge, so a write-off always takes two people. Rank was the weaker guard and it left an admin-less store unable to clear a debt it will never collect |
| `run_cutover` | org | ✅ | ✅ | ✅ | ✗ | T-134. ⭐ **ORG-scoped, not store** — the conversion is one org-level event and most of its steps belong to no store at all. ⚠️ The per-store discipline is not lost to that: a per-store step DEMANDS a `storeId` and writes one row per store, so a single tick still cannot hide a store nobody visited. Manager attests; the domain layer holds the purge and the opening entry to admin on top of this, because C2 and C5 are irreversible in practice |
| `approve_item` | org | ✅ | ✗ | ✗ | ✗ | T-148. ⭐ **Super-admin alone** — the only such row in this matrix. Ian, 2026-08-28: *"superadmin only can add 1 global item."* Admins and managers request; a super-admin decides. An item is the identity every price and supplier link keys on, and a duplicate is not a row you delete afterwards — it is a price history split in two. T-378: also changes an item's unit (while it has no history). T-383: also renames an item (name, code) and retires or restores it. |
| `approve_item_request` | org | ✅ | ✅ | ✗ | ✗ | **T-502 S2.** Ian, 31 Oct 2026 (2A): any ADMIN approves or rejects an item REQUEST, superseding the 2026-08-28 super-admin-only rule for requests alone. `approve_item` (create, merge, rename, unit, variation) stays super-admin. A person cannot approve a request they made themselves unless they hold super-admin authority (Ian alone in a one-admin org). Also the bar for keeping an item's expense category and other names (aliases). **Role-only** (no grant confers it) and **never in the adminless-manager fallback** (R3): the item list is org-wide, so a manager never approves it, even standing in for a missing admin. Denial: `t502-s2-any-admin-approves.test.ts` |
| `manage_items` | org | ✅ | ✅ | ✅ | ✗ | T-145. The item master is org-wide master data — v1's per-store items are why the same product exists as 187 duplicate records. Same bar as `approve_supplier` |
| `record_supplier_invoice` | store | ✅ | ✅ | ✅ | ✗ | T-130. Logging a pending invoice moves no money — same bar as `create_expense`. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `verify_own_supplier_invoice` | org | ✅ | ✅ | ✗ | ✗ | T-475 S3. Ian 2026-10-24: an admin or super admin may verify a supplier invoice they logged themselves (flagged and audited). ROLE ONLY (Q3=A): never grantable, no person grant or position default confers it (`ROLE_ONLY_CAPABILITIES`), and a manager standing in for a missing admin does not receive it (Q4=A). Matrix-held, no backfill |
| `verify_supplier_invoice` | store | ✅ | ✅ | ✅ | ✗ | T-130. Ian, 2026-08-27: *"yes manager verifies receipts."* The verification IS the approval — recording the expense against a verified invoice still needs `approve_expense` too, so only a manager can complete the whole flow |
| `void_supplier_invoice` | store | ✅ | ✅ | ✅ | ✗ | T-130. Cascades through the existing expense-void primitive for every linked expense — never a reimplemented reversal. T-785: also **Void delivery** (with an administrator PIN) |

## Wholesale (ADR-008 §11)

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `create_wholesale_order` | store | ✅ | ✅ | ✅ | ✗ | Staff-entered by design. ⚠️ **T-318 (2026-09-14):** staff column moved to position-granted, not automatic |
| `dispatch_wholesale_order` | store | ✅ | ✅ | ✅ | ✗ | **The billing event** (discovery 19 §1) and the credit-limit gate. Not staff |

## Books and reporting

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `view_financial_reports` | store | ✅ | ✅ | ✅ | ✗ | **DEF-051** — in v1 this hid the UI while the data stayed readable. Here it gates the DATA |
| `view_trial_balance` | org | ✅ | ✅ | ✗ | ✗ | Org-wide by nature; a store manager has no store-level trial balance to see |
| `reverse_entry` | store | ✅ | ✅ | ✅ | ✗ | The only correction path (T-106). Must be reachable, or people find worse ways |
| `close_period` | **org** | ✅ | ✅ | conditional | ✗ | ✅ **Ian 2026-08-25 — grantable, but only with ORG-WIDE store scope.** Keeps row 101 (admin *and* manager may close) true alongside row 114 (capabilities are store-scoped): a period is org-wide, so a manager closes only when their scope covers every store. A Lipa-only manager never closes Malvar's books |
| `override_period_lock` | **org** | ✅ | ✅ | ✗ | ✗ | ⭐ **Ian 2026-09-11 (bible row 193) — posting into a CLOSED period, one entry at a time.** Supersedes ADR-006's rejection of a guarded escape path; the narrowness is the whole safety argument, so widening this row reopens a ruled question. ⛔ **Not `close_period`** — that is granted to `manager` too, and reusing it would hand the override to every manager. ⚠️ `manager: ✗` also enrols it into the adminless-manager fallback (derived, admin-yes/manager-no); **Ian ruled 2026-09-12 (row 196) that this is intended**. ⭐ **T-698 (Ian, 10 Dec 2026): also the "Admin bypass" on channel settlements** — an administrator books a later day before earlier days are decided, only when that day balances to exactly ₱0.00, with a written reason (≥ 8 characters) kept on the day and audited as `settlement_day.booked_out_of_order`. No new capability |
| `create_missing_period` | **org** | ✅ | ✅ | ✗ | ✗ | Ian 2026-09-25 (T-344 Q2). Creates a whole month, or the missing part of one (Q4), inside closed books. It is created already closed (locked in a locked year), with a typed reason. It refuses if the gap has activity (Q3). It is admin-only like `override_period_lock` because it changes closed books. It is a separate capability rather than a widening of that ruled row. It is not offerable to a position. Admin-yes/manager-no enrols it in the adminless-manager fallback automatically (row 196) |
| `book_missed_month` | **org** | ✅ | ✅ | ✗ | ✗ | Ian 2026-09-25 (T-344 Q5). Books a scheduled depreciation or amortisation charge missed in a month that is missing, closed or locked, into an open month with a typed reason. The amount comes from the schedule, never typed. It is admin-only like `create_missing_period` and `run_depreciation`. It is not offerable to a position, and it joins the adminless-manager fallback (row 196) |
| `post_journal_entry` (direct) | org | ✅ | ✗ | ✗ | ✗ | **Nobody posts by hand.** Entries come from source documents. Reserved for break-glass repair, logged |

## People

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `enrol_staff` | store | ✅ | ✅ | ✅ | ✗ | Ian's list. **Staff only** — creating another manager is `manage_users` |
| `manage_users` | org | ✅ | ✅ | ✗ | ✗ | Creating/assigning roles at manager level and above. ⭐ **T-754: changing a person's store scope is bounded too** — only a store inside the actor's own scope (admin and super_admin are org-wide), never for someone whose role outranks the actor's, and every change is audited. **See §Open 3 — this is the friction point** ⭐ **T-759:** also covers **inviting** a person's email login and making a new set-password link (`inviteEmailLogin`, `newPasswordLink`; no new capability). **Rank rule on link, unlink, invite and new link** (`refuseIfPersonOutranksActor`, one helper): the target person's role may not outrank the actor's, equal rank allowed. The ✗ that fires: a manager is refused (`authorize(manage_users)`); an admin acting on a super admin is refused with nothing written (`t759-admin-invite.test.ts`) |
| `manage_stores` | org | ✅ | ✅ | ✗ | ✗ | ⭐ **T-222.** Opening or closing a BRANCH — org-structural, not a room inside one (`manage_locations` is store-scoped and governs rooms *within* a store). ⛔ **Manager ✗ deliberately**: creating a store fans access rows and establishes a cash-custody policy, so it sits at the same bar as `manage_users`. ⚠️ Org-scoped by necessity as well as by choice — a store-scoped capability needs a `storeId` that exists, and the store being authorized does not yet. **✗ proven by `stores.test.ts` invariant 1** (a manager and a staff member are each refused with `AuthorizationError`). ⚠️ **The ✗ has a documented exception and it was not chosen — it was inherited.** §B's elevated set is DERIVED from this table, so `manage_stores` joined `ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER` the moment the row was added: **in an org with no admin, a manager appointed there can open a branch.** That is consistent with §B's rule (a franchise owner running alone must not be locked out of their own org) but it was never decided for *this* capability specifically. Pinned with reasoning in `tests/unit/capability-matrix.test.ts` (92 → 93) rather than silently re-numbered, and flagged for Ian — **reversible by adding it to the exclusion list if opening a branch should require a real admin even then** |
| `grant_capability` | org | ✅ | ✅ | ✗ | ✗ | Only an admin grants. **T-688: the same word also BLOCKS and unblocks one permission for one person** (`blockCapabilityAsActor` / `unblockCapabilityAsActor`; no new capability). The ✗ that fires: a manager or cashier is refused (`authorize(grant_capability)`); nobody blocks themselves; blocking or unblocking an `admin` needs super-admin authority; a `super_admin` is never blockable (and `authorize()` skips the block read for that role). Tests: `packages/auth/tests/integration/t688-person-block.test.ts` B5, B6, B9 |
| `manage_attendance` | store | ✅ | ✅ | ✅ | ✗ | v1's `attendanceManager` grant, now a manager capability. ⭐ T-436: it also covers LEAVE — recording, approving, rejecting, voiding leave, editing a store's caps and attaching a medical certificate. Nobody approves their own leave (keyed on the person, so a position-granted holder is blocked too); a super_admin may, audited `leave.self_approved` |
| `view_leave_document` | store | ✅ | ✅ | ✗ | ✗ | T-436 (Ian 2026-10-16, bible row 353). Opens a leave request's medical-certificate photo. For payroll staff, who need the proof but did not decide the request; position-grantable. A manager's own right to a certificate is narrower and lives in the request, not here: while the request is pending any store manager who is not the employee, afterwards only the manager who decided it. Links last 60 seconds; every view is audited |
| `set_pay_rate` | store | ✅ | ✅ | **✗** | ✗ | T-189. ⛔ **Manager is deliberately ✗.** A manager who rosters a team must not be able to reprice it — raising your own team's cost is not an operating decision. Same shape as `set_cash_policy`: the number you are measured against is not yours to move |
| `run_payroll` | store | ✅ | ✅ | **✗** | ✗ | T-189. Admin-only, preserving v1 (`postPayrollRunAction` is admin-only there). Payroll moves more money in one action than anything else in the system. ⛔ **Rank is not the only control**: `postPayRun` also refuses to pay the poster's OWN employment, and that identity check binds admins too |
| `manage_payroll_rates` | org | ✅ | ✅ | **✗** | ✗ | T-190. Adding, confirming or deleting an unconfirmed row of the SSS / PhilHealth / Pag-IBIG rate tables, the withholding brackets or a store's minimum wage. Admin-only: these tables set every payslip's deductions and a POST refuses until they are confirmed. Rows are immutable once confirmed; a correction is a new row with a later date. Whoever Ian gives this to is "the accountant" |
| `remit_statutory` | org | ✅ | ✅ | **✗** | ✗ | T-193 (bible row 365). Recording a payment to SSS, PhilHealth, Pag-IBIG or BIR, voiding one, and reading the statutory payments report with each person's government number (personal data, row 353). Org-scoped: one payment can settle several stores. ⛔ **Manager is deliberately ✗**: it moves money out of a money account against a liability that payroll set aside, and a manager who runs a branch should not be able to decide what the company owes an agency. Admin-only like `run_payroll`; whoever Ian gives this to is "the accountant". Editing the employer numbers stays under `manage_payroll_rates`. **✗ proven by `t193-s3-authorization.test.ts`** (a manager and a staff member are each refused with `AuthorizationError` and nothing is written) |
| `view_staff_signature` | store | ✅ | ✅ | **✗** | ✗ | T-434, bible row 353 (Ian, 2026-10-16). Seeing a staff member's signature image, which payslips, cash advance forms and ID cards print. ⛔ **Manager is deliberately ✗**: a signature can be forged, so enrolling staff (`enrol_staff`) does not let you read it. Held at ANY store where the person has an OPEN employment (admin/super only when they have none). Position-grantable (e.g. a payroll clerk) and **does not grant `run_payroll`**. Narrow exception, not a grant: the manager who uploaded the CURRENT signature may open it while the person is still employed at a store where they hold `enrol_staff` and was hired before the upload. Signature reads never go through the shared file-read check; every view and refused view is audited |
| `pair_pos_tablet` | store | ✅ | ✅ | ✅ | ✗ | T-464 (Ian, 2026-10-22). Pairing a store's POS tablet - after which staff sign in there with Employee ID + PIN only - and un-pairing it (retype the tablet's label; works from any device, so it covers a lost tablet). A manager holds it at their own store only: a manager of another store is refused. Distinct from `provision_clock_terminal` (admin-only: that one reads the credential mirror; a pairing reads nothing). Every pair and un-pair is audited (`pos_tablet.paired`, `pos_tablet.unpaired`). Giving up another store's pairing needs only that browser's cookie (physical control). T-667 S3 (Ian, 30 Nov 2026): the guided set-up on the tablet (`/tablet-setup`, `setUpStoreTablet`) is the same act and the same word: a manager of another store and a staff member are refused (packages/domain/tests/integration/t667-s3-tablet-setup.test.ts), and a browser that is already a live tablet cannot be set up again until it is removed. T-667 S4/S5 (Ian, 30 Nov 2026, decision C): manager-PIN approvals need no approval login; five wrong manager PINs lock the SIGNED-IN cashier (not the store); T-766 S1 (Ian, 20 Dec 2026; AUDIT conditions): linking a tablet by QR is the same word AT THE REQUEST'S STORE: Add tablet (`createTabletLinkRequest`), Approve (`approveTabletLink`; the manager types the 4 digits shown on the tablet in their hand, 3 wrong cancel the request, a second device presenting the same code makes it contested and Approve refuses), Decline / Cancel, and the POS switch (`setTabletPosEnabled`: off refuses cashier sign-in and every /api/pos route for that tablet and ends its cashier sessions) are each refused to a manager of another store and to staff (packages/domain/tests/integration/t766-s1-tablet-link.test.ts); the tablet's own claim and poll need no capability (the QR secret / the tablet cookie is the proof; they are on the auth door's closed list); renaming a tablet on /settings/tablets is the same word, audited `pos_tablet.renamed`, refused for a manager of another store and for staff (t667-s5 tests) T-766 S2: renaming a tablet also renames its live clock terminal (audited `clock_terminal.renamed`); removing it also revokes that terminal (`clock_terminal.revoked`, reason "Tablet removed"). |
| `provision_clock_terminal` | store | ✅ | ✅ | ✗ | ✗ | T-159. ⭐ **ADMIN-ONLY** — Ian, 2026-08-29 (bible row 165), tightened from v1's manager-level `registerClockTerminalAction`. A provisioned terminal is the only principal permitted to read the credential mirror, so whoever may create one may read every enrolled template at that store. Deliberately NOT folded into `manage_attendance` (§7 rule 2). ⚠️ The cost is real and accepted: a manager cannot pair a replacement tablet without an admin T-766 S2 (20 Dec 2026): the CLOCK SWITCH on Settings > Tablets (and in the approve panel) is this same word AT THE TABLET'S STORE: on provisions a terminal linked to the tablet (`switchClockOn`; the one-time token is dropped inside the domain function and never reaches a screen), off revokes it ("Switched off in Tablets"); a manager sees the switch disabled with the reason. The tablet's own token exchange (`POST /api/clock/device-token`) needs no capability: its httpOnly cookie is the proof, and it can only ever receive the token of its OWN live terminal (packages/domain/tests/integration/t766-s2-clock-switch.test.ts, apps/erp/tests/integration/t766-s2-device-token.test.ts). Removing a tablet also revokes its live terminal (the authority is `pair_pos_tablet`: taking a device out of service only lowers access); the daily `tablet-nightly` job does the same for a tablet unused 30 days. Audited `clock_terminal.switched_on`, `.switched_off`, `.renamed`, `.revoked`. |

## Configuration

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `manage_store_settings` | store | ✅ | ✅ | ✅ | ✗ | *"Store settings tied to operation"* — Ian's words |
| `set_cash_policy` | store | ✅ | ✅ | **✗** | ✗ | The remittance cadence and un-remitted ceiling (T-152). Ian, 2026-08-29: *"configurable by admin."* ⛔ **Manager is deliberately ✗ while `manage_store_settings` is ✅** — the ceiling is the number a store's cash custody is *measured against*, so whoever is measured must not move it. A manager running late could otherwise raise it and watch the finding vanish. A risk limit is not an operating setting |
| `set_channel_payout` | store | ✅ | ✅ | **✗** | ✗ | T-350 / DEF-477. Ian, 2026-09-28: admin only. |
| `edit_platform_store_code` | store | ✅ | ✅ | **✗** | ✗ | T-511 S2a (2026-11-03). Which Grab or Foodpanda store code a sales channel answers to, so an uploaded settlement file maps to the right store. Admin only, like `set_channel_payout`: a manager must not be able to re-point a channel and so change the store a file books against. Audited (`sales_channel.platform_code_edited`, slice 2b) |
| `edit_loan_repayment_amount` | store | ✅ | ✅ | **✗** | ✗ | T-511 S2a (2026-11-03). The expected daily repayment of a loan: the figure the company-wide loan check compares a statement's deduction to. Admin only: whoever is checked must not move the figure. Audited (`loan.repayment_amount_edited`, slice 2b) |
| `manage_business_rules` | org | ✅ | ✅ | **✗** | ✗ | T-512 (T-511 S5c, 2026-11-06). Change a business rule (settlement variance floor and percent, loan final tolerance, withholding and VAT rates) from a date. Admin only: a rule moves how platform money is checked, so whoever is checked must not move it. Org scope (a rule is the organisation's). Audited (`business_rule.changed`). T-741: also the company reason lists (`/settings/reasons`: add, rename, reorder, switch off; audited `reason_option.created` / `reason_option.updated`). Denial: `t741-reason-options.test.ts`. T-741 S2: also `pos.party_size_max`, the most people one reservation or table can hold (1 to 200); a manager is refused. Denial: `t741-s2-lobby-limits.test.ts`. |
| `view_daily_review` | store | ✅ | ✅ | **✗** | ✗ | T-717 S1 (Ian, 2026-12-13). Read the daily review: the ranked list of what yesterday's records at each store deserve a human look (overrides, self-approvals, hand-closed platform wastages, big wastages, big expenses). Admin by default; a manager can be given it for their own store only. The page shows a viewer only the stores they hold it for, and only the kinds whose record they could open. Acknowledging a hit (30 days, with a note) does not change the record. |
| `manage_ai_hub` | org | ✅ | **✗** | ✗ | ✗ | T-640 (Ian, 2026-11-25). The AI hub on Settings > AI hub: add, replace and remove a provider key (stored encrypted, never shown back), test and activate models, set the priority order, the monthly cap, the daily limit, the peso rate and the AI switches. T-752 (20 Dec 2026): it also covers the Knowledge section (add, edit, approve, replace and retire the private documents Ask ERP reads); the `owner` audience of those documents is exactly the people who hold this capability with an admin role. Super admin ONLY, the ninth such capability: the hub holds the company's keys and decides what it spends, so even an admin is refused. Owners hold it as an owner grant (backfill in migration 0284). Every hub write also refuses a role below admin, so a stray person grant cannot open it to a manager. ⛔ Admin is deliberately ✗. Audited (`ai_key.saved`, `ai_key.removed`, `ai_model.activated`, `ai_model.deactivated`, `ai_model.order_set`, `ai_settings.changed`). |
| `use_ask_erp` | org | ✅ | ✅ | ✅ | ✗ | T-641 (Ian, 2026-11-25). Ask the AI helper (Ask ERP) a question about how the ERP works or about the company's own figures. Admin and manager by default; **staff ✗ by default and grantable to a person or a position** like any other word (the matrix keeps staff off, as it does for every working right since T-318), so the owner decides who may ask. It opens only the door: Ask ERP reads records ONLY through each record's own capability, run as the person asking (`view_financial_reports` for the reports and findings, `manage_expense_budgets` for budgets, `record_stock_movement` for low stock), so holding this word shows no figure by itself, and a person with no reporting right gets the manual and the glossary and nothing else. It never returns pay, ID numbers, PINs or credentials. Spending is held by the AI hub's own caps and daily limit. |
| `manage_social_channels` | org | ✅ | ✅ | ✗ | ✗ | T-654 S1 (Ian, 28 Nov 2026). Connect a Facebook page to a store, replace its page token / app secret / verify token, pause or resume it, and purge old messages. Admin and super admin only: connecting hands the system a page token and an app secret. The secrets are encrypted, write-only and never returned to a browser; no audit row holds one. |
| `reply_social_messages` | store | ✅ | ✅ | ✅ | ✗ | T-654 S1 (Ian, 28 Nov 2026). Read the Messenger inbox of a store and send a reply to a customer (also discard an AI draft, mark a conversation done). Store scope: a manager only at the stores in their scope, and the store is the CONVERSATION's own (read from the database, never the request). **Staff ✗ by default and grantable to a person or a position** ("staff the store grants"), like `use_ask_erp`. The webhook needs no capability: its signature is the gate. Sending is refused after the customer's 24-hour window in the domain. |
| `record_salary_advance` | store | ✅ | ✅ | ✅ | ✗ | T-678 (Ian, 4-5 Dec 2026). Hand a colleague a salary advance from the till and record it at once (no approval step); never for yourself unless admin. The cashier till for any holder; an office or bank account, going past a store limit (with a written reason, audited), a void and a cash repayment need manager rights (`approve_expense` at the store). Staff ✗ by role; **Cashier ON by position default** (migration 0311 backfills every existing store). A cashier of another store is refused; so is a staff member with no grant; a cashier may not read a colleague's advances |
| `manage_document_templates` | org | ✅ | ✅ | **✗** | ✗ | T-584 (Ian, 2026-11-15, R2). Write, version and retire the wording of HR documents (COE, memo, NTE, contract). Admin only: a template is the organisation's standard text, and a store manager issues documents but must not rewrite what they say. Org scope. Audited (`document_template.version_saved`, `document_template.retired`). |
| `issue_documents` | store | ✅ | ✅ | ✅ | ✗ | T-584 (Ian, 2026-11-15, R2). Issue, revise and void an HR document for staff of a store. Admin and manager; a manager only for a store in their scope (store scope is checked separately, always). A document with no store (an org-wide memo) needs `manage_document_templates` (admin) to issue, revise, void or sign. Audited (`document.issued`, `document.revised`, `document.voided`). |
| `view_documents` | store | ✅ | ✅ | ✅ | ✗ | T-584 (Ian, 2026-11-15). Read the issued-document register, a document, its history and its print. Includes the signature images printed on THAT document: an explicit, narrow exception to `view_staff_signature` (row 353), because the signer's own PIN put the image there. Signing itself needs no capability, only the signer's own Employee ID and PIN. Holding it at ANY store also lets a person read (list, open, print) organisation-wide documents that have no store (Ian, 15 Nov). |
| `manage_price_lists` | org | ✅ | ✅ | ✗ | ✗ | Pricing is a commercial decision, not an operational one |
| `view_menu` | org | ✅ | ✅ | ✅ | ✗ | T-401 (area sales). Read the menu, offers and their history. Staff position-granted only (T-318) |
| `add_menu_item` | org | ✅ | **✗** | ✗ | ✗ | T-401, Ian Q2 2026-10-13: items are centralised and only super admin adds them. `createMenuItem`, `addMenuVariant` and every request resolution (approve, duplicate, reject). ⛔ Admin is deliberately ✗ while `manage_menu` is ✅ |
| `pair_menu_dayparts` | org | ✅ | **✗** | ✗ | ✗ | T-510, Ian 2026-11-05: which offer belongs to which daypart (or all day) is super admin only, like `add_menu_item`. Needed by `setMenuOffer` / `withdrawMenuOffer` only when a write changes a variant's structure: creates a pairing, switches dayparted to all-day (or back), or withdraws a slot of a dayparted variant. A plain re-price of an existing slot stays `set_menu_price` (manager ✅). Daypart windows (create, edit, retire) stay `manage_store_settings` (R8). ⛔ Admin is deliberately ✗ |
| `manage_menu` | org | ✅ | ✅ | ✗ | ✗ | T-401. Categories, item and variant edits and retirement, option groups, links, package refills. Row 307: one editor. Does not add items or resolve requests |
| `request_menu_item` | store | ✅ | ✅ | ✅ | ✗ | T-401, Ian Q2. Ask for an item to be added; see the duplicate check; withdraw one's own open request |
| `set_menu_price` | store | ✅ | ✅ | ✅ | ✗ | T-401, Ian Q1 2026-10-13: managers set prices for their own store (the store scope of `authorize()` is "their own"). Fixed or online-rule offers, option offers; schedule; cancel a future one. Grantable per store by position (T-318). Also adds a ticked stock item to the menu as one direct variant (T-696 R4b, `addStockItemToMenu`: one a la carte item, one variant, one direct rule, no price, not switched on; `add_menu_item` stays super admin only for every other way of creating a menu item). **T-702:** that same "Add to the menu" also needs `manage_store_settings` at the store, because it writes the item's kitchen route in the same transaction (`setKitchenRoute`); a holder of `set_menu_price` alone is refused and nothing is written |
| `set_menu_depletion` | org | ✅ | ✅ | **✗** | ✗ | T-401, Ian 2026-10-13 "only admin can edit recipe": a depletion rule is a stock recipe of a menu variant |
| `switch_usage_source` | store | ✅ | ✅ | ✗ | ✗ | T-401 S5. Switch a store's usage pull to menu rules or back. It changes what live stock posts, so it sits above the map editors **RETIRED by T-685 (5 Dec 2026): no code gates anything with this word now; the row stays only because a database function lists every capability (a migration drops it, a later task).** |
| `manage_commissary_offerings` | store | ✅ | ✅ | ✅ | ✗ | T-171 (DEF-129, 2026-09-03). What THIS commissary offers, the manual cost of last resort, and the link that says which branch may order here. **Store-scoped to the commissary**; a branch manager cannot edit another store's offerings (T-171 invariant 9). Manager+, same bar as `manage_items` — ⚠️ NOT admin-only like `manage_price_lists`: this is operational setup, not a commercial price |
| `manage_commissary_map` | store | ✅ | ✅ | ✅ | ✗ | T-171. Which of the branch's OWN items a commissary line becomes on arrival, the explicit ledger-only decision, and the receiving expense category. **Store-scoped to the branch** — the correspondence is the branch's to own (invariant 9). ⚠️ `commissary_item_map` had no writer anywhere in the app until 2026-09-03 (DEF-129); every real internal receipt threw. ⛔ `import_commissary_catalogue` (T-171 §9) is deliberately NOT declared yet: the bulk import is unbuilt, and a capability with no caller is one nobody has proved refuses anyone |
| `manage_fixed_assets` | org | ✅ | ✅ | ✗ | ✗ | |
| `run_depreciation` | org | ✅ | ✅ | ✗ | ✗ | **Scheduled, not clicked** — v1's stopped scheduler is DEF-044 |
| `manage_prepaid_items` | org | ✅ | ✅ | ✗ | ✗ | T-125. Separate from `manage_fixed_assets` on purpose — the asset register and the insurance policies are not the same trust |
| `run_amortisation` | org | ✅ | ✅ | ✗ | ✗ | **Scheduled, not clicked**, same as `run_depreciation`. v1's stopped scheduler is DEF-044 |
| `manage_chart_of_accounts` | org | ✅ | ✅ | ✗ | ✗ | The technical residue. Exactly what Ian was right not to hand over |
| `view_activity_log` | store | ✅ | ✅ | ✅ | ✗ | T-402 R8 (area admin). Read the activity log of the stores in your list, only the entries whose catalogue `viewers` is `store`. Reading it is not itself logged |
| `view_activity_log_restricted` | org | ✅ | ✅ | ✗ | ✗ | T-402 R8. Also org-level rows and the admin-viewed entries (grants, credential changes, authorisation denials, data exports, cutover); the only one that may export the log. Anyone holding it also holds `view_activity_log` |

## Platform — super-admin only

| Capability | Scope | super | admin | manager | staff | Notes |
|---|---|:--:|:--:|:--:|:--:|---|
| `cross_org_access` | platform | ✅ | ✗ | ✗ | ✗ | **Break-glass.** Re-auth, stated reason, every use logged (bible row 114) |
| `view_franchise_sales` | platform | ✅ | ✗ | ✗ | ✗ | The franchisor view — **sales and stock levels**, per Q2 (b), never costs, prices paid or profit (ADR-008 §5). Read only through the two `franchise_*` definers, which log every call. Denial: `t398-s6-franchise-capabilities.test.ts` |
| `view_franchise_access_log` | org | ✅ | ✅ | ✅ | ✗ | T-398 S6. The franchisee's owner reads every look and every break-glass use by the franchisor (Q1 a, Q10 a). Role-only (no grant). Denial: `t398-s6-franchise-capabilities.test.ts` |
| `manage_licensee_agreements` | org | ✅ | ✅ | ✗ | ✗ | T-693 (Ian, 10 Dec 2026). Set a licensee company's percentage of gross sales and billing day, and prepare its monthly fee as a draft; the rate screen `/licensees`. Matrix-held, no backfill; the database re-checks the role or grant inside `licence_fee_days`. Denial: `t693-licensee.test.ts` (a manager is refused every function) |
| `run_legacy_replay` | org | ✅ | ✅ | ✗ | ✗ | T-725 (Ian, 14 Dec 2026). Run, look at and wipe the v1 -> v2 replay (`/replay`): it writes real documents as the system actor "v1 replay (system)". Matrix-held, ROLE ONLY, no backfill. Denial: `t725-replay.test.ts` (a manager is refused `replayRun`, `wipeReplay` and `loadMatch`) |
| `manage_customer_app` | store | ✅ | ✅ | ✗ | ✗ | T-727 (Ian, 14-15 Dec 2026: "all the control is on erp"). Run a store's diner app: its on/off switch, promo banners (add, edit, set inactive, upload the image) and live table codes (end a code). Admin and super admin by role; an area manager is given it by position (Settings > Access defaults), so a manager is ✗ in the role grid. Grantable per store (T-318). T-741: also the store's lobby check-in record (on, paused, most waiting, birthday songs, discount claims, and (T-741 S2) the three lobby limits: check-ins per network per hour, hours a waiting party is kept, largest party). Denial: `t741-lobby-settings.test.ts`. Denial: `t727-diner-erp-controls.test.ts` (a person without it is refused every one of `setStoreDinerApp`, `createDinerBanner`, `updateDinerBanner`, `deactivateDinerBanner`, `listDinerCodes`, `endDinerJoinCode` and the banner image upload) |
| `manage_diner_feedback` | store | ✅ | ✅ | ✅ | ✗ | T-731 (Ian, 15 Dec 2026). See a store's low-star diner feedback alerts on the POS (Feedback tab) and acknowledge them. Super admin, admin and manager by role: the manager on the floor is who a low-star alert is for. Grantable per store (T-318). Denial: `t731-diner-feedback.test.ts` (a cashier is refused both `listFeedbackAlerts` and `acknowledgeFeedbackAlert`). The ERP report `/settings/customer-app/feedback` rides on `manage_customer_app` instead (admin only) |
| `manage_vouchers` | org | ✅ | **✗** | ✗ | ✗ | T-729 (Ian, 15 Dec 2026: "yes record vouchers as marketing cost"). Issue a batch of one-time promo or complaint voucher codes, cancel one or all unused, print or download them, and read the Vouchers report (`/vouchers`). Owner (super admin) only by default, like `manage_ai_hub`; the owner can grant it to a person. Matrix-held, with the OWNER BACKFILL in migration 0327 (B0327). Redeeming a code at the till needs only `record_sale`: the code itself is the authority. Denial: `t729-vouchers.test.ts` (an admin, a manager and a cashier are refused issue, cancel and the report) |
| `manage_loyalty` | org | ✅ | ✅ | ✗ | ✗ | T-734 (Ian, 14-16 Dec 2026). Run the loyalty programme: rewards, the earn rate, code minutes and each store's switch (`/loyalty`). Matrix-held; an area manager by position grant. Linking a card and applying a code at the till need only `record_sale`. Denial: `t734-loyalty-s1.test.ts` (a manager and a cashier are refused every rewards and settings function). Giving a card code at the till (T-758) needs only `record_sale`; for an old v1 card it also needs `approve_pos_correction`. |
| `view_loyalty_members` | org | ✅ | ✅ | ✗ | ✗ | T-734. See members in full (phone, profile, ledger, held codes) (`/loyalty/members`). Resetting a member's password and deleting a member need `manage_loyalty`, NOT this: a person who can only view is refused both (PR #529 audit). Without it a phone is shown masked. Matrix-held; an area manager by position grant. Denial: `t734-loyalty-s1.test.ts` (a manager and a cashier get masked phones and are refused reset and delete; a view-only grant is refused reset and delete) |
| `adjust_loyalty_points` | org | ✅ | **✗** | ✗ | ✗ | T-734. Add or take off a member's points by hand, a reason required. Owner (super admin) only by default; the owner can grant it to a person. Matrix-held, with the OWNER BACKFILL in migration 0335 (B0335). Denial: `t734-loyalty-s1.test.ts` (an admin, a manager and a cashier are refused) |
| `submit_checklist` | store | ✅ | ✅ | ✅ | ✗ | T-779 (WO-15). Submit and resubmit a store's shift checklist and upload/view its `checklist_photo` files. All store positions receive it by default (`CANONICAL_POSITION_DEFAULTS`, backfilled in migration 0361 B0361), switchable in Roles & Access. Denial: `t779-checklists.test.ts` |
| `review_checklist` | store | ✅ | ✅ | ✅ | ✗ | T-779 (WO-15). Review a store's shift checklists, read their `checklist_photo` files, send a report back with a note, or accept it (never one's own). Manager and admin by role. Denial: `t779-checklists.test.ts` |
| `manage_checklists` | store | ✅ | ✅ | ✅ | ✗ | T-779 (WO-15). Create, edit, and retire a store's shift checklist templates and their items. Manager and admin by role. Denial: `t779-checklists.test.ts` |
| `manage_online_ordering` | store | ✅ | ✅ | ✅ | ✗ | T-778 WO-6. Edit a store's online ordering settings (`/settings/online-ordering`): open mode and hours, pickup, delivery, fee, radius, minimum order, preparation minutes, map position, contact phone, service note; see what customers see. Grantable per store (T-318). The wallet name and number also need `manage_chart_of_accounts`, because they decide where customers send money. Denial: `t778-wo6a-online-settings.test.ts` |

---

## ✅ Open cells — all closed

*`set_credit_limit` (manager too) and `close_period` (org-wide scope required) closed 2026-08-25;
`manage_users` closed by §B.1. **Every cell in the matrix is now decided.***

*(The third, `manage_users`, was closed by §B.1 — the grant-time fallback covers it.)*

### 1. `set_credit_limit` — admin only, or manager too?

I have it as **admin only**, splitting it from `approve_buyer`. Approving a buyer is operational
judgement about whether to trade with someone; setting their limit decides **how much of your money
is at risk** if they do not pay.

**For a franchise this matters more, not less:** a franchise manager setting their own buyers'
limits is risking their own money — which is arguably fine. In Ian's org, a store manager setting
limits is risking Ian's.

**If manager should hold it, say so and it moves.** I have taken the cautious position because the
looser one is harder to walk back once buyers are trading on terms.

### 2. ⚠️ `close_period` conflicts with store scoping — this is a real inconsistency

**Bible row 101 says admin and manager may close. Bible row 114 says capabilities are
store-scoped. A fiscal period is ORG-wide.** So a manager of Lipa alone would be closing the books
for Malvar, Banay-Banay and Davao too.

**Recommended: a manager may close only if their store scope covers the whole org.** That keeps
row 101 true, makes it coherent, and needs no new concept — the scope check already exists.

The alternative is restricting close to admin, which contradicts row 101 and would mean Ian
closes the books for every franchise every month. **Not recommended, but it is a real option.**

### 3. `manage_users` is the friction point Ian should expect

Manager can enrol **staff** but not create another **manager**. So a franchise owner opening a
second store cannot appoint its manager — Ian does it.

**That is correct today** (Ian is their admin, and it is one request a year) **and it is the first
thing that will chafe** if a franchise grows. Worth watching rather than pre-solving: if it
happens twice, move `manage_users` to manager scoped to their own org.

---

## The rules this matrix must be built under

1. **Every ✅ has a denial test.** A capability whose ✗ is never exercised is not a control.
2. **The matrix is exhaustive and typed.** Adding a capability without a decision for all four
   roles **fails the build** — the same guard shape as T-119 and T-120. No default.
3. **Enforced server-side, at the mutation.** Never in a component, never by hiding a screen —
   that is DEF-051 exactly.
4. **Scope is checked separately and always.** Holding a capability is never sufficient on its own.

---

# B. "Manager takes over when there is no admin" — asked 2026-08-25

Ian: *"When a store has an admin assigned, admin handles sensitive info, especially financial.
When a store has no admin, manager takes over. So the moment a franchise hires an outside manager
and dedicates themselves as admin, the role adjusts automatically. Is this model fragile?"*

**The goal is right. The mechanism is fragile in one specific way, and it is the way that matters.**

## What is right about it

A one-person operation needs that person to do everything, and a grown one should separate duties.
Any model that cannot express both is wrong. And avoiding a painful manual migration between them
is a real benefit, not a convenience.

## The one fragility that decides it

> **Removing an admin would silently PROMOTE every manager in that org.**

An admin leaves, is deactivated, or is deleted in a tidy-up — and at that moment every manager
gains financial control. Nobody granted it. Nobody was told. **A privilege escalation triggered by
an HR event, invisible in the data, with no record that it happened.**

That is the failure this project has already met twice under different names: v1's signup flow that
demoted an admin and created a lockout, and `canAcceptRemittance` (DEF-052) whose enforcement
nobody could locate. **A permission that changes because some other row disappeared is the same
species.**

Four more, briefly, all downstream of the same choice:

| | |
|---|---|
| **"Can this person set a credit limit?" stops having a stable answer** | It depends on a row somewhere else. Reasoning, testing and reviewing all get harder |
| **"Has an admin" is a fuzzy predicate** | Deactivated? On leave? Account exists but never logged in? Fuzzy predicates in authorization are where holes live |
| **Auditing becomes time-travel** | *"Who could have set that limit on 3 March?"* needs the org's admin population **as it was that day**. Not answerable from current state |
| **Every sensitive capability gets two behaviours** | And each multiplies against store scope. The test matrix doubles for a rule nobody can see |

## ⭐ The version that is not fragile: automatic at GRANT time, static at CHECK time

Ian's goal survives intact if the fallback moves earlier — out of the permission check and into the
moment the manager is created.

| | Ian's version | Recommended |
|---|---|---|
| **When is it decided?** | On every check, from live data | **Once, when the manager is appointed** |
| **Where does it live?** | Nowhere — it is inferred | **A row.** Visible, dated, attributable |
| **Admin removed** | Managers **silently gain** power | **Nothing changes.** Grants are unaffected by someone else's departure |
| **Admin appointed** | Managers silently lose power | One deliberate revoke — an act, with a record |
| **Audit** | Reconstruct history | `select` |

**Concretely:** creating a manager in an org that has no admin **automatically proposes and applies
the elevated grants**. That is the automatic behaviour Ian wants, and it happens exactly where a
human is already present and paying attention. From then on the grants are ordinary stored grants —
one code path, one answer, one thing to test.

When the franchise later hires a manager and the owner takes the admin seat, **Ian revokes the
elevated grants in one action.** Once per franchise, per lifetime.

> **The rule worth keeping beyond this decision: nothing anyone DELETES should give anyone else
> more power.** Deletion may break a feature loudly — it must never widen access quietly.

## What this costs

One deliberate action per franchise, on the day it grows. In exchange: every permission is a row
you can query, the audit answers itself, and no HR event ever changes who can touch the money.

✅ **DECIDED 2026-08-25 — Ian: *“go with the safe version.”***

## B.1 It also resolves §Open 3, which I had left as friction to live with

I flagged that a franchise owner (a `manager`) could not appoint a manager for a second store,
because `manage_users` sits with admin — correct today, but the first thing to chafe as a franchise
grows.

**The grant-time fallback answers it.** A manager created in an org with **no admin** receives the
elevated grants at that moment — and `manage_users` is one of them. So a franchise owner running
their own org *can* appoint their second store's manager, without any inferred rule and without
Ian in the loop.

When they later hire a dedicated admin, those grants are revoked in the single deliberate action
§B already describes.

> **Ian's instinct was right and mine was too narrow.** I had treated "no admin in this org" as a
> gap to be covered by Ian; it is better read as a *state the org is legitimately in*, which
> deserves its own grant set. The only thing that needed changing was **when** the question is
> asked — once, at appointment, instead of on every check.

**§Open 3 is therefore closed.** The two remaining open cells are `set_credit_limit` and
`close_period`.

## B.2 The authority chain — Ian, 2026-08-25

> *"Only super-admin can assign admin. Once admin is assigned, admin can then touch managers'
> access level. When an admin is deactivated or removed, managers' access won't change unless
> ticked by super-admin."*

✅ **Adopted. This completes §B rather than amending it**, and it closes a gap I had left open.

| | Who may do it | Why that one |
|---|---|---|
| **Assign an org's admin** | **Super-admin only** | Who runs an org is a commercial decision, not an operational one. It also stops an admin minting a peer admin — a lateral move that would be invisible from above |
| **Set a manager's access level** | **That org's admin** | Each tier manages the tier below. No one reaches past their own level |
| **Re-elevate managers after an admin leaves** | **Super-admin, by an explicit tick** | The right person by elimination: at that moment the org **has no admin** to do it |

**The gap this closes.** §B said grants are unaffected by anyone's departure — true, but silent on
what happens when an org genuinely now has no admin and its managers were never elevated. Ian's
answer supplies it: **super-admin ticks it, deliberately.** Nothing infers, nothing escalates, and
the action lands on the only role that still exists.

### ⭐ One addition: the absence of a change must be VISIBLE

Not granting automatically is right. **Not noticing is not.**

An org can now sit with **no admin and un-elevated managers**, and nothing says so — until someone
cannot do their job, probably at month end, probably while closing.

> **So deactivating an admin raises a notice to super-admin: *"Org X has no admin. Its managers do
> not hold elevated grants. Elevate them?"*** A prompt, never an action.

That keeps the safety property whole — **nothing changes without a human deciding** — while
removing the failure it would otherwise create: a quiet gap nobody is looking for. **A design that
refuses to escalate silently should also refuse to degrade silently.**

### Worth being conscious of, not fixing

Two things now depend on Ian personally: **assigning an admin**, and **re-elevating managers**.
That is correct at this scale — both are rare and both are genuinely his decisions. It is worth
saying out loud only so that if a franchise ever needs an urgent change while he is unreachable,
nobody is surprised by it. **A known dependency, not a flaw.**

---

# C. Two findings from the T-121 implementation — 2026-08-25

## C.1 ⚠️ `manage_users` cannot express the authority chain on its own

**Bible row 116:** only **super-admin** assigns an org's **admin**; that admin then sets
**managers'** access.

**But `manage_users` is one boolean.** An admin holding it can, as far as `authorize()` is
concerned, assign *any* role — including another admin. That is precisely the lateral move row 116
exists to prevent, and it is invisible from above.

**Not fixable inside `authorize()`**, which answers *"may this actor use this capability?"* and
correctly says yes. The missing check is about the **target**: *assigning the `admin` role
additionally requires `super_admin`.*

> **The rule, stated so the next person does not have to rediscover it: a capability answers
> "what may you do", never "to whom". Where the target's own level matters, the check belongs at
> the call site and must be tested there.**

**Resolution:** the role-assignment server action carries that extra condition, with its own denial
test. Recorded here because the screen does not exist yet and this is exactly the kind of
requirement that gets lost between tasks.

## C.2 ⚠️ An admin currently has NO store scope — resolved: materialise rows at assignment

The implementer took *"v1 lets admin bypass store scope, v2 should not"* literally and gave admin
no structural bypass. **Correct, and it exposes a gap I left:** an admin appointed today is
authorised for **nothing store-scoped** until someone grants them store rows. That contradicts
*"org admin = org-wide control"* (bible row 114).

**Both halves are right; the resolution is the one already used for grants (row 115):**

> **Assigning the admin or super admin role materialises a `person_store_scope` row for every store in that org,
> at assignment time.** It stays **rows, never a bypass** — so *"who can see Davao?"* is still a
> `select` — and the admin has genuine org-wide control from the moment they are appointed.

**The consequence that is easy to miss:** a store created *later* appears in nobody's scope. So
**creating (or reactivating) a store must add `fan_out` scope rows for that org's existing active
admins and super admins** — otherwise a new branch is invisible to the person who just opened it,
and the failure looks like a permissions bug rather than a missing row. `authorize()` keeps no
bypass for either role (DEF-1084: `fanStoreScopeToAdmins` reads both `activeAdminPersonIds` and
`activeSuperAdminPersonIds`, keeping `activeAdminPersonIds` itself `admin`-only for
`storeReadiness`).

*This is the same shape as row 115 and for the same reason: decide once, at the moment a human is
present, and store the answer — rather than inferring it on every check.*

---

# D. Period close — four things beyond the permission, raised 2026-08-25

Ian asked what he might be missing about `close_period`. The permission is the least of it.

### D.1 ⭐ The day AFTER a close is where the pain lands

Someone posts to the closed month, is rejected, and does not know why or what to do instead. The
correct path is a **prior-period adjustment into the current open period** — already built
(`reverseEntry`, row 101).

> **The rejection must name the PATH, not just the rule.** *“Period 2027-01 is closed”* tells a
> cashier they have failed. *“Period 2027-01 closed on 15 Feb. Record this as a prior-period
> adjustment dated today — it will carry into February with its original date noted”* tells them
> what to do.

**An error message that only states the rule sends people looking for a workaround**, and in an
accounting system the workarounds are all worse than the rule.

### D.2 A close is IRREVERSIBLE and must never look like Save

Row 101: a closed year is never reopened. If the control sits among ordinary actions with ordinary
styling, someone clicks it on the 3rd instead of the 15th — and there is no undo.

It needs confirmation naming **which period** and **what becomes impossible**, in the way the
purge script demands the database name typed back. **Ceremony proportional to consequence.**

### D.3 Closing is ORG-wide; managers are STORE-scoped — a coordination problem, not only a permission one

A manager needs org-wide store scope to close (§Open 2's resolution). But the deeper issue is that
**Lipa closing stops Malvar posting.**

- Whoever closes should see **whether the other stores are actually finished** — unposted drafts,
  unverified sales days — before the button is available.
- The other stores should be **told it happened**. Discovering it by rejection is discovering it
  the worst way.

### D.4 A BLOCKED close must be louder than a successful one

If the trial balance does not tie, or a store still has drafts, the close is refused. **Then
nothing happens — and nothing happening is silent.** The month stays open, and it is noticed in
February.

**A refused close should raise something a person sees.** Success can be quiet; failure cannot.

### D.5 One sequencing note

**December and the year both close on 15 January** (ADR-006) — **December first, then the year.**
The year close gates on *“no earlier period still open”*, so the order is forced; it is the one
month where two closes stack, and the only month where getting the order wrong blocks both.

---

# E. Position access defaults — may a POSITION default this capability? — 2026-09-12

**This section exists because the next person adding a capability will look here, not in a plan
doc.** The design is `docs/plans/289-position-access-defaults-plan.md`; the decision is bible §13
row 198 (T-289/290/291).

**What a position default is.** An administrator holding `grant_capability` sets, per position and
per store, a capability that every holder of that job gets *in addition to* this matrix. It is
materialised as ordinary `person_grants` rows (`grant_source = 'position'`, `source_ref` → the
default row) at the moments a human is present, and `authorize()` reads them exactly as it reads
any other grant row. **A position is never a column in this matrix and never a parameter to
`authorize()`.** T-121's warning stands: the moment "Cashier" becomes a permission, every job title
becomes a permissions change.

**Additive only.** A position may add to a role's row; it may never take a ✅ away. Every
capability the `staff` column already grants shows on the screen as *inherited from the role* and
cannot be toggled. Subtractive defaults are a gap (`CAPABILITY-GAPS.md`, 2026-09-12), not a
feature.

**Never offerable to a position — derived, not hand-listed:** `SUPER_ADMIN_ONLY_CAPABILITIES`,
every `platform`-scope capability, and `close_period` (its manager cell is *conditional* on
org-wide scope, which is a fact about the person, not the job). A new capability joins the
offerable set automatically unless it lands in one of those three; ⚠️ **if that is wrong for the
capability you are adding, say so in its Notes cell here** — the same "argue each new member"
duty bible row 196 puts on the elevated set.

**Provenance rank:** `elevation` < `position` < `grant` = `owner`. A hand-grant is never demoted;
an elevation is superseded, not swept, when a job justifies the same capability.
