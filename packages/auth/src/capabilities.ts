/**
 * The capability matrix — transcribed from `docs/decisions/CAPABILITY-MATRIX.md`, which IS
 * the decision (docs/tasks/121-roles-and-access.md Contract §3). This file is the
 * enforcement: a typed, exhaustive table, with the build itself as the guard.
 *
 * ## Why this compiles into a guard, not merely a lookup
 *
 * `CAPABILITY_MATRIX` and `CAPABILITY_SCOPE` are both typed as `Record<Capability, ...>`
 * over the closed `Capability` union below. TypeScript's mapped-type checking REQUIRES
 * every union member to appear as a key — add a capability to the union without adding a
 * row to both records and this file fails to compile, not merely a test. That is the
 * literal mechanism behind "adding a capability without a decision for every role must not
 * compile" (Contract §3, CAPABILITY-MATRIX.md rule 2). `tests/unit/capability-matrix.test.ts`
 * additionally PARSES the markdown table and compares it against these objects cell by
 * cell (invariant 3: "matches CAPABILITY-MATRIX.md exactly — parsed, not hand-compared"),
 * because the compiler can prove completeness but not correctness — a typo'd `false` where
 * the document says ✅ still compiles.
 *
 * ## `close_period` — the one cell that is not a plain boolean in practice
 *
 * CAPABILITY-MATRIX.md marks the manager cell "**conditional**", resolving the row-101 /
 * row-114 conflict (§Open 2): a manager MAY close a period, but only if their store scope
 * covers the whole org — a period is org-wide, and a manager whose scope is a single store
 * has no business closing every other store's books too. That condition is not a per-role
 * fact the matrix can express (it depends on DATA — which stores a specific manager holds
 * — not on the role alone), so it is stored here as `manager: true` (the baseline
 * decision) and enforced as an EXTRA check in `authorize()` for this one capability, never
 * inferred from the matrix shape. See `authorize.ts`'s own comment at the `close_period`
 * branch.
 *
 * ## Every cell is now decided (2026-08-25)
 *
 * The last two open cells closed together: `set_credit_limit` goes to manager as well as
 * admin (bible row 121), and `close_period` is grantable to a manager but subject to
 * store scope, so it needs org-wide scope (bible row 123). Their rows below now read
 * `DECIDED` rather than `OPEN`.
 *
 * ⚠️ **`set_credit_limit` sat at `manager: false` in this file for a day after the document
 * said ✅**, and the matrix test that exists to catch exactly that drift did not fire —
 * because an unrelated parse error in the same test file aborted the whole suite before any
 * assertion ran. **A guard that throws while parsing stops guarding.** That is why the
 * document's role cells must stay a closed enum (`✅` / `✗` / `conditional`) and carry their
 * prose in the notes column: an explanatory cell like "✅ only with org-wide scope" reads
 * fine to a human and is a parser crash — and the crash hides every other check.
 */

// -----------------------------------------------------------------------------------------
// Roles — CAPABILITY-MATRIX.md "How to read this": each strictly contains the one below it
// in AUTHORITY, never in SCOPE. super_admin > admin > manager > staff.
// -----------------------------------------------------------------------------------------

export const ROLES = ['super_admin', 'admin', 'manager', 'staff'] as const;
export type Role = (typeof ROLES)[number];

// -----------------------------------------------------------------------------------------
// The 65 capabilities, exactly as CAPABILITY-MATRIX.md lists them (grep-counted against
// the document, not hand-counted — see the task report: the document's own prose says
// "36 rows" in two places, but the table itself had 38 entries including the two
// ⚠️-flagged open cells and the two platform-only rows, and transfer_funds (row 150) is
// the 39th; T-125's manage_prepaid_items and run_amortisation make 41. T-130 adds
// record_supplier_invoice, verify_supplier_invoice and void_supplier_invoice, making 44.
// T-159 adds provision_clock_terminal (Phase 4), making 49. T-137's record_statutory_discount
// and void_statutory_discount make 50 (2026-08-30's own additions took it on to 58 via
// record_till_count/resolve_till_variance, and T-189 to 60 via set_pay_rate/run_payroll —
// see tests/unit/capability-matrix.test.ts's own running history, which stayed in sync
// where this comment did not). T-167 adds transfer_stock and void_transfer, making 62. T-170
// adds record_supplier_return, void_supplier_return and apply_supplier_credit, making 65. T-179
// adds record_customer_return, void_customer_return, apply_customer_credit and refund_customer,
// making 69.
// Do NOT hand-count this number: the matrix test parses the document and compares.
// Invariant 3's parser is the proof: it fails loudly if this list and the document ever
// disagree, in EITHER direction.
// -----------------------------------------------------------------------------------------

export type Capability =
  // Sales and cash
  | 'record_sale'
  | 'submit_sales_day'
  | 'verify_sales_day'
  | 'void_sales_day'
  | 'record_statutory_discount'
  | 'void_statutory_discount'
  /** T-424. Approving a POS v2 refund, tender correction or unpaid-session void with an ERP PIN. Admin yes, manager NO by role: held by grant (store-manager position defaults / a hand grant). */
  | 'approve_pos_correction'
  /** T-524. Ask the kitchen for a refill of an item in the table's package. Manager and up by role; staff by position (Server, Cashier, Kitchen Staff). */
  | 'request_pos_refill'
  /** T-524. Mark a queued kitchen line served. Manager and up by role; staff by position (Kitchen Staff, Server). */
  | 'serve_pos_ticket'
  /** T-524. A server's head count for a table (the bill follows the higher of it and the cashier's count). Manager and up by role; staff by position (Server). */
  | 'confirm_pos_heads'
  | 'accept_remittance'
  /** T-186. Staff-OPEN: the person holding the drawer is the cashier. */
  | 'record_till_count'
  /** T-678. Hand a colleague a salary advance from the till and record it (never for yourself unless admin). Manager and up by role; staff by position (Cashier is ON by default, migration 0311). */
  | 'record_salary_advance'
  /** T-186. Staff-DENIED, and the asymmetry with the line above IS the control. */
  | 'resolve_till_variance'
  | 'transfer_funds'
  // Expenses
  | 'create_expense'
  | 'edit_own_expense'
  | 'edit_any_expense'
  | 'void_expense'
  | 'approve_expense'
  // Inventory
  | 'record_stock_movement'
  | 'adjust_inventory'
  | 'record_wastage'
  | 'charge_staff_for_discrepancy'
  /** T-167. Room-to-room within one store. */
  | 'transfer_stock'
  | 'put_away_stock'
  /** T-167. ⛔ Manager+, same asymmetry as `void_expense` — voiding is supervisory. */
  | 'void_transfer'
  /** T-170. Staff-open, same bar as record_stock_movement — a return is recorded when the goods
   *  physically leave, one act by one person, no draft state to review later. */
  | 'record_supplier_return'
  /** T-170. ⛔ Manager+, same asymmetry as void_transfer/void_expense. */
  | 'void_supplier_return'
  /** T-170. Spending the `1240` credit inside `recordPayment` — a distinct decision from
   *  recording the payment itself, even though `record_ap_payment` (manager+) already gates the
   *  call it lives inside. */
  | 'apply_supplier_credit'
  /** T-179. Staff-open, same bar as record_supplier_return — a customer return is recorded when
   *  the goods physically arrive, one act by one person. */
  | 'record_customer_return'
  /** T-179. ⛔ Manager+, same asymmetry as void_supplier_return. */
  | 'void_customer_return'
  /** T-179. Spending the `2140` credit inside `recordCollection` — the AR mirror of
   *  apply_supplier_credit. */
  | 'apply_customer_credit'
  /** T-179. Paying OUT cash against a return — a financial decision distinct from recording the
   *  goods coming back. */
  | 'refund_customer'
  // Inventory — T-173/T-174/T-175, the commissary pipeline
  | 'confirm_receipt'
  | 'resolve_trade_discrepancy'
  | 'set_item_threshold'
  | 'post_order_message'
  // Inventory — T-172, the branch order itself (2026-09-03, DEF-136)
  /** T-172. The BRANCH side: draft, add/remove lines, submit, answer a proposed substitution,
   *  withdraw before dispatch. Staff-open — the person who notices the shelf is empty is the one
   *  who orders, same bar as set_item_threshold; v1 gated none of the order flow by role.
   *  Store-scoped to the BRANCH (`requested_by_store_id`), which is invariant 10's half. */
  | 'place_branch_order'
  /** T-172. The COMMISSARY side: accept, reject, adjust fulfilment, propose a substitution, mark
   *  ready. Staff-open — packing crates is floor work. Store-scoped to the COMMISSARY. Posts nothing. */
  | 'fulfil_branch_order'
  /** T-172. ⛔ Manager+. The posting event — stock leaves into `1340`. Same asymmetry as
   *  dispatch_wholesale_order. ⚠️ Separate from T-173's confirm_receipt (phase plan §5.4). */
  | 'dispatch_branch_order'
  // Inventory — DEF-135 (2026-09-03): the four Phase 3 documents get their screens
  /** T-160. A store's rooms: create, rename, re-role, set default, deactivate. Manager+, as v1's
   *  location CRUD is. `allocate_stock` is deliberately NOT declared — no caller. */
  | 'manage_locations'
  /** T-166. Draft a delivery/purchase and receive it. Staff-open, same reasoning as
   *  `confirm_receipt`: the person signing at the dock is a cook or cashier. */
  | 'receive_delivery'
  /** T-166 invariant 3. ⛔ Manager+: over-receipt needs the flag AND a manager. */
  | 'allow_over_receipt'
  /** T-168. ⛔ Manager+: posting is the only step that moves stock. A floor worker drafts under
   *  `record_stock_movement` / `record_wastage`; a manager posts. */
  | 'post_usage'
  /** T-168. ⛔ Manager+, same asymmetry as `void_transfer`. */
  | 'void_usage_record'
  /** T-169. ⛔ Manager+: opening a session FREEZES the room for every writer. Counting a line
   *  stays under `record_stock_movement`. */
  | 'open_count_session'
  /** T-169. ⛔ Manager+: the variance posts to `5400`, a write-off in disguise — the same class
   *  as `adjust_inventory`. Cancelling rides on this too. */
  | 'commit_count'
  // Suppliers, buyers and credit
  | 'approve_supplier'
  | 'create_supplier'
  | 'create_customer'
  | 'approve_buyer'
  | 'set_credit_limit'
  | 'manage_expense_budgets'
  | 'manage_recurring_expenses'
  | 'override_credit_limit'
  | 'record_ap_payment'
  | 'record_ar_collection'
  | 'write_off_receivable'
  | 'run_cutover'
  // Supplier invoices — T-130
  | 'manage_items'
  | 'approve_item'
  | 'record_supplier_invoice'
  | 'verify_supplier_invoice'
  | 'void_supplier_invoice'
  // Wholesale
  | 'create_wholesale_order'
  | 'dispatch_wholesale_order'
  // Books and reporting
  | 'view_financial_reports'
  | 'view_trial_balance'
  /** T-717 S1. Read the daily review: yesterday's flagged records at the stores you can open. Admin yes, manager and staff no by default; a store grant can give it to one manager for their own store. */
  | 'view_daily_review'
  | 'reverse_entry'
  | 'close_period'
  /**
   * ⭐ T-264 slice 3 — **posting into a CLOSED period, one entry at a time.** Bible §13 row 193:
   * `admin` and `super_admin` only, superseding ADR-006's rejection of a guarded escape path.
   *
   * ⛔ **NOT `close_period`, deliberately.** That one is granted to `manager` too (ADR-006 §7.4),
   * so reusing it would hand the override to every manager — the widening Ian did not authorise.
   *
   * ⚠️ **This capability only decides WHO MAY RAISE THE FLAG.** The period rule itself stays in the
   * database (migration `0003`'s two triggers); the app never re-implements it. See bible §15.11.
   */
  | 'override_period_lock'
  /**
   * ⭐ T-344/DEF-422 §3.4 — creates a whole month, or the missing part of one, INSIDE CLOSED
   * BOOKS (Q2). Admin/super_admin only, same bar as `override_period_lock`: it changes closed
   * books. A separate capability rather than a widening of that ruled row (Ian 2026-09-25).
   */
  | 'create_missing_period'
  /**
   * ⭐ T-345 / T-344 Q5 — books a scheduled depreciation or amortisation charge missed in a month
   * that is missing, closed or locked, into an open month with a typed reason. The amount comes
   * from the schedule, never typed. Same bar as `create_missing_period`: it changes what counts as
   * booked for a closed month.
   */
  | 'book_missed_month'
  | 'post_journal_entry'
  // People
  | 'enrol_staff'
  | 'manage_users'
  /**
   * ⭐ T-222. **Opening or closing a BRANCH — org-structural, not a room inside one.**
   * `manage_locations` is store-scoped and governs rooms *within* a store, which is a different
   * question from whether the store exists at all. ⛔ Manager is denied deliberately: creating a
   * store fans access rows and establishes a cash-custody policy, so it sits at the same bar as
   * `manage_users`.
   */
  | 'manage_stores'
  | 'grant_capability'
  | 'manage_attendance'
  /**
   * ⭐ T-436 (bible row 353). Opening a leave request's medical-certificate photo - payroll staff, who need the proof but are not
   * the manager who decided the request. STORE-scoped and position-grantable; super_admin and admin hold it, manager does not
   * (a manager sees a certificate only while the request is pending, or if they decided it).
   */
  | 'view_leave_document'
  /** T-189. ⛔ Manager DENIED — rostering a team must not include repricing it. */
  | 'set_pay_rate'
  /** T-189. ⛔ Admin-only, as v1's postPayrollRunAction is. */
  | 'run_payroll'
  /** T-190. Admin-only: the statutory rate, withholding and minimum-wage tables decide every payslip's deductions. */
  | 'manage_payroll_rates'
  /** T-193. Admin-only: recording (and voiding) a payment to SSS, PhilHealth, Pag-IBIG or BIR moves money against what payroll set aside. */
  | 'remit_statutory'
  /**
   * T-434, bible row 353. Seeing a staff member's SIGNATURE IMAGE (payslips, cash advance forms, ID cards print it). A signature can be
   * forged, so this is NOT folded into `enrol_staff` and does not imply `run_payroll`. Store-scoped; admins hold it, managers do not;
   * grantable to a position (a payroll clerk). Every view is audited.
   */
  | 'view_staff_signature'
  /**
   * T-464 (Ian, 2026-10-22). Pair a store's POS tablet - after which staff sign in there with Employee ID + PIN - and un-pair it. Store-scoped;
   * manager, admin and super_admin hold it. A pairing is a revocable server-issued secret on one store's tablet, so a manager of another store
   * must not hold it here.
   */
  | 'pair_pos_tablet'
  | 'provision_clock_terminal'
  // Configuration
  | 'manage_store_settings'
  /** ⭐ Separate from `manage_store_settings` ON PURPOSE — see the role grid below. */
  | 'set_cash_policy'
  /** T-350 (DEF-477). Admin-only — Ian, 2026-09-28: a channel's payout account can be changed
   *  after it is set, but not by a manager. Separate from `manage_store_settings`, same as
   *  `set_cash_policy` above. */
  | 'set_channel_payout'
  /** T-511 S2a (2026-11-03). Upload a Grab / Foodpanda settlement statement (CSV or zip). Store scope; a manager uploads their own
   *  store's statements, staff do not. Also gates reading the stored file until the review screen's read exception (slice 5). */
  | 'upload_settlement_files'
  /** T-511 S2a. Admin-only (precedent `set_channel_payout`): which Grab / Foodpanda store code a sales channel answers to. A manager
   *  cannot change which store an uploaded file is booked against. */
  | 'edit_platform_store_code'
  /** T-511 S2a. Admin-only: the expected daily repayment of a loan, the figure the company-wide loan check compares a statement to. */
  | 'edit_loan_repayment_amount'
  /** T-512 (T-511 S5c). Admin only: change a business rule (settlement variance, loan tolerance, withholding and VAT rates) from a date. Org scope: a rule is the
   *  organisation's. Whoever is measured by a tolerance must not be the one who moves it. */
  | 'manage_business_rules'
  /** T-640 (Ian, 25 Nov 2026). SUPER ADMIN only (the ninth such capability): add, replace and remove an AI provider key, test and activate models, set the priority order, the monthly cap, the
   *  daily limit and the AI switches. Org scope. The hub's writes also refuse anyone whose role is below admin, so a stray person grant cannot open it to a manager. */
  | 'manage_ai_hub'
  /** T-641 (Ian, 25 Nov 2026). Ask the AI helper (Ask ERP) a question. Admin and manager yes; staff NO by default and grantable to a person or a position like any other word, so an owner decides
   *  who may ask. It opens only the door: every record the helper reads is gated by that record's OWN capability, as the person asking, so holding this word shows no figure by itself. Org scope. */
  | 'use_ask_erp'
  /** T-654 S1 (Ian, 28 Nov 2026). Admin only, org scope: connect a Facebook page to a store, replace its secrets, pause or resume it. The secrets are write-only. */
  | 'manage_social_channels'
  /** T-654 S1. Read the Messenger inbox of a store and send a reply to a customer. Store scope: a manager only at the stores in their scope; staff NO by default and grantable to a person or a position. */
  | 'reply_social_messages'
  /** T-584 (Ian, 15 Nov 2026). Admin only: write and retire the wording of HR documents (COE, memo, NTE, contract). Org scope: a template is the organisation's. */
  | 'manage_document_templates'
  /** T-584. Issue, revise and void an HR document for a store's staff. Store scope: a manager only for the stores in their scope. */
  | 'issue_documents'
  /** T-584. Read the issued-document register, a document, its history and its print. Store scope. Includes the signature images printed on that document (the signer's own PIN put them there). */
  | 'view_documents'
  | 'manage_price_lists'
  // T-401 S2 - the ERP menu and catalog master. view_menu/manage_menu/set_menu_depletion are org; set_menu_price is store.
  | 'view_menu'
  | 'add_menu_item'
  /** T-510 (Ian, 5 Nov 2026). Super admin only: which offer belongs to which daypart (or all day). A manager still re-prices an existing slot with set_menu_price. */
  | 'pair_menu_dayparts'
  | 'manage_menu'
  | 'request_menu_item'
  | 'set_menu_price'
  | 'set_menu_depletion'
  | 'switch_usage_source'
  /** T-171 (DEF-129, 2026-09-03). What THIS commissary offers and at what manual cost, plus the
   *  link that says which branch may order here. Store-scoped to the COMMISSARY. Manager+. */
  | 'manage_commissary_offerings'
  /** T-171. Which of the branch's OWN items a commissary line becomes, the ledger-only decision
   *  and the receiving expense category. Store-scoped to the BRANCH — the correspondence is the
   *  branch's to own (T-171 invariant 9). Manager+. */
  | 'manage_commissary_map'
  | 'manage_fixed_assets'
  | 'run_depreciation'
  | 'manage_prepaid_items'
  | 'run_amortisation'
  | 'manage_chart_of_accounts'
  // T-176 — production: slab -> slice, recipe -> batch, and the payroll lock. Manager+ on all
  // three, same asymmetry as post_usage/void_usage_record — a floor worker DRAFTS under
  // record_stock_movement; posting, editing a posted record, and voiding are all supervisory.
  | 'post_production'
  | 'edit_posted_production'
  | 'void_production'
  /** T-403. Admin-only: a production recipe decides how much stock a batch consumes (Ian, 2026-10-13). */
  | 'manage_recipes'
  // T-178 — order/channel wastage disposition. Recording is staff-open, same bar as
  // record_wastage/record_statutory_discount — frictionless, or it goes unrecorded. Resolving and
  // charging are supervisory, same asymmetry as resolve_trade_discrepancy/
  // charge_staff_for_discrepancy — a disposition is a judgement with a posting behind it, and
  // taking money off a named person is never staff-level.
  /** T-178. Staff-open: the person at the counter logs a refunded or remade order. */
  | 'record_order_wastage'
  /** T-178. ⛔ Manager+: deciding platform_paid / absorbed / charged is a judgement call. */
  | 'resolve_order_wastage'
  /** T-178. ⛔ Manager+, same asymmetry as charge_staff_for_discrepancy — a SECOND, stricter gate
   *  on top of resolve_order_wastage, checked only when the chosen disposition is `charged`. */
  | 'charge_staff_for_wastage'
  /** T-178. ⛔ Manager+: undoing a backstop's own auto-charge within its 30-day window. */
  | 'reverse_auto_charge'
  // T-177 — POS item mapping and the daily usage pull.
  /** T-177, narrowed by T-403 to admin-only (Ian, 2026-10-13): a standing "this POS item means this stock
   *  item" decision decides how much stock a sale consumes. Still store-scoped. */
  | 'manage_pos_map'
  /** T-177 invariant 7. Staff-open, same bar as `record_stock_movement` — "the person who hits an
   *  unmappable item mid-pull is the person who knows," and the request itself moves no stock. */
  | 'request_pos_map'
  /** T-177. ⛔ Manager+: approving silences the item as a recorded `no_stock` decision; rejecting
   *  returns it to unmapped — both are judgement calls the requester's own capability may not make. */
  | 'decide_pos_map_request'
  /** T-177 invariant 5. ⛔ Manager+, same asymmetry as `post_usage`/`post_production` — finalizing
   *  is the step that writes real usage records and posts through the ledger. */
  | 'finalize_pos_usage_pull'
  | 'unlink_store_from_pos'
  /** T-385 S3: the super-admin exception to "the person who submitted a sales day may not verify it". */
  | 'verify_own_sales_day'
  /** T-402 R8. Read the activity log: managers see their own store's rows (viewers = 'store' entries only). */
  | 'view_activity_log'
  /** T-402 R8. Also org-level rows and the admin-viewed entries (grants, credential changes, denials, exports, cutover). */
  | 'view_activity_log_restricted'
  /** T-475 S3: an admin or super admin may verify a supplier invoice they logged themselves. ROLE ONLY (see `ROLE_ONLY_CAPABILITIES`). */
  | 'verify_own_supplier_invoice'
  // Platform — super-admin only
  | 'cross_org_access'
  | 'view_franchise_sales'
  /** T-398 S6: the franchisee's owner reads who looked at its data and every break-glass use. ROLE ONLY (see `ROLE_ONLY_CAPABILITIES`). */
  | 'view_franchise_access_log'
  /** T-693. Set a licensee's percentage and billing day, and prepare its monthly fee draft. Super admin and admin BY ROLE only (see `ROLE_ONLY_CAPABILITIES`): no grant confers it, and a stand-in manager never receives it. */
  | 'manage_licensee_agreements'
  /** T-725. Run, look at and wipe the v1 -> v2 replay (`/replay`). Super admin and admin BY ROLE only (see `ROLE_ONLY_CAPABILITIES`): the replay writes real documents as a system actor. */
  | 'run_legacy_replay'
  /** T-727. Run the diner app's controls for a store: its on/off switch, promo banners and live table codes (`/settings/customer-app`). Super admin and admin by role; an area manager gets it by position grant. */
  | 'manage_customer_app'
  /** T-731. See the store's diner feedback alerts on the POS (Feedback tab) and acknowledge them. Super admin, admin and manager by role (the manager on the floor is who a low-star alert is for). */
  | 'manage_diner_feedback'
  /** T-729. Issue, cancel and report one-time promo and complaint vouchers (`/vouchers`). Super admin (the owner) only; the owner can grant it to a person. Redeeming a voucher at the till needs only `record_sale`. */
  | 'manage_vouchers'
  /** T-734. Run the loyalty programme: rewards, the earn rate, the code minutes and each store's switch (`/loyalty`). Super admin and admin by role; an area manager by position grant. */
  | 'manage_loyalty'
  /** T-734. See loyalty members in full (phone, profile, ledger, held codes) (`/loyalty/members`). Resetting a password or deleting a member needs `manage_loyalty`, not this. Super admin and admin by role; an area manager by position grant. */
  | 'view_loyalty_members'
  /** T-734. Add or take off loyalty points by hand, with a reason. Super admin (the owner) only; the owner can grant it to a person. */
  | 'adjust_loyalty_points'
  /** T-502 S2 (R2): approve or reject an item REQUEST. Admin yes, manager no, cashier no. ROLE ONLY and out of the adminless-manager fallback (R3). `approve_item` (create, merge, rename, unit, variant) stays super-admin. */
  | 'approve_item_request'
  /** T-779 (WO-15). Submit and resubmit a store's shift checklist and upload/view its photos. Default ON for all store positions (0361 B0361). */
  | 'submit_checklist'
  /** T-779 (WO-15). Review a store's shift checklists, view their photos, send back, or accept (never one's own). */
  | 'review_checklist'
  /** T-779 (WO-15). Create, edit, and retire a store's shift checklist templates and items. */
  | 'manage_checklists'
  /** T-778 WO-6. Edit a store's online ordering settings (`/settings/online-ordering`). Super admin, admin and manager by role. The wallet name and number also need `manage_chart_of_accounts`. */
  | 'manage_online_ordering';

export const CAPABILITIES: readonly Capability[] = [
  'record_sale',
  'submit_sales_day',
  'verify_sales_day',
  'void_sales_day',
  'record_statutory_discount',
  'void_statutory_discount',
  'approve_pos_correction',
  'request_pos_refill',
  'serve_pos_ticket',
  'confirm_pos_heads',
  'accept_remittance',
  'record_till_count',
  'record_salary_advance',
  'resolve_till_variance',
  'transfer_funds',
  'create_expense',
  'edit_own_expense',
  'edit_any_expense',
  'void_expense',
  'approve_expense',
  'record_stock_movement',
  'adjust_inventory',
  'record_wastage',
  'charge_staff_for_discrepancy',
  'transfer_stock',
  'put_away_stock',
  'void_transfer',
  'record_supplier_return',
  'void_supplier_return',
  'apply_supplier_credit',
  'record_customer_return',
  'void_customer_return',
  'apply_customer_credit',
  'refund_customer',
  'confirm_receipt',
  'resolve_trade_discrepancy',
  'set_item_threshold',
  'post_order_message',
  'place_branch_order',
  'fulfil_branch_order',
  'dispatch_branch_order',
  'manage_locations',
  'receive_delivery',
  'allow_over_receipt',
  'post_usage',
  'void_usage_record',
  'open_count_session',
  'commit_count',
  'approve_supplier',
  'create_supplier',
  'create_customer',
  'approve_buyer',
  'set_credit_limit',
  'manage_expense_budgets',
  'manage_recurring_expenses',
  'override_credit_limit',
  'record_ap_payment',
  'record_ar_collection',
  'write_off_receivable',
  'run_cutover',
  'manage_items',
  'approve_item',
  'record_supplier_invoice',
  'verify_supplier_invoice',
  'void_supplier_invoice',
  'create_wholesale_order',
  'dispatch_wholesale_order',
  'view_financial_reports',
  'view_trial_balance',
  'view_daily_review',
  'reverse_entry',
  'close_period',
  'override_period_lock',
  'create_missing_period',
  'book_missed_month',
  'post_journal_entry',
  'enrol_staff',
  'manage_users',
  'manage_stores',
  'grant_capability',
  'manage_attendance',
  'view_leave_document',
  'set_pay_rate',
  'run_payroll',
  'manage_payroll_rates',
  'remit_statutory',
  'view_staff_signature',
  'pair_pos_tablet',
  'provision_clock_terminal',
  'manage_store_settings',
  'set_cash_policy',
  'set_channel_payout',
  'upload_settlement_files',
  'edit_platform_store_code',
  'edit_loan_repayment_amount',
  'manage_business_rules',
  'manage_ai_hub',
  'use_ask_erp',
  'manage_social_channels',
  'reply_social_messages',
  'manage_document_templates',
  'issue_documents',
  'view_documents',
  'manage_price_lists',
  'view_menu',
  'add_menu_item',
  'pair_menu_dayparts',
  'manage_menu',
  'request_menu_item',
  'set_menu_price',
  'set_menu_depletion',
  'switch_usage_source',
  'manage_commissary_offerings',
  'manage_commissary_map',
  'manage_fixed_assets',
  'run_depreciation',
  'manage_prepaid_items',
  'run_amortisation',
  'manage_chart_of_accounts',
  'post_production',
  'edit_posted_production',
  'void_production',
  'record_order_wastage',
  'resolve_order_wastage',
  'charge_staff_for_wastage',
  'reverse_auto_charge',
  'manage_recipes',
  'manage_pos_map',
  'request_pos_map',
  'decide_pos_map_request',
  'finalize_pos_usage_pull',
  'unlink_store_from_pos',
  'verify_own_sales_day',
  'view_activity_log',
  'view_activity_log_restricted',
  'verify_own_supplier_invoice',
  'cross_org_access',
  'view_franchise_sales',
  'view_franchise_access_log',
  'approve_item_request',
  'manage_licensee_agreements',
  'run_legacy_replay',
  'manage_customer_app',
  'manage_diner_feedback',
  'manage_vouchers',
  'manage_loyalty',
  'view_loyalty_members',
  'adjust_loyalty_points',
  'submit_checklist',
  'review_checklist',
  'manage_checklists',
  'manage_online_ordering',
];

// -----------------------------------------------------------------------------------------
// Scope — CAPABILITY-MATRIX.md's Scope column. 'store' means authorize() also checks the
// actor's store list; 'org' means it applies org-wide (no storeId needed); 'platform' means
// it crosses orgs entirely (super_admin break-glass — cross_org_access, view_franchise_sales).
// -----------------------------------------------------------------------------------------

export type CapabilityScope = 'store' | 'org' | 'platform';

export const CAPABILITY_SCOPE: Readonly<Record<Capability, CapabilityScope>> = {
  record_sale: 'store',
  submit_sales_day: 'store',
  verify_sales_day: 'store',
  void_sales_day: 'store',
  // The SC/PWD register is kept per store, like the sales day it sits beside (T-137).
  record_statutory_discount: 'store',
  void_statutory_discount: 'store',
  approve_pos_correction: 'store',
  request_pos_refill: 'store',
  serve_pos_ticket: 'store',
  confirm_pos_heads: 'store',
  accept_remittance: 'store',
  record_till_count: 'store',
  record_salary_advance: 'store',
  resolve_till_variance: 'store',
  // A transfer names two money accounts, and a money account belongs to a store.
  transfer_funds: 'store',

  create_expense: 'store',
  edit_own_expense: 'store',
  edit_any_expense: 'store',
  void_expense: 'store',
  approve_expense: 'store',

  record_stock_movement: 'store',
  adjust_inventory: 'store',
  record_wastage: 'store',
  charge_staff_for_discrepancy: 'store',
  // A transfer's two locations are both in one store — T-167 §8 out-of-scope excludes cross-store.
  transfer_stock: 'store',
  put_away_stock: 'store',
  void_transfer: 'store',
  record_supplier_return: 'store',
  void_supplier_return: 'store',
  // Checked inside recordPayment, which is itself store-scoped (record_ap_payment).
  apply_supplier_credit: 'store',
  record_customer_return: 'store',
  void_customer_return: 'store',
  // Checked inside recordCollection, which is itself store-scoped (record_ar_collection).
  apply_customer_credit: 'store',
  refund_customer: 'store',

  /**
   * ⭐ **Store-scoped, and BOTH stores are legitimate callers** — T-173 invariant 8. A
   * commissary-side actor and a branch-side actor both confirm receipts, from opposite grants; a
   * one-sided check would break the highest-volume commissary flow. The domain checks that the
   * actor's store is one of the two on the order, which is the half `authorize` cannot know.
   */
  confirm_receipt: 'store',
  /**
   * ⚠️ The goods are the COMMISSARY's asset, so only its side decides what the difference was
   * (T-174 invariant 11). `resolveDiscrepancy` enforces WHICH store; this decides which ROLE.
   */
  resolve_trade_discrepancy: 'store',
  set_item_threshold: 'store',
  post_order_message: 'store',
  /**
   * ⭐ T-172. Store-scoped, and each side of ONE document is a different store: the branch's
   * capability is checked against `requested_by_store_id`, the commissary's two against
   * `store_id`. That is how invariant 10 ("each field has exactly one owner") is enforced — not
   * by a column-level rule, but by which store the capability is resolved at.
   */
  place_branch_order: 'store',
  fulfil_branch_order: 'store',
  dispatch_branch_order: 'store',

  // DEF-135 — every one of these is an act on ONE store's stock: its rooms, its dock, its kitchen,
  // its count. A location, a delivery, a usage record and a count session all carry a store_id.
  manage_locations: 'store',
  receive_delivery: 'store',
  allow_over_receipt: 'store',
  post_usage: 'store',
  void_usage_record: 'store',
  open_count_session: 'store',
  commit_count: 'store',

  // T-130 correction: `suppliers` has no store_id — it is org-wide master data, same shape
  // as `customers` (ADR-008), which uses the org-scoped `manage_chart_of_accounts` for its
  // own creation. Declared 'store' before this table existed; nothing depended on that yet
  // (grep-verified: no caller anywhere). `approve_buyer` is untouched — that is T-131's own
  // schema decision to make, not assumed here.
  approve_supplier: 'org',
  create_supplier: 'org',
  create_customer: 'org',
  approve_buyer: 'store',
  // T-215. STORE-scoped, matching `approve_buyer` rather than `set_credit_limit`: a budget IS a
  // store's envelope, and a cap set org-wide would mean the same peso figure for a branch doing
  // 40 covers a day and one doing 400.
  manage_expense_budgets: 'store',
  // T-216. STORE-scoped for the same reason as the budget cap: a fixed bill belongs to a branch.
  // ⛔ It governs the TEMPLATE only. Posting the expense a template produces still needs
  // `approve_expense`, unchanged — automation must never become a way to pre-authorise spending.
  manage_recurring_expenses: 'store',
  set_credit_limit: 'org', // OPEN — Ian to confirm (CAPABILITY-MATRIX.md §Open 1)
  override_credit_limit: 'store',
  record_ap_payment: 'store',
  record_ar_collection: 'store',
  // ⭐ T-131. Admin-only, as v1 has it — stricter than voiding, because a write-off makes a
  // debt disappear rather than correcting a mistake.
  write_off_receivable: 'store',
  // ORG, not store: the conversion is one org-level event, and most of its steps belong to no
  // store at all. ⚠️ The per-store discipline is NOT lost — a per-store step demands a storeId
  // and writes one row per store, so a single tick still cannot hide a store nobody visited.
  run_cutover: 'org',
  // Logging a pending invoice moves no money — same bar as create_expense.
  // Org-wide master data — an item is one thing for the whole org, which is the entire
  // point of T-145 (v1's per-store items are why 187 names exist as separate records).
  manage_items: 'org',
  // ⭐ T-148. Org-scoped like the item master it governs.
  approve_item: 'org',
  record_supplier_invoice: 'store',
  verify_supplier_invoice: 'store',
  void_supplier_invoice: 'store',

  create_wholesale_order: 'store',
  dispatch_wholesale_order: 'store',

  view_financial_reports: 'store',
  view_trial_balance: 'org',
  view_daily_review: 'store',
  reverse_entry: 'store',
  close_period: 'org', // OPEN — Ian to confirm (§Open 2); manager also needs org-wide STORE scope, see authorize.ts
  // ORG, like close_period and for the same reason: a fiscal period is org-wide, so there is no
  // store whose scope could meaningfully narrow it. ⚠️ No `authorize.ts` extra condition — unlike
  // close_period, this is never granted to a manager in the baseline, so there is no store-scope
  // conflict to resolve.
  override_period_lock: 'org',
  // ORG, same reason as override_period_lock: the period being filled is org-wide.
  create_missing_period: 'org',
  // ORG, same reason as create_missing_period — the schedule and the month being caught up are
  // both org-wide facts, not scoped to any one store.
  book_missed_month: 'org',
  post_journal_entry: 'org',

  enrol_staff: 'store',
  manage_users: 'org',
  // ⛔ ORG-scoped, and it must be: a store-scoped capability needs a `storeId` that exists, and
  // the store this authorizes the creation of does not exist yet.
  manage_stores: 'org',
  grant_capability: 'org',
  manage_attendance: 'store',
  view_leave_document: 'store',
  set_pay_rate: 'store',
  run_payroll: 'store',
  // T-190. The rate tables are per org (each org confirms its own), not per store.
  manage_payroll_rates: 'org',
  // T-193. One payment can settle several stores, so the scope is the organization.
  remit_statutory: 'org',
  view_staff_signature: 'store',
  pair_pos_tablet: 'store',
  provision_clock_terminal: 'store',

  manage_store_settings: 'store',
  set_cash_policy: 'store',
  set_channel_payout: 'store',
  upload_settlement_files: 'store',
  edit_platform_store_code: 'store',
  edit_loan_repayment_amount: 'store',
  manage_business_rules: 'org',
  manage_ai_hub: 'org',
  use_ask_erp: 'org',
  manage_social_channels: 'org',
  reply_social_messages: 'store',
  manage_document_templates: 'org',
  issue_documents: 'store',
  view_documents: 'store',
  manage_price_lists: 'org',
  // T-401. The menu is org master data; a price is per store (position-grantable per store, T-318).
  view_menu: 'org',
  add_menu_item: 'org',
  pair_menu_dayparts: 'org',
  manage_menu: 'org',
  request_menu_item: 'store',
  set_menu_price: 'store',
  set_menu_depletion: 'org',
  switch_usage_source: 'store',
  // T-171. STORE-scoped, unlike price lists: an offering belongs to one commissary, a map to one
  // branch, and invariant 9 says a caller may only edit the side they hold.
  manage_commissary_offerings: 'store',
  manage_commissary_map: 'store',
  manage_fixed_assets: 'org',
  run_depreciation: 'org',
  // Org-scoped like their fixed-asset twins: a policy or a licence is bought by the business,
  // not by a till.
  manage_prepaid_items: 'org',
  run_amortisation: 'org',
  manage_chart_of_accounts: 'org',

  // T-176. STORE-scoped, same bar as post_usage/void_usage_record: a production run belongs to
  // one store's stock and its own fiscal period.
  post_production: 'store',
  edit_posted_production: 'store',
  void_production: 'store',
  // T-403. Recipes are org-wide master data, same scope as manage_items.
  manage_recipes: 'org',

  // T-178. Every order wastage carries a store_id and posts a store-scoped 1220/5300/1230 leg.
  record_order_wastage: 'store',
  resolve_order_wastage: 'store',
  charge_staff_for_wastage: 'store',
  reverse_auto_charge: 'store',

  // T-177. A map, a request and a pull all carry a store_id — a POS item means something
  // different at each branch, same bar as record_order_wastage.
  manage_pos_map: 'store',
  request_pos_map: 'store',
  decide_pos_map_request: 'store',
  finalize_pos_usage_pull: 'store',
  unlink_store_from_pos: 'org',
  verify_own_sales_day: 'org',
  view_activity_log: 'store',
  view_activity_log_restricted: 'org',
  verify_own_supplier_invoice: 'org',

  cross_org_access: 'platform',
  view_franchise_sales: 'platform',
  view_franchise_access_log: 'org',
  manage_licensee_agreements: 'org',
  run_legacy_replay: 'org',
  manage_customer_app: 'store', // T-727
  manage_diner_feedback: 'store', // T-731
  manage_vouchers: 'org', // T-729
  manage_loyalty: 'org', // T-734
  view_loyalty_members: 'org', // T-734
  adjust_loyalty_points: 'org', // T-734
  // T-502 S2: the item list is org-wide.
  approve_item_request: 'org',
  // T-779 (WO-15): shift checklists belong to a store.
  submit_checklist: 'store',
  review_checklist: 'store',
  manage_checklists: 'store',
  manage_online_ordering: 'store', // T-778
};

// -----------------------------------------------------------------------------------------
// T-337 — business-area grouping for the admin/access-defaults screen, presentation only.
// `authorize()` never reads it (U3), and it is not edited into CAPABILITY-MATRIX.md — an area is
// not an access decision, and that file's own parser test compares role cells, not areas.
//
// Same exhaustiveness mechanism as CAPABILITY_SCOPE above: `Record<Capability, CapabilityArea>`
// forces every one of the 96 to appear, and a bogus key fails the object literal's excess-property
// check — a capability cannot be invented here or left out. Keyed on all 96, not the 91 offerable
// to a position, so the guard needs no filter and a future capability cannot slip past it by being
// non-offerable (approve_item, close_period, post_journal_entry, cross_org_access and
// view_franchise_sales all carry a real area despite being excluded from the grid itself).
// -----------------------------------------------------------------------------------------

/** Display order on the admin/access-defaults screen. */
export const CAPABILITY_AREAS = [
  'sales',
  'expenses',
  'inventory',
  'production',
  'commissary',
  'suppliers',
  'customers',
  'staff',
  'books',
  'admin',
  'franchise',
] as const;
export type CapabilityArea = (typeof CAPABILITY_AREAS)[number];

export const CAPABILITY_AREA_LABEL: Readonly<Record<CapabilityArea, string>> = {
  sales: 'Sales & cash',
  expenses: 'Expenses',
  inventory: 'Inventory',
  production: 'Production & POS usage',
  commissary: 'Commissary orders',
  suppliers: 'Suppliers & receiving',
  customers: 'Customers & wholesale',
  staff: 'Staff, attendance & payroll',
  books: 'Books & reporting',
  admin: 'Administration & settings',
  franchise: 'Franchisor (super-admin)',
};

export const CAPABILITY_AREA: Readonly<Record<Capability, CapabilityArea>> = {
  record_sale: 'sales',
  submit_sales_day: 'sales',
  verify_sales_day: 'sales',
  void_sales_day: 'sales',
  record_statutory_discount: 'sales',
  void_statutory_discount: 'sales',
  approve_pos_correction: 'sales',
  request_pos_refill: 'sales',
  serve_pos_ticket: 'sales',
  confirm_pos_heads: 'sales',
  accept_remittance: 'sales',
  record_till_count: 'sales',
  record_salary_advance: 'staff',
  resolve_till_variance: 'sales',
  transfer_funds: 'sales',
  record_order_wastage: 'sales',
  resolve_order_wastage: 'sales',
  charge_staff_for_wastage: 'sales',
  reverse_auto_charge: 'sales',

  create_expense: 'expenses',
  edit_own_expense: 'expenses',
  edit_any_expense: 'expenses',
  void_expense: 'expenses',
  approve_expense: 'expenses',
  manage_expense_budgets: 'expenses',
  manage_recurring_expenses: 'expenses',

  record_stock_movement: 'inventory',
  adjust_inventory: 'inventory',
  record_wastage: 'inventory',
  charge_staff_for_discrepancy: 'inventory',
  transfer_stock: 'inventory',
  put_away_stock: 'inventory',
  void_transfer: 'inventory',
  manage_locations: 'inventory',
  post_usage: 'inventory',
  void_usage_record: 'inventory',
  open_count_session: 'inventory',
  commit_count: 'inventory',
  manage_items: 'inventory',
  approve_item: 'inventory',
  approve_item_request: 'inventory',

  post_production: 'production',
  edit_posted_production: 'production',
  void_production: 'production',
  manage_recipes: 'production', // T-403
  manage_pos_map: 'production',
  request_pos_map: 'production',
  decide_pos_map_request: 'production',
  finalize_pos_usage_pull: 'production',
  unlink_store_from_pos: 'sales',
  verify_own_sales_day: 'sales',
  view_activity_log: 'admin',
  view_activity_log_restricted: 'admin',
  verify_own_supplier_invoice: 'suppliers',

  confirm_receipt: 'commissary',
  resolve_trade_discrepancy: 'commissary',
  set_item_threshold: 'commissary',
  post_order_message: 'commissary',
  place_branch_order: 'commissary',
  fulfil_branch_order: 'commissary',
  dispatch_branch_order: 'commissary',
  manage_commissary_offerings: 'commissary',
  manage_commissary_map: 'commissary',

  record_supplier_return: 'suppliers',
  void_supplier_return: 'suppliers',
  apply_supplier_credit: 'suppliers',
  receive_delivery: 'suppliers',
  allow_over_receipt: 'suppliers',
  approve_supplier: 'suppliers',
  create_supplier: 'suppliers',
  create_customer: 'customers',
  record_ap_payment: 'suppliers',
  record_supplier_invoice: 'suppliers',
  verify_supplier_invoice: 'suppliers',
  void_supplier_invoice: 'suppliers',

  record_customer_return: 'customers',
  void_customer_return: 'customers',
  apply_customer_credit: 'customers',
  refund_customer: 'customers',
  approve_buyer: 'customers',
  set_credit_limit: 'customers',
  override_credit_limit: 'customers',
  record_ar_collection: 'customers',
  write_off_receivable: 'customers',
  create_wholesale_order: 'customers',
  dispatch_wholesale_order: 'customers',

  enrol_staff: 'staff',
  manage_attendance: 'staff',
  view_leave_document: 'staff',
  set_pay_rate: 'staff',
  run_payroll: 'staff',
  manage_payroll_rates: 'staff', // T-190
  remit_statutory: 'staff', // T-193
  view_staff_signature: 'staff',
  pair_pos_tablet: 'staff', // T-464
  provision_clock_terminal: 'staff',
  submit_checklist: 'staff', // T-779
  review_checklist: 'staff', // T-779
  manage_checklists: 'staff', // T-779
  manage_online_ordering: 'admin', // T-778

  run_cutover: 'books',
  view_financial_reports: 'books',
  view_trial_balance: 'books',
  view_daily_review: 'books', // T-717
  reverse_entry: 'books',
  close_period: 'books',
  override_period_lock: 'books',
  create_missing_period: 'books',
  book_missed_month: 'books',
  post_journal_entry: 'books',
  manage_fixed_assets: 'books',
  run_depreciation: 'books',
  manage_prepaid_items: 'books',
  run_amortisation: 'books',
  manage_chart_of_accounts: 'books',

  manage_users: 'admin',
  manage_stores: 'admin',
  grant_capability: 'admin',
  manage_store_settings: 'admin',
  set_cash_policy: 'admin',
  set_channel_payout: 'admin',
  // T-511 S2a: a statement upload is a sales-side task (the store's channel takings live under "sales"); the two edits are admin configuration.
  upload_settlement_files: 'sales',
  edit_platform_store_code: 'admin',
  edit_loan_repayment_amount: 'admin',
  manage_business_rules: 'admin',
  manage_ai_hub: 'admin', // T-640
  run_legacy_replay: 'admin', // T-725
  manage_customer_app: 'admin', // T-727
  manage_diner_feedback: 'sales', // T-731
  manage_vouchers: 'sales', // T-729
  manage_loyalty: 'customers', // T-734
  view_loyalty_members: 'customers', // T-734
  adjust_loyalty_points: 'customers', // T-734
  use_ask_erp: 'books', // T-641
  manage_social_channels: 'admin', // T-654
  reply_social_messages: 'customers', // T-654
  manage_document_templates: 'staff', // T-584
  issue_documents: 'staff', // T-584
  view_documents: 'staff', // T-584
  manage_price_lists: 'admin',
  view_menu: 'sales',
  add_menu_item: 'sales',
  pair_menu_dayparts: 'sales',
  manage_menu: 'sales',
  request_menu_item: 'sales',
  set_menu_price: 'sales',
  set_menu_depletion: 'sales',
  switch_usage_source: 'sales',

  cross_org_access: 'franchise',
  view_franchise_sales: 'franchise',
  view_franchise_access_log: 'franchise',
  manage_licensee_agreements: 'customers',
};

// -----------------------------------------------------------------------------------------
// The matrix itself — every capability × every role, an explicit true/false. No default;
// see this file's top comment for what "no default" means at the type level.
// -----------------------------------------------------------------------------------------

export const CAPABILITY_MATRIX: Readonly<Record<Capability, Readonly<Record<Role, boolean>>>> = {
  // ⚠️ T-318 (2026-09-14): the 21 `staff` cells below moved from automatic (role matrix) to
  // position-granted (person_grants materialised by a position default) — Ian's ruling to shrink
  // the staff baseline. See docs/decisions/CAPABILITY-MATRIX.md's per-row T-318 notes and
  // docs/tasks/318-position-decides-access.md. `manager`/`admin`/`super_admin` are untouched.
  record_sale: { super_admin: true, admin: true, manager: true, staff: false },
  submit_sales_day: { super_admin: true, admin: true, manager: true, staff: false },
  verify_sales_day: { super_admin: true, admin: true, manager: true, staff: false },
  void_sales_day: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ Recording is STAFF-open on purpose, and it is the only way this table gets filled. There is
  // no paper logbook and the till captures no identity (bible row 164), so a record can only be
  // created while the customer is still at the counter — and the person standing there is a
  // cashier, not a manager. ⛔ Gating this to managers would not make the register stricter; it
  // would make it EMPTY, because nothing downstream can reconstruct a name or an ID number later.
  record_statutory_discount: { super_admin: true, admin: true, manager: true, staff: false },
  // ⛔ Voiding is NOT, and the asymmetry is the control. The burden of proof in a BIR audit is on
  // the seller, so withdrawing a statutory record is a supervisory act - same shape as
  // void_sales_day directly above.
  void_statutory_discount: { super_admin: true, admin: true, manager: true, staff: false },
  // T-424, then DECIDED - Ian 2026-11-19 (ruling D2, T-601): every store manager may approve POS corrections and the end-of-day close, by ROLE. Store-scoped like the
  // other manager rights (a manager of another store is refused); staff and cashiers still need a grant at the store. Replaces T-424's "held by grant, manager false".
  approve_pos_correction: { super_admin: true, admin: true, manager: true, staff: false },
  // T-524 (docs/tasks/524-pos-v2-domain.md R2): the floor's three everyday acts. Manager and up by role; staff only by position grant (row 211).
  request_pos_refill: { super_admin: true, admin: true, manager: true, staff: false },
  serve_pos_ticket: { super_admin: true, admin: true, manager: true, staff: false },
  confirm_pos_heads: { super_admin: true, admin: true, manager: true, staff: false },
  accept_remittance: { super_admin: true, admin: true, manager: true, staff: false },
  record_till_count: { super_admin: true, admin: true, manager: true, staff: false },
  record_salary_advance: { super_admin: true, admin: true, manager: true, staff: false },
  resolve_till_variance: { super_admin: true, admin: true, manager: true, staff: false },
  // DECIDED — Ian 2026-08-26 (bible row 150): manager, deliberately NOT admin-only.
  // ⭐ Row 149 made OPENING an account admin-only, and the distinction between the two is
  // the point: adding an account changes what the books can record against, while moving
  // money between accounts that already exist is RECORDING something that happened. A
  // manager who may accept a remittance — the single largest transfer the business makes,
  // cashier to office — cannot coherently be barred from moving ₱500 between two drawers.
  transfer_funds: { super_admin: true, admin: true, manager: true, staff: false },

  create_expense: { super_admin: true, admin: true, manager: true, staff: false },
  edit_own_expense: { super_admin: true, admin: true, manager: true, staff: false },
  edit_any_expense: { super_admin: true, admin: true, manager: true, staff: false },
  void_expense: { super_admin: true, admin: true, manager: true, staff: false },
  approve_expense: { super_admin: true, admin: true, manager: true, staff: false },

  record_stock_movement: { super_admin: true, admin: true, manager: true, staff: false },
  adjust_inventory: { super_admin: true, admin: true, manager: true, staff: false },
  record_wastage: { super_admin: true, admin: true, manager: true, staff: false },
  charge_staff_for_discrepancy: { super_admin: true, admin: true, manager: true, staff: false },
  // T-167. Staff-open, same bar as record_stock_movement: a floor worker moves crates between
  // rooms without finding a manager first.
  transfer_stock: { super_admin: true, admin: true, manager: true, staff: false },
  // WO-23 (T-785, rows 620, 621): counting waiting goods into a room. Inventory Staff by position default; a cashier does not hold it.
  put_away_stock: { super_admin: true, admin: true, manager: true, staff: false },
  // ⛔ Voiding is supervisory, same asymmetry as void_expense / void_statutory_discount.
  void_transfer: { super_admin: true, admin: true, manager: true, staff: false },
  // T-170. Staff-open — a return is one act by one person when the goods physically leave, same
  // bar as record_stock_movement.
  record_supplier_return: { super_admin: true, admin: true, manager: true, staff: false },
  void_supplier_return: { super_admin: true, admin: true, manager: true, staff: false },
  // Same level as record_ap_payment, the capability the call it lives inside already requires —
  // spending a credit is at least as consequential as recording the payment itself.
  apply_supplier_credit: { super_admin: true, admin: true, manager: true, staff: false },

  // T-179. Staff-open — the AR mirror of record_supplier_return, same reasoning.
  record_customer_return: { super_admin: true, admin: true, manager: true, staff: false },
  void_customer_return: { super_admin: true, admin: true, manager: true, staff: false },
  // Same level as apply_supplier_credit — spending or paying out is a financial decision.
  apply_customer_credit: { super_admin: true, admin: true, manager: true, staff: false },
  refund_customer: { super_admin: true, admin: true, manager: true, staff: false },

  // ⭐ Staff too: a branch cook signs for the crates that arrive, and requiring a manager on site
  // to accept a delivery is the rule people work around by sharing a login. The two-sided store
  // check is the real control here, not the role.
  confirm_receipt: { super_admin: true, admin: true, manager: true, staff: false },
  // ⛔ Manager and up. Deciding that goods were lost, or charging a named person for them, is a
  // judgement with a posting behind it — the same class as `adjust_inventory`.
  resolve_trade_discrepancy: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ Staff too, per v1: the person who notices the shelf is empty is the person on the floor,
  // and making them find a manager is how thresholds stay unset (DEF-100's neighbour — an unset
  // threshold is invisible, so friction here has no counter-pressure).
  set_item_threshold: { super_admin: true, admin: true, manager: true, staff: false },
  post_order_message: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ T-172. Both SIDES of the order are staff-open, and the posting event is not. v1 gates none
  // of the order flow by role (only discrepancy resolution checks isManager); v2 keeps that for
  // the conversation — draft, submit, accept, pack, propose, answer — and holds the one act that
  // moves stock and posts to `1340` to the same bar as dispatch_wholesale_order.
  place_branch_order: { super_admin: true, admin: true, manager: true, staff: false },
  fulfil_branch_order: { super_admin: true, admin: true, manager: true, staff: false },
  dispatch_branch_order: { super_admin: true, admin: true, manager: true, staff: false },

  // DEF-135 (2026-09-03). The pattern across all four documents is the one this matrix already
  // uses everywhere else: RECORDING is floor work and staff-open; the act that moves stock, posts
  // to the ledger, or locks a room out is supervisory.
  // T-160: manager+, exactly v1's `isAdmin || isManager` gate on location CRUD.
  manage_locations: { super_admin: true, admin: true, manager: true, staff: false },
  // T-166: staff too — the person signing for the crates is a cook or a cashier (confirm_receipt's
  // reasoning). The photo CHECK and the shortage trigger are the controls, not the role.
  receive_delivery: { super_admin: true, admin: true, manager: true, staff: false },
  // ⛔ Over-receipt is a gated exception, never a silent cashier bypass (T-166 invariant 3).
  allow_over_receipt: { super_admin: true, admin: true, manager: true, staff: false },
  // T-168: a floor worker DRAFTS (record_stock_movement / record_wastage); a manager POSTS.
  post_usage: { super_admin: true, admin: true, manager: true, staff: false },
  void_usage_record: { super_admin: true, admin: true, manager: true, staff: false },
  // T-169: opening freezes the room for every writer; committing posts to 5400. Both supervisory.
  // Counting a line is record_stock_movement, staff-open.
  open_count_session: { super_admin: true, admin: true, manager: true, staff: false },
  commit_count: { super_admin: true, admin: true, manager: true, staff: false },

  approve_supplier: { super_admin: true, admin: true, manager: true, staff: false },
  create_supplier: { super_admin: true, admin: true, manager: true, staff: false },
  create_customer: { super_admin: true, admin: true, manager: true, staff: false },
  approve_buyer: { super_admin: true, admin: true, manager: true, staff: false },
  // DECIDED — Ian 2026-08-25 (bible row 121): manager too. A manager already approves the
  // buyer, and a FRANCHISE manager setting their own buyers' limits is risking their own
  // money. Still split from approve_buyer deliberately: approving someone and deciding how
  // much of your money they may owe are two decisions, not one.
  set_credit_limit: { super_admin: true, admin: true, manager: true, staff: false },
  // T-215. Same shape and same reasoning as `set_credit_limit`: a manager who runs a branch's
  // money sets that branch's caps. Staff false — a cap is a control ON spending, and the person
  // it constrains is not the person who sets it.
  manage_expense_budgets: { super_admin: true, admin: true, manager: true, staff: false },
  // T-216. Same shape as `manage_expense_budgets`: a manager who runs a branch's money decides
  // which of its bills recur. Staff false — setting up a standing payment is not a till act.
  manage_recurring_expenses: { super_admin: true, admin: true, manager: true, staff: false },
  override_credit_limit: { super_admin: true, admin: true, manager: true, staff: false },
  record_ap_payment: { super_admin: true, admin: true, manager: true, staff: false },
  record_ar_collection: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ Manager too — Ian, 2026-08-28, overriding v1's admin-only gate. v1 restricts write-off to
  // admins while voiding is manager-level; that asymmetry made sense when NOTHING else guarded the
  // action. Here the real control is identity, not rank: `writeOffCharge` refuses whoever recorded
  // the charge, so a write-off always takes two people whatever their role. Rank was the weaker of
  // the two controls and it is the one that made a receivable uncollectable-but-unclearable in a
  // store with no admin.
  write_off_receivable: { super_admin: true, admin: true, manager: true, staff: false },
  // T-134. Attestations are a manager's, for their own store. The purge and the opening entry
  // are admin-only in the domain layer on top of this - C2 and C5 are irreversible in practice.
  run_cutover: { super_admin: true, admin: true, manager: true, staff: false },
  // T-130. Logging a pending invoice is document capture, not money movement — same bar as
  // create_expense (staff too). Recording the actual EXPENSE against a verified invoice still
  // requires approve_expense (manager+) via createExpense+approveExpense together — no separate
  // capability needed there, since posting has always been the gate that matters.
  // T-145. Master data, same bar as approve_supplier: managers curate what the org buys.
  manage_items: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ T-148, Ian 2026-08-28: "superadmin only can add" an item; everyone else requests it.
  // ⛔ The ONLY capability in this matrix granted to super_admin alone, and deliberately: an item
  // is the identity every price, every supplier link and every future OCR match keys on, and a
  // duplicate identity is not a row to delete afterwards — it is a price history split in two.
  approve_item: { super_admin: true, admin: false, manager: false, staff: false },
  record_supplier_invoice: { super_admin: true, admin: true, manager: true, staff: false },
  // DECIDED — Ian 2026-08-27: "yes manager verifies receipts."
  verify_supplier_invoice: { super_admin: true, admin: true, manager: true, staff: false },
  void_supplier_invoice: { super_admin: true, admin: true, manager: true, staff: false },

  create_wholesale_order: { super_admin: true, admin: true, manager: true, staff: false },
  dispatch_wholesale_order: { super_admin: true, admin: true, manager: true, staff: false },

  view_financial_reports: { super_admin: true, admin: true, manager: true, staff: false },
  view_trial_balance: { super_admin: true, admin: true, manager: false, staff: false },
  // T-717 S1: the daily review. Admin by default; a store-scoped grant can give it to a manager for that store only.
  view_daily_review: { super_admin: true, admin: true, manager: false, staff: false },
  reverse_entry: { super_admin: true, admin: true, manager: true, staff: false },
  // DECIDED — Ian 2026-08-25 (bible row 123): grantable, but subject to store scope. `true`
  // here is the BASELINE decision (bible row 101: "admin and manager may close");
  // authorize.ts adds the org-wide-store-scope condition that resolves the conflict with
  // row 114's store scoping. See this file's top comment.
  close_period: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ DECIDED — Ian 2026-09-11 (bible row 193): admin and super_admin, nobody else. The narrowness
  // IS the safety argument that outweighed ADR-006's never-reopen reasoning, so widening this cell
  // reopens a ruled question. ⚠️ `manager: false` therefore also enrols it into
  // ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER, which is DERIVED as admin-yes/manager-no — Ian ruled on
  // 2026-09-12 that this is correct and intended (bible row 196), on the same reasoning the pin in
  // tests/unit/capability-matrix.test.ts already records: a hand-maintained carve-out in a derived
  // set is what drifts. An org with NO admin has nobody else who could ever authorise a late entry.
  override_period_lock: { super_admin: true, admin: true, manager: false, staff: false },
  // DECIDED — Ian 2026-09-25 (T-344 Q2). Same bar as override_period_lock: it changes closed
  // books, so it enrols in ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER (derived below) the same way.
  create_missing_period: { super_admin: true, admin: true, manager: false, staff: false },
  // DECIDED — Ian 2026-09-25 (T-345 / T-344 Q5). Same bar as create_missing_period: it changes what
  // counts as booked for a closed month, so it enrols in ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER
  // (derived below) the same way.
  book_missed_month: { super_admin: true, admin: true, manager: false, staff: false },
  // "Nobody posts by hand" — reserved for break-glass repair, logged. Admin does NOT hold
  // it: entries come from source documents, never a form, not even an admin's.
  post_journal_entry: { super_admin: true, admin: false, manager: false, staff: false },

  enrol_staff: { super_admin: true, admin: true, manager: true, staff: false },
  manage_users: { super_admin: true, admin: true, manager: false, staff: false },
  manage_stores: { super_admin: true, admin: true, manager: false, staff: false },
  grant_capability: { super_admin: true, admin: true, manager: false, staff: false },
  manage_attendance: { super_admin: true, admin: true, manager: true, staff: false },
  // T-436: payroll staff who must see the proof. Manager is false: a manager's right to a certificate is the request-level rule.
  view_leave_document: { super_admin: true, admin: true, manager: false, staff: false },
  set_pay_rate: { super_admin: true, admin: true, manager: false, staff: false },
  run_payroll: { super_admin: true, admin: true, manager: false, staff: false },
  // T-190: admin-only. A manager must not be able to move the table that sets every payslip's deductions.
  manage_payroll_rates: { super_admin: true, admin: true, manager: false, staff: false },
  // T-193: admin-only. A manager must not decide what the company pays an agency.
  remit_statutory: { super_admin: true, admin: true, manager: false, staff: false },
  // T-434 (bible row 353): manager DENIED - a signature is forgeable. Position-grantable (a payroll clerk); never implies run_payroll.
  view_staff_signature: { super_admin: true, admin: true, manager: false, staff: false },
  // T-464 (Ian, 2026-10-22): a manager of the store or an admin may pair and un-pair its POS tablet. Staff never.
  pair_pos_tablet: { super_admin: true, admin: true, manager: true, staff: false },
  // ⭐ ADMIN-ONLY (Ian, 2026-08-29, bible row 165). A provisioned terminal is the ONLY principal
  // allowed to read the credential mirror, so whoever may create one may read every enrolled
  // fingerprint template and card id at that store. Manager was v1's level; this is tighter.
  provision_clock_terminal: { super_admin: true, admin: true, manager: false, staff: false },

  manage_store_settings: { super_admin: true, admin: true, manager: true, staff: false },
  /**
   * ⛔ **Manager is FALSE, and that is the whole reason this is not `manage_store_settings`.**
   *
   * Ian, 2026-08-29: *"configure the peso ceiling for unremitted by store configurable by admin."*
   * The ceiling is the number a store's cash custody is MEASURED against, so whoever is measured
   * must not be able to move it. A manager who is late remitting could otherwise raise the ceiling
   * and the finding would vanish — the control silently deleting its own evidence.
   *
   * ⚠️ Ordinary store settings stay manager-editable (*"store settings tied to operation"* — Ian,
   * CAPABILITY-MATRIX row). This one is not an operating setting; it is a risk limit.
   */
  set_cash_policy: { super_admin: true, admin: true, manager: false, staff: false },
  /** T-350 (DEF-477). Ian, 2026-09-28: admin only. */
  set_channel_payout: { super_admin: true, admin: true, manager: false, staff: false },
  /** T-511 S2a (2026-11-03). A manager uploads their own store's Grab / Foodpanda statements; staff do not. */
  upload_settlement_files: { super_admin: true, admin: true, manager: true, staff: false },
  /** T-511 S2a. Admin only (precedent `set_channel_payout`): re-pointing a channel at another platform store code changes which store a file books to. */
  edit_platform_store_code: { super_admin: true, admin: true, manager: false, staff: false },
  /** T-511 S2a. Admin only: the figure the loan check compares a statement's deduction against. */
  edit_loan_repayment_amount: { super_admin: true, admin: true, manager: false, staff: false },
  /** T-512. Admin only: a business rule moves how platform money is checked, so whoever is checked must not move it. */
  manage_business_rules: { super_admin: true, admin: true, manager: false, staff: false },
  /** T-640 (Ian, 25 Nov 2026). Super admin ONLY: the AI hub holds provider keys and decides what the company spends on AI. Admin is deliberately false (like add_menu_item). */
  manage_ai_hub: { super_admin: true, admin: false, manager: false, staff: false },
  /** T-641 (Ian, 25 Nov 2026). Ask ERP. Admin and manager yes; staff no by default (the matrix keeps staff off; a position or person grant opens it). Holding it shows no figure: each tool is gated by its own capability. */
  use_ask_erp: { super_admin: true, admin: true, manager: true, staff: false },
  /** T-654 S1 (Ian, 28 Nov 2026). Connecting a page hands the system a page token and an app secret, so admin and super admin only. */
  manage_social_channels: { super_admin: true, admin: true, manager: false, staff: false },
  /** T-654 S1. Admin and manager (a manager only for their own stores); staff no by default, grantable. */
  reply_social_messages: { super_admin: true, admin: true, manager: true, staff: false },
  // T-584 (Ian, 15 Nov 2026, R2): admins write templates; admins AND store managers issue and read documents, a manager only for their own stores (store scope).
  manage_document_templates: { super_admin: true, admin: true, manager: false, staff: false },
  issue_documents: { super_admin: true, admin: true, manager: true, staff: false },
  view_documents: { super_admin: true, admin: true, manager: true, staff: false },
  manage_price_lists: { super_admin: true, admin: true, manager: false, staff: false },
  // T-401 (Ian, 2026-10-13). Items are centralised: only super admin ADDS an item or variant (and resolves requests).
  // Editing the rest of the menu stays admin. A manager prices their own store (store scope is what limits "own") and
  // may request an item. A depletion rule is a stock recipe: "only admin can edit recipe" (manager is a cross here).
  view_menu: { super_admin: true, admin: true, manager: true, staff: false },
  add_menu_item: { super_admin: true, admin: false, manager: false, staff: false },
  // T-510 (Ian, 5 Nov 2026): the pairing structure (offer <-> daypart, all-day <-> dayparted) is super admin only, like adding an item.
  pair_menu_dayparts: { super_admin: true, admin: false, manager: false, staff: false },
  manage_menu: { super_admin: true, admin: true, manager: false, staff: false },
  request_menu_item: { super_admin: true, admin: true, manager: true, staff: false },
  set_menu_price: { super_admin: true, admin: true, manager: true, staff: false },
  set_menu_depletion: { super_admin: true, admin: true, manager: false, staff: false },
  switch_usage_source: { super_admin: true, admin: true, manager: false, staff: false },
  // T-171. Manager+, same bar as manage_items: a store manager curates what their commissary
  // offers and what their branch receives it as. ⚠️ NOT admin-only like price lists — a map row
  // is operational setup ("which of my items is this"), not a commercial price decision.
  manage_commissary_offerings: { super_admin: true, admin: true, manager: true, staff: false },
  manage_commissary_map: { super_admin: true, admin: true, manager: true, staff: false },
  manage_fixed_assets: { super_admin: true, admin: true, manager: false, staff: false },
  run_depreciation: { super_admin: true, admin: true, manager: false, staff: false },
  // ⭐ Mirrors manage_fixed_assets / run_depreciation exactly, and is SEPARATE from them on
  // purpose: someone trusted with the asset register is not automatically trusted with the
  // insurance policies and licences, and a reviewer asking "who may write off a prepaid?"
  // should find a row rather than infer one.
  //
  // ⚠️ Both are admin-yes/manager-no, so they enrol themselves into
  // ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER — that set is DERIVED, so nobody has to remember.
  manage_prepaid_items: { super_admin: true, admin: true, manager: false, staff: false },
  run_amortisation: { super_admin: true, admin: true, manager: false, staff: false },
  manage_chart_of_accounts: { super_admin: true, admin: true, manager: false, staff: false },

  // T-176. Manager+, all three — posting, editing a posted record, and voiding all move stock
  // and the books; same asymmetry as post_usage/void_usage_record (staff drafts, manager posts).
  post_production: { super_admin: true, admin: true, manager: true, staff: false },
  edit_posted_production: { super_admin: true, admin: true, manager: true, staff: false },
  void_production: { super_admin: true, admin: true, manager: true, staff: false },
  // T-403 (Ian, 2026-10-13): only admin edits a recipe; managers keep posting/voiding.
  manage_recipes: { super_admin: true, admin: true, manager: false, staff: false },

  // T-178. Recording is staff-open — frictionless, or it goes unrecorded, same bar as
  // record_wastage/record_statutory_discount. Resolving and charging are supervisory: a
  // disposition is a judgement with a posting behind it, and charge_staff_for_wastage is a
  // SECOND, stricter gate on top of resolve_order_wastage — same asymmetry as
  // resolve_trade_discrepancy/charge_staff_for_discrepancy. Reversing an auto-charge is
  // supervisory too, same bar as reverse_entry.
  record_order_wastage: { super_admin: true, admin: true, manager: true, staff: false },
  resolve_order_wastage: { super_admin: true, admin: true, manager: true, staff: false },
  charge_staff_for_wastage: { super_admin: true, admin: true, manager: true, staff: false },
  reverse_auto_charge: { super_admin: true, admin: true, manager: true, staff: false },

  // T-177. Mapping is manager+ curation, same bar as manage_locations/manage_items. Requesting an
  // unmappable item is staff-open, same bar as record_stock_movement — the person who hits it is
  // the person who knows. Deciding a request and finalizing a pull are both supervisory: the
  // former is a judgement call, the latter is the step that writes real usage records and posts.
  // T-403: manage_pos_map narrowed to admin-only (manager ✗); request/decide unchanged.
  manage_pos_map: { super_admin: true, admin: true, manager: false, staff: false },
  request_pos_map: { super_admin: true, admin: true, manager: true, staff: false },
  decide_pos_map_request: { super_admin: true, admin: true, manager: true, staff: false },
  finalize_pos_usage_pull: { super_admin: true, admin: true, manager: true, staff: false },
  unlink_store_from_pos: { super_admin: true, admin: false, manager: false, staff: false },
  verify_own_sales_day: { super_admin: true, admin: false, manager: false, staff: false },
  view_activity_log: { super_admin: true, admin: true, manager: true, staff: false },
  view_activity_log_restricted: { super_admin: true, admin: true, manager: false, staff: false },
  // T-475 S3. Ian 2026-10-24 (Q3=A): admin and super admin BY ROLE only - see ROLE_ONLY_CAPABILITIES. Matrix-held, so no backfill.
  verify_own_supplier_invoice: { super_admin: true, admin: true, manager: false, staff: false },

  cross_org_access: { super_admin: true, admin: false, manager: false, staff: false },
  view_franchise_sales: { super_admin: true, admin: false, manager: false, staff: false },
  // T-398 S6 (QO-3): admin, manager and super admin BY ROLE only - see ROLE_ONLY_CAPABILITIES. Matrix-held, so no backfill.
  view_franchise_access_log: { super_admin: true, admin: true, manager: true, staff: false },
  // T-693: the licensee rate screen and the monthly fee draft. Matrix-held, so no backfill; the database re-checks the role or grant inside licence_fee_days.
  manage_licensee_agreements: { super_admin: true, admin: true, manager: false, staff: false },
  // T-725: the v1 replay and its wipe. Matrix-held, so no backfill; the page and every domain entry gate on it.
  run_legacy_replay: { super_admin: true, admin: true, manager: false, staff: false },
  // T-727: the diner app's store switch, banners and table codes. Admin yes, manager no (an area manager is given it by position, Access defaults).
  manage_customer_app: { super_admin: true, admin: true, manager: false, staff: false },
  // T-731: the POS feedback alerts. The manager on the floor is who they are for.
  manage_diner_feedback: { super_admin: true, admin: true, manager: true, staff: false },
  // T-729: issue, cancel and report vouchers. Owner (super admin) only, like manage_ai_hub: matrix-held, so the OWNER BACKFILL in migration 0327 gives existing owners the grant.
  manage_vouchers: { super_admin: true, admin: false, manager: false, staff: false },
  // T-734: the loyalty programme. Rewards, earn rate and switches: admin yes. Members in full: admin yes. Adjusting points by hand: the owner only (super-admin-only, so migration 0335 backfills existing owners, B0335).
  manage_loyalty: { super_admin: true, admin: true, manager: false, staff: false },
  view_loyalty_members: { super_admin: true, admin: true, manager: false, staff: false },
  adjust_loyalty_points: { super_admin: true, admin: false, manager: false, staff: false },
  // T-502 S2 (R2, R3; Ian 31 Oct, 2A): any admin decides an item request. ROLE ONLY - the matrix is the only way to hold it, so it is never in the adminless-manager fallback.
  approve_item_request: { super_admin: true, admin: true, manager: false, staff: false },
  // T-779 (WO-15): shift checklists. Staff get submit_checklist by position default (0361 B0361).
  submit_checklist: { super_admin: true, admin: true, manager: true, staff: false },
  review_checklist: { super_admin: true, admin: true, manager: true, staff: false },
  manage_checklists: { super_admin: true, admin: true, manager: true, staff: false },
  // T-778 WO-6: the online shop's hours, fees and limits. The wallet fields additionally need `manage_chart_of_accounts`.
  manage_online_ordering: { super_admin: true, admin: true, manager: true, staff: false },
};

/** `close_period` is the one capability with an extra, data-dependent condition beyond the
 * matrix (see this file's top comment). Exported as a named set, rather than a magic
 * string literal inside `authorize()`, so a second conditional capability (should one ever
 * exist) has one obvious place to be added and one obvious place tests look for it. */
export const CONDITIONAL_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>(['close_period']);

/**
 * T-475 S3 (Ian Q3=A) - capabilities held BY ROLE ONLY: the matrix is the sole way to hold one. A `person_grants` row naming
 * it (any source: grant, owner, elevation, position) confers nothing, and no screen offers it as a grant or a position default.
 * ONE declarative set: `authorize()` / `can()` (one `decide`), `heldCapabilities()`, the grant picker
 * (`grantableCapabilitiesFor`), the position-default offer list and `ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER` all consult it
 * through `grantsConfer()`; none string-compares a capability name. `verify_own_supplier_invoice` is the first member.
 */
export const ROLE_ONLY_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>(['verify_own_supplier_invoice', 'view_franchise_access_log', 'approve_item_request', 'manage_licensee_agreements', 'run_legacy_replay']);

/** May a person-level grant confer `capability`? False for a role-only capability. */
export function grantsConfer(capability: Capability): boolean {
  return !ROLE_ONLY_CAPABILITIES.has(capability);
}

/**
 * The elevated-grant set for the grant-time fallback (bible rows 115-116,
 * CAPABILITY-MATRIX.md §B/§B.1): "creating a manager in an org with no admin applies the
 * elevated grants then, as real rows." Derived, not hand-listed — it is exactly the
 * capabilities `admin` holds that `manager` does not, computed from the matrix above so
 * the two can never silently drift apart. (`post_journal_entry`, `cross_org_access` and
 * `view_franchise_sales` are excluded automatically: admin itself lacks all three, so the
 * delta is empty for them — a manager standing in for a MISSING admin still cannot post by
 * hand or reach another org.)
 */
export const ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER: readonly Capability[] = CAPABILITIES.filter(
  // T-475 S3 (Ian Q4=A): a stand-in manager never receives a role-only capability - it is subtracted explicitly.
  (c) => CAPABILITY_MATRIX[c].admin && !CAPABILITY_MATRIX[c].manager && !ROLE_ONLY_CAPABILITIES.has(c),
);

/**
 * ⭐ **Exactly the capabilities `super_admin` holds that `admin` does not — DERIVED, never
 * listed.** Today it is six: `approve_item`, `post_journal_entry`, `cross_org_access`, `unlink_store_from_pos` (T-382, backfilled by 0187),
 * `verify_own_sales_day` (T-385, backfilled by 0188), `view_franchise_sales`.
 *
 * Same discipline and same reason as `ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER` above: computed from
 * the matrix so the two can never silently drift apart. Its sibling — that one is the delta
 * `admin` has over `manager`; this one is the delta `super_admin` has over `admin`.
 *
 * ## What depends on it
 *
 * T-232 §2.2. The first person of an organization cannot hold two role rows —
 * `person_roles_active_person_org_unique` allows at most one active role per (person, org) — so
 * `createFirstAdmin` gives them the `admin` role **plus these capabilities as explicit
 * `person_grants` rows**. Because no capability is `admin: true, super_admin: false`, that is an
 * exact equivalence rather than a downgrade, and `assignRoleAsActor` accepts it in place of the
 * `super_admin` role literal.
 *
 * ⛔ **One definition, imported everywhere — `packages/domain` must never re-derive it.** If the
 * set `createFirstAdmin` GRANTS ever stopped matching the set `assignRoleAsActor` DEMANDS, the
 * organisation's first admin would quietly lose the ability to appoint a second one, with no error
 * raised anywhere.
 *
 * ⚠️ **The grants are MATERIALISED once, at creation.** The set is always current; the rows are
 * not. Adding a fifth member leaves every existing owner silently without it, and removing one
 * leaves a stale grant — a live authority nobody decided to give. So a change here is a data
 * migration, not an edit: write the backfill (and the revocation) for existing `person_grants`
 * first. `packages/auth/tests/super-admin-capability-set.test.ts` pins the set so that day arrives
 * as a failing test with those instructions attached.
 *
 * ⭐ It lives HERE rather than in `roles.ts` for a measured reason: `roles.ts` imports
 * `@shareat/db`, so a test that only wanted this constant paid ~2 s of schema import to read it.
 * This file imports nothing at all.
 */
export const SUPER_ADMIN_ONLY_CAPABILITIES: readonly Capability[] = CAPABILITIES.filter(
  (c) => CAPABILITY_MATRIX[c].super_admin && !CAPABILITY_MATRIX[c].admin,
);

// -----------------------------------------------------------------------------------------
// T-343 S2 — presentation labels, imported by nothing (this file imports nothing at all,
// unchanged). PRESENTATION ONLY, same posture as `CAPABILITY_AREA_LABEL` above (T-337 U3):
// `authorize()` never reads these — see `packages/auth/tests/errors-leaf.test.ts` and T-343's own
// census (`t343-authorize-census.test.ts`), which fails if `authorize.ts` ever compares a role or
// capability against a LABEL instead of the key. Exhaustive `Record`s, the same mechanism as
// `CAPABILITY_MATRIX`/`CAPABILITY_AREA`: a role or capability with no label fails to compile.
// -----------------------------------------------------------------------------------------

/** `Your role (${ROLE_LABEL[role]}) …` — `refusal-text.ts`'s `roleMayNot`. */
export const ROLE_LABEL: Readonly<Record<Role, string>> = {
  super_admin: 'Super admin',
  admin: 'Admin',
  manager: 'Manager',
  staff: 'Staff',
};

/**
 * Lower-case, bare-infinitive phrases completing "you can't …" — drafted from
 * `docs/decisions/CAPABILITY-MATRIX.md`'s Notes column, one per capability, all 96. No `_`, no
 * capability name quoted back at the reader (T1). The rule is that each label reads as a plain-
 * English phrase completing "you can't …" — where the key itself is already plain English, the
 * label may match it word for word (`record_wastage` → 'record wastage' is not a defect); the
 * point is readability, not novelty for its own sake.
 */
export const CAPABILITY_LABEL: Readonly<Record<Capability, string>> = {
  record_sale: 'record a sale',
  submit_sales_day: 'submit a sales day',
  verify_sales_day: 'verify a sales day',
  void_sales_day: 'void a sales day',
  record_statutory_discount: 'record a statutory discount',
  void_statutory_discount: 'void a statutory discount',
  approve_pos_correction: 'approve a POS refund or correction',
  request_pos_refill: 'ask the kitchen for a refill',
  serve_pos_ticket: 'mark a kitchen ticket served',
  confirm_pos_heads: "confirm a table's head count",
  accept_remittance: 'accept a remittance',
  record_till_count: 'record a till count',
  record_salary_advance: 'hand a colleague a salary advance',
  resolve_till_variance: 'resolve a till variance',
  transfer_funds: 'transfer funds between accounts',
  create_expense: 'record an expense',
  edit_own_expense: 'edit your own expense',
  edit_any_expense: 'edit or delete an expense that is not yours, or past its window',
  void_expense: 'void an expense',
  approve_expense: 'approve an expense',
  record_stock_movement: 'record a stock movement',
  adjust_inventory: 'adjust inventory',
  record_wastage: 'record wastage',
  charge_staff_for_discrepancy: 'charge a staff member for a discrepancy',
  transfer_stock: 'move stock between rooms in one store',
  put_away_stock: 'put goods in a room',
  void_transfer: 'void a stock transfer',
  record_supplier_return: 'record a supplier return',
  void_supplier_return: 'void a supplier return',
  apply_supplier_credit: 'apply a supplier credit',
  record_customer_return: 'record a customer return',
  void_customer_return: 'void a customer return',
  apply_customer_credit: 'apply a customer credit',
  refund_customer: 'refund a customer',
  confirm_receipt: 'confirm receipt of a commissary order',
  resolve_trade_discrepancy: 'resolve a commissary trade discrepancy',
  set_item_threshold: 'set a low-stock threshold',
  post_order_message: 'post a message on a commissary order',
  place_branch_order: 'place a branch order',
  fulfil_branch_order: 'fulfil a branch order',
  dispatch_branch_order: 'dispatch a branch order',
  manage_locations: "manage a store's rooms",
  receive_delivery: 'receive a delivery',
  allow_over_receipt: 'receive more than was ordered',
  post_usage: 'post a usage record',
  void_usage_record: 'void a usage record',
  open_count_session: 'open a count session',
  commit_count: 'commit or cancel a stock count',
  approve_supplier: 'approve a supplier',
  create_supplier: 'add a supplier',
  create_customer: 'add a customer',
  approve_buyer: 'approve a buyer',
  set_credit_limit: 'set a credit limit',
  manage_expense_budgets: 'manage expense budgets',
  manage_recurring_expenses: 'manage recurring expense templates',
  override_credit_limit: 'override a credit limit',
  record_ap_payment: 'record a supplier payment',
  record_ar_collection: 'record a payment from a customer',
  write_off_receivable: 'write off a receivable',
  run_cutover: 'enter opening balances',
  manage_items: 'manage the organisation-wide item list',
  approve_item: 'approve a new item',
  approve_item_request: 'approve or reject a request for a new item',
  record_supplier_invoice: 'record a supplier invoice',
  verify_supplier_invoice: 'verify a supplier invoice',
  void_supplier_invoice: 'void a supplier invoice',
  create_wholesale_order: 'create a wholesale order',
  dispatch_wholesale_order: 'dispatch a wholesale order',
  view_financial_reports: 'view financial reports',
  view_trial_balance: 'view the trial balance',
  view_daily_review: 'read the daily review of flagged records',
  reverse_entry: 'reverse a journal entry',
  close_period: 'close an accounting period',
  override_period_lock: 'post into a closed period',
  create_missing_period: 'create a month missing from closed books',
  book_missed_month: "book a missed month's depreciation or amortisation",
  post_journal_entry: 'post a journal entry directly',
  enrol_staff: 'enrol a staff member',
  manage_users: 'appoint managers and admins',
  manage_stores: 'open or close a store',
  grant_capability: 'give someone extra permissions',
  manage_attendance: 'manage attendance',
  view_leave_document: "open a leave request's medical certificate",
  set_pay_rate: 'set a pay rate',
  run_payroll: 'run payroll',
  manage_payroll_rates: 'add or confirm the SSS, PhilHealth, Pag-IBIG and tax tables',
  remit_statutory: 'record a payment to SSS, PhilHealth, Pag-IBIG or BIR',
  view_staff_signature: "see a staff member's signature",
  pair_pos_tablet: "pair or un-pair a store's POS tablet",
  provision_clock_terminal: 'set up a clock-in tablet',
  manage_store_settings: 'manage store settings',
  set_cash_policy: "set a store's cash policy",
  set_channel_payout: "change where a sales channel's payouts bank",
  upload_settlement_files: 'upload a Grab or Foodpanda settlement statement',
  edit_platform_store_code: "change a sales channel's Grab or Foodpanda store code",
  edit_loan_repayment_amount: "change a loan's expected daily repayment",
  manage_business_rules: 'change business rules such as settlement tolerances and tax rates',
  manage_ai_hub: 'manage the AI hub: provider keys, models, spending caps and switches',
  use_ask_erp: 'ask the AI helper (Ask ERP) a question',
  manage_social_channels: 'connect and pause the Facebook pages the inbox answers for',
  reply_social_messages: 'read and answer customer Messenger messages for a store',
  manage_document_templates: 'write and retire the wording of HR documents',
  issue_documents: 'issue, revise and void HR documents for staff',
  view_documents: 'read issued HR documents and print them',
  manage_price_lists: 'manage price lists',
  view_menu: 'view the menu and its prices',
  add_menu_item: 'add items and variants to the menu',
  pair_menu_dayparts: 'tie a menu price to a time of day, or change which prices belong together',
  manage_menu: 'edit the menu',
  request_menu_item: 'ask for a new menu item',
  set_menu_price: 'set menu prices',
  set_menu_depletion: 'set what a menu item uses from stock',
  switch_usage_source: "switch where a store's stock usage comes from",
  manage_commissary_offerings: 'choose what the commissary offers',
  manage_commissary_map: 'match commissary items to stock items',
  manage_fixed_assets: 'manage fixed assets',
  run_depreciation: 'run depreciation',
  manage_prepaid_items: 'manage prepaid items',
  run_amortisation: 'run amortisation',
  manage_chart_of_accounts: 'manage the chart of accounts',
  post_production: 'post a production run',
  edit_posted_production: 'edit a posted production run',
  void_production: 'void a production run',
  manage_recipes: 'create or change a recipe',
  record_order_wastage: 'record order wastage',
  resolve_order_wastage: 'decide who pays for a wasted order',
  charge_staff_for_wastage: 'charge a staff member for wastage',
  reverse_auto_charge: 'reverse an automatic wastage charge',
  manage_pos_map: 'match POS products to stock items',
  request_pos_map: 'request a POS item mapping',
  decide_pos_map_request: 'decide a POS mapping request',
  finalize_pos_usage_pull: "finalise the day's POS usage figures",
  unlink_store_from_pos: 'unlink a store from POS',
  verify_own_sales_day: 'verify a sales day you submitted yourself',
  view_activity_log: "view the activity log of your store",
  view_activity_log_restricted: 'view the whole activity log, including grants, exports and denials',
  verify_own_supplier_invoice: 'verify a supplier invoice you logged yourself',
  cross_org_access: 'access another organisation (break-glass)',
  view_franchise_sales: 'view franchise sales and stock levels',
  view_franchise_access_log: 'view who looked at your franchise data',
  manage_licensee_agreements: 'set a licensee percentage and prepare its monthly fee',
  run_legacy_replay: 'replay the old system into v2, check the match and wipe it',
  manage_customer_app: "run a store's customer app: switch, banners and table codes",
  manage_diner_feedback: "see a store's low-star diner feedback alerts on the POS and acknowledge them",
  manage_vouchers: 'issue, cancel and report one-time promo and complaint vouchers',
  manage_loyalty: 'run the loyalty programme: rewards, earn rate and store switches',
  view_loyalty_members: 'see loyalty members and their points history',
  adjust_loyalty_points: 'add or take off a member\'s loyalty points by hand',
  submit_checklist: 'submit a shift checklist',
  review_checklist: 'review and accept shift checklists',
  manage_checklists: 'manage shift checklist templates',
  manage_online_ordering: "change a store's online ordering settings",
};

function humanise(value: string): string {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * T-343 S6a — the capitalised form of `CAPABILITY_LABEL`, for lists and banners (S6 design
 * rule 2). An unrecognised name (never a real `Capability`) humanises instead of throwing, the
 * same totality rule as the label lookups beside every other enum.
 */
export function capabilityTitle(name: string): string {
  if (Object.hasOwn(CAPABILITY_LABEL, name)) {
    const label = CAPABILITY_LABEL[name as Capability];
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return humanise(name);
}
