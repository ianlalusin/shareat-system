/**
 * Trigger firing-mode registry — T-354 / DEF-487, bible §13 row 241,
 * `docs/tasks/354-def-487-immutability-triggers-always.md`.
 *
 * Same mechanism as `rls/registry.ts` and `cutover/classification.ts`: one file is the source of
 * truth for every non-internal trigger in `public`, and a live guard (the T-legs in
 * `packages/db/tests/integration/t354-immutability-triggers-always.test.ts`) fails the build when a
 * trigger exists that is not classified here, or when its live `tgenabled` disagrees with its
 * class. The next trigger a lane adds must be classified the day it lands.
 *
 * **The classification test (R1), verbatim:** does the trigger's only job refuse a REWRITE or
 * ERASE of a row that is already history (posted, frozen, committed, resolved, voided, or
 * append-only)? And does it decide only from that row's OLD/NEW (plus, for `journal_lines`, its
 * parent entry's status) — never a GUC, never another row's CURRENT (mutable) state? If both are
 * yes, it is a `history_guard` and its mode is `'always'` (`ALTER TABLE ... ENABLE ALWAYS TRIGGER
 * ...`, migration 0168) — it must keep firing under `session_replication_role = 'replica'`, the
 * mode logical-replication apply workers use and the usual hand-rolled-bulk-load trick ("turn off
 * triggers"). Every other trigger stays `origin` (`'O'`, plain — Postgres's default), split into:
 *   - `derivation` — computes a value FROM the row itself or enqueues a side effect (a Firestore
 *     mirror write, a foundation-account seed, an opening-date propagation). A replay or restore
 *     must NOT re-run these: the restored row already carries the derived value, and recomputing it
 *     later could differ, or a side effect could fire a second time.
 *   - `validator` — checks new data against ANOTHER row's CURRENT (mutable) state or the clock (a
 *     period's open/closed status, an account's archived flag, a balance, a single-active-session
 *     invariant). Reloading a genuine historic row after its period closed, or after an account was
 *     archived, would fail these — so they must stay silent on replay, and stay origin.
 *
 * `mode === 'always'` if and only if `kind === 'history_guard'` — enforced by the T1 leg, not
 * merely documented here.
 */

export type TriggerMode = 'always' | 'origin';

export interface TriggerEntry {
  readonly table: string;
  readonly mode: TriggerMode;
  readonly kind: 'history_guard' | 'derivation' | 'validator';
  readonly reason: string;
}

export const TRIGGER_REGISTRY: Readonly<Record<string, TriggerEntry>> = {
  // ---------------------------------------------------------------------------------------------
  // ALWAYS (36 after T-398 S6, 35 after T-475 S3, 34 after T-455 S1, was 31) — history guards. R1's own table, in R1's own order, plus later additions.
  // ---------------------------------------------------------------------------------------------
  journal_entries_posted_immutable: {
    table: 'journal_entries',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A posted or reversed entry cannot be rewritten or erased (0003; reversed frozen by 0219, T-492 S2). Decides only from OLD.status.',
  },
  journal_lines_posted_immutable: {
    table: 'journal_lines',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A line on a posted entry cannot be inserted, updated or deleted (0003, INSERT leg added ' +
      '0004/DEF-031). Decides only from its parent entry\'s status.',
  },
  loyalty_ledger_append_only_trg: {
    table: 'loyalty_ledger',
    mode: 'always',
    kind: 'history_guard',
    reason: 'The loyalty points ledger is append-only (0335, T-734): an UPDATE or DELETE is refused, a correction is a new opposite row. Decides only from TG_OP.',
  },
  stock_movements_append_only_trg: {
    table: 'stock_movements',
    mode: 'always',
    kind: 'history_guard',
    reason: 'The stock ledger is append-only (0063). Decides only from TG_OP.',
  },
  stock_usage_posted_immutable_trg: {
    table: 'stock_usage_records',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A posted usage record cannot be rewritten (0067). Decides only from OLD.status.',
  },
  stock_usage_void_terminal_trg: {
    table: 'stock_usage_records',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A voided usage record is terminal (0067). Decides only from OLD.status.',
  },
  count_sessions_commit_once_trg: {
    table: 'count_sessions',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A committed count session cannot be recommitted or rewritten (0068). Decides only from OLD.status.',
  },
  trade_discrepancies_defer_once_trg: {
    table: 'trade_discrepancies',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A discrepancy can be deferred only once (0071). Decides only from OLD/NEW on the same row.',
  },
  trade_discrepancies_resolution_terminal_trg: {
    table: 'trade_discrepancies',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A resolved discrepancy is terminal (0071). Decides only from OLD.status.',
  },
  trade_discrepancies_direction_fixed_trg: {
    table: 'trade_discrepancies',
    mode: 'always',
    kind: 'history_guard',
    reason: "A discrepancy's direction (short/over) is fixed once the receipt raises it (0179, T-372 S6b). Decides only from OLD/NEW on the same row.",
  },
  trade_order_messages_append_only_trg: {
    table: 'trade_order_messages',
    mode: 'always',
    kind: 'history_guard',
    reason: 'The order message thread is append-only (0072). Decides only from TG_OP.',
  },
  store_attendance_config_immutable: {
    table: 'store_attendance_config',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A superseded config row cannot be rewritten — a new row supersedes it instead (0081). ' +
      'Decides only from OLD.superseded_at.',
  },
  attendance_punches_append_only: {
    table: 'attendance_punches',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A punch is append-only; a correction is a new punch (0082). Decides only from TG_OP.',
  },
  attendance_days_frozen_immutable: {
    table: 'attendance_days',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A frozen attendance day cannot be rewritten (0083). Decides only from OLD.frozen_at — the ' +
      'payroll unfreeze path (0106) clears that same column at the origin, so a legitimate replay ' +
      'sees the unfrozen row already and passes.',
  },
  attendance_adjustments_append_only: {
    table: 'attendance_adjustments',
    mode: 'always',
    kind: 'history_guard',
    reason: 'An adjustment is append-only (0084). Decides only from TG_OP.',
  },
  etl_source_documents_immutable: {
    table: 'etl_source_documents',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A captured source document cannot be rewritten or erased (0009). Decides only from TG_OP.',
  },
  fiscal_periods_fill_immutable_trg: {
    table: 'fiscal_periods',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A closed period\'s fill-audit columns cannot be rewritten (0160). Decides only from OLD/NEW ' +
      'on the same row.',
  },
  // T-375 S1 (0183): immutability triggers, ENABLE ALWAYS so replica mode cannot switch them off.
  pos_v1_day_feeds_append_only: {
    table: 'pos_v1_day_feeds',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A stored POS response is never updated or deleted (0183). Decides only from TG_OP.',
  },
  sales_day_pos_corrections_append_only: {
    table: 'sales_day_pos_corrections',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A POS correction row is never updated or deleted (0183). Decides only from TG_OP.',
  },
  // T-511 S6b (the platform-corrections migration): a platform sales correction is never edited or deleted (ALWAYS 40 -> 41).
  sales_day_platform_corrections_append_only: {
    table: 'sales_day_platform_corrections',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A platform sales correction row is never updated or deleted; a wrong one is corrected by a new row (the platform-corrections migration, T-511 S6b). Decides only from TG_OP.',
  },
  // T-511 S6c (migration 0244): a period charge and a settlement-charge link are never edited or deleted (ALWAYS 41 -> 43).
  channel_period_charges_append_only: {
    table: 'channel_period_charges',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A posted platform period charge is never updated or deleted; a wrong one is reversed by hand in the books (0244, T-511 S6c). Decides only from TG_OP.',
  },
  channel_settlement_charge_links_append_only: {
    table: 'channel_settlement_charge_links',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A settlement-charge link is never updated or deleted; a void of the settlement leaves it as history and it stops counting through the parent status (0244, T-511 S6c). Decides only from TG_OP.',
  },
  missed_month_adjustments_no_update_trg: {
    table: 'missed_month_adjustments',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A booked catch-up adjustment cannot be updated (0161). Decides only from TG_OP.',
  },
  missed_month_adjustments_no_direct_delete_trg: {
    table: 'missed_month_adjustments',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A catch-up adjustment cannot be deleted directly — only the FK cascade from its journal ' +
      'entry may remove it (0161). Decides only from `pg_trigger_depth() > 1`, which is unaffected ' +
      'by firing mode: the cascade fires inside the same trigger-nesting the check reads.',
  },
  audit_log_append_only: {
    table: 'audit_log',
    mode: 'always',
    kind: 'history_guard',
    reason: 'The audit log is append-only (0167). Decides only from TG_OP. The auditor\'s own repro (DEF-487). ' +
      'T-402 (0197): the table is partitioned; the trigger is on the parent AND on every partition, ENABLE ALWAYS on each (R6).',
  },
  pay_rates_append_only: {
    table: 'pay_rates',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A pay rate is never changed or removed; a wrong rate is superseded by a new row (0221, T-498 S1, DEF-799). Decides only from TG_OP.',
  },
  business_rule_values_append_only: {
    table: 'business_rule_values',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A business rule row is never changed or removed; a change is a newer row with its own date and reason (0239, T-512). Decides only from TG_OP.',
  },
  document_template_versions_append_only: {
    table: 'document_template_versions',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A template version is never changed or removed; a change is a new version (0259, T-584). Decides only from TG_OP.',
  },
  issued_document_versions_append_only: {
    table: 'issued_document_versions',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A version of an issued document is never changed or removed; a revision is a new version (0259, T-584, R7). Decides only from TG_OP.',
  },
  issued_document_signatures_append_only: {
    table: 'issued_document_signatures',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A signature on a document version is never changed or removed (0259, T-584). Decides only from TG_OP.',
  },
  issued_documents_guard: {
    table: 'issued_documents',
    mode: 'always',
    kind: 'history_guard',
    reason: 'An issued document is never deleted and only its void columns change, once (0259, T-584). Decides only from OLD/NEW of that row.',
  },
  trade_orders_ready_is_final_trg: {
    table: 'trade_orders',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A ready order\'s ready_at/ready_by are write-once (0175, DEF-511). Decides only from OLD/NEW on the same row.',
  },

  // ---------------------------------------------------------------------------------------------
  // origin (41) — deliberately NOT always. R2.
  // ---------------------------------------------------------------------------------------------

  // Derivation (11) — a replay or restore must not re-run these.
  employments_mirror_enqueue: {
    table: 'employments',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Enqueues a Firestore mirror write (0088). A replica must not re-enqueue it.',
  },
  employment_positions_mirror_enqueue: {
    table: 'employment_positions',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Enqueues a Firestore mirror write (0088). A replica must not re-enqueue it.',
  },
  persons_mirror_enqueue: {
    table: 'persons',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Enqueues a Firestore mirror write (0088). A replica must not re-enqueue it.',
  },
  store_attendance_config_mirror_enqueue: {
    table: 'store_attendance_config',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Enqueues a Firestore mirror write (0088). A replica must not re-enqueue it.',
  },
  attendance_days_mirror_enqueue: {
    table: 'attendance_days',
    mode: 'origin',
    kind: 'derivation',
    reason:
      'Enqueues a Firestore mirror write, windowed to the current/previous business day (0088, ' +
      'narrowed 0112/DEF-118). A replica must not re-enqueue it.',
  },
  attendance_credentials_mirror_enqueue: {
    table: 'attendance_credentials',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Enqueues a Firestore mirror write (0100). A replica must not re-enqueue it.',
  },
  stores_seed_foundation_money_accounts: {
    table: 'stores',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Seeds the five foundation money accounts for a new store (0029). A replay must not seed a second set over restored ones.',
  },
  stores_opening_date_propagate_trg: {
    table: 'stores',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Propagates the opening date onto dependent rows (0163). The restored rows already carry the derived value.',
  },
  fixed_assets_in_service_a_fill_ins_trg: {
    table: 'fixed_assets',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Fills an in-service derived column on INSERT (0163). The restored row already carries it.',
  },
  fixed_assets_in_service_a_fill_upd_trg: {
    table: 'fixed_assets',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Fills an in-service derived column on UPDATE (0163). The restored row already carries it.',
  },
  person_grants_fill_store_id_trg: {
    table: 'person_grants',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Fills store_id from the position default it was granted from (0159). The restored row already carries it.',
  },

  // Validators (30) — check new data against ANOTHER row's current state or the clock.
  accounts_postable_no_children: {
    table: 'accounts',
    mode: 'origin',
    kind: 'validator',
    reason: 'A parent account with children cannot be posted to (0000) — reads the CURRENT chart, not this row alone.',
  },
  journal_lines_account_eligible: {
    table: 'journal_lines',
    mode: 'origin',
    kind: 'validator',
    reason: 'A line\'s account must be postable and active right now (0003) — reads the account\'s CURRENT state.',
  },
  journal_entries_period_open: {
    table: 'journal_entries',
    mode: 'origin',
    kind: 'validator',
    reason: 'An entry may post only into an OPEN period (0003) — reads the period\'s CURRENT status.',
  },
  journal_entries_entry_date_in_period: {
    table: 'journal_entries',
    mode: 'origin',
    kind: 'validator',
    reason: "An entry's date must fall inside its fiscal period (0270, T-600, DEF-902) — reads the period's CURRENT dates.",
  },
  journal_lines_period_open: {
    table: 'journal_lines',
    mode: 'origin',
    kind: 'validator',
    reason: 'A line\'s entry must be in an OPEN period (0003) — reads the period\'s CURRENT status.',
  },
  journal_lines_party_requirement: {
    table: 'journal_lines',
    mode: 'origin',
    kind: 'validator',
    reason: 'A subledger account line needs a party (0007) — a shape rule re-checked at replay time, deliberately.',
  },
  journal_entries_balance_check: {
    table: 'journal_entries',
    mode: 'origin',
    kind: 'validator',
    reason: 'Deferred: an entry\'s lines must balance by commit (0003) — recomputes from the CURRENT line set.',
  },
  journal_lines_balance_check: {
    table: 'journal_lines',
    mode: 'origin',
    kind: 'validator',
    reason: 'Deferred: an entry\'s lines must balance by commit (0003) — recomputes from the CURRENT line set.',
  },
  stock_movements_check_period_open_trg: {
    table: 'stock_movements',
    mode: 'origin',
    kind: 'validator',
    reason: 'A movement may post only into an OPEN period (0063; Manila business day since 0180) — reads the period\'s CURRENT status.',
  },
  stock_movements_check_not_frozen_trg: {
    table: 'stock_movements',
    mode: 'origin',
    kind: 'validator',
    reason: 'A movement may not post against a frozen count session (0068) — reads the session\'s CURRENT status.',
  },
  stock_movements_reversal_matches_trg: {
    table: 'stock_movements',
    mode: 'origin',
    kind: 'validator',
    reason: 'A reversal must match the movement it reverses (0063) — reads the CURRENT original row.',
  },
  stock_movements_no_negative_on_hand_trg: {
    table: 'stock_movements',
    mode: 'origin',
    kind: 'validator',
    reason: 'Deferred: on-hand quantity may not go negative (0063, function replaced 0142) — recomputes from the CURRENT ledger.',
  },
  stock_layer_consumptions_ties_trg: {
    table: 'stock_layer_consumptions',
    mode: 'origin',
    kind: 'validator',
    reason: 'Deferred: consumption must tie to its layers (0064) — recomputes from the CURRENT layer set.',
  },
  stock_locations_single_room_guard_trg: {
    table: 'stock_locations',
    mode: 'origin',
    kind: 'validator',
    reason: 'A store may have only one ROOM-kind location (0062) — reads the store\'s CURRENT location set.',
  },
  stock_locations_deactivation_guard_trg: {
    table: 'stock_locations',
    mode: 'origin',
    kind: 'validator',
    reason: 'A location with an on-hand balance cannot be deactivated (0122) — reads the CURRENT ledger.',
  },
  opening_counts_room_in_store: {
    table: 'opening_counts',
    mode: 'origin',
    kind: 'validator',
    reason: 'An opening count\'s room must belong to its store (0191, T-390 R1) — reads the CURRENT stock_locations row.',
  },
  stock_usage_operating_location_trg: {
    table: 'stock_usage_records',
    mode: 'origin',
    kind: 'validator',
    reason: 'A usage record\'s location must be an operating (non-ROOM) location right now (0067) — reads the CURRENT location.',
  },
  count_session_locations_one_active_trg: {
    table: 'count_session_locations',
    mode: 'origin',
    kind: 'validator',
    reason: 'A location may have only one active count session (0068) — reads the CURRENT session set.',
  },
  delivery_lines_shortage_explained_trg: {
    table: 'delivery_lines',
    mode: 'origin',
    kind: 'validator',
    reason: 'A shortage on a delivery line needs an explanation (0066) — a shape rule re-checked at replay time, deliberately.',
  },
  items_block_slab_recategorise_trg: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason: 'A slab item cannot be recategorised while slices reference it (0125) — reads the CURRENT slice set.',
  },
  items_base_unit_fixed: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason: "An item's unit cannot change once it has history (0186, T-378) - reads other tables' CURRENT rows, so it must stay silent on a replica-mode restore.",
  },
  items_variant_guard: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason: 'A variation is one level, the same kind as its parent, and its parent is not merged (0210/0211, T-443; serialized per org) - reads the parent row and the child rows as they are NOW, so it must stay silent on a replica-mode restore.',
  },
  items_check_parent_slab_unit_trg: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason: 'A slice\'s parent must currently be a slab (0125) — reads the parent\'s CURRENT kind.',
  },
  trade_orders_submit_hardening_trg: {
    table: 'trade_orders',
    mode: 'origin',
    kind: 'validator',
    reason: 'A submitted order\'s lines must be well-formed against the CURRENT catalogue (0070).',
  },
  expenses_require_verified_invoice: {
    table: 'expenses',
    mode: 'origin',
    kind: 'validator',
    reason:
      'A credit expense needs a verified supplier invoice (0043) — reads the invoice\'s CURRENT status. ' +
      'Also locks the invoice row FOR NO KEY UPDATE (serialises recording and voiding) and refuses an ' +
      'expense at a different store from its invoice (T-367, migration 0176).',
  },
  order_wastage_allocations_sum_100_trg: {
    table: 'order_wastage_allocations',
    mode: 'origin',
    kind: 'validator',
    reason: 'Deferred: an order\'s wastage allocations must sum to 100% (0126) — recomputes from the CURRENT allocation set.',
  },
  fiscal_periods_order_guard_ins_trg: {
    table: 'fiscal_periods',
    mode: 'origin',
    kind: 'validator',
    reason: 'A new period must close in order (0160) — reads the CURRENT period set.',
  },
  fiscal_periods_order_guard_upd_trg: {
    table: 'fiscal_periods',
    mode: 'origin',
    kind: 'validator',
    reason: 'A period cannot reopen out of order (0160) — reads the CURRENT period set.',
  },
  fixed_assets_in_service_b_guard_trg: {
    table: 'fixed_assets',
    mode: 'origin',
    kind: 'validator',
    reason: 'An in-service date cannot precede the asset\'s CURRENT acquisition state (0163).',
  },
  attendance_punches_validate: {
    table: 'attendance_punches',
    mode: 'origin',
    kind: 'validator',
    reason: 'A punch/correction must reference a live employment and shape (0082) — reads CURRENT employment state.',
  },
  attendance_adjustments_validate: {
    table: 'attendance_adjustments',
    mode: 'origin',
    kind: 'validator',
    reason: 'An adjustment must reference a live employment and day (0084) — reads CURRENT employment/day state.',
  },
  missed_month_adjustments_guard_trg: {
    table: 'missed_month_adjustments',
    mode: 'origin',
    kind: 'validator',
    reason: 'BEFORE INSERT (0161): the named month must genuinely be missed right now — reads the CURRENT schedule.',
  },
  fiscal_periods_gap_guard_trg: {
    table: 'fiscal_periods',
    mode: 'origin',
    kind: 'validator',
    reason: 'A month may not close or lock over a missing earlier month (0174, DEF-424) — reads the CURRENT period set.',
  },
  fixed_assets_terms_freeze_trg: {
    table: 'fixed_assets',
    mode: 'origin',
    kind: 'validator',
    reason: 'Useful life, interval, salvage value and cost freeze once depreciation posts (0174, DEF-436) — reads the CURRENT journal.',
  },
  // T-375 S4 (0185): the link-aware lock. Origin validators: they read ANOTHER row's CURRENT state (the store's link,
  // the day's status) and the transaction-local flag, so a replay of historic rows must not re-run them.
  sales_days_figure_lock: {
    table: 'sales_days',
    mode: 'origin',
    kind: 'validator',
    reason:
      "A linked store's day figures change only inside the derivation (0185, T-375 R6); a pos_receipts day (0247, T-531) is created and changed only inside the derivation, for a LIVE store on or after live_from, and a v1 feed day on or after live_from is refused - reads the store's CURRENT link, its pos_stores row and the flag.",
  },
  // T-385 (0188): the order submitted -> verified. Origin: a replay or restore must load historic days verified straight from open.
  sales_days_verify_requires_submitted: {
    table: 'sales_days',
    mode: 'origin',
    kind: 'validator',
    reason: 'A day reaches verified only from submitted (T-385, 0188). Origin: a replay or restore must load historic days verified straight from open.',
  },
  // T-386 (0189): item codes are never issued twice. Origin validator: reads another row's CURRENT state (the counters).
  items_code_never_reused: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason:
      "A shaped item code must be above its stem's high-water mark (T-386, 0189) - reads another row's CURRENT state " +
      '(item_code_counters); a restore loads the counters with the items, so it stays silent on replay.',
  },
  item_code_counters_forward_only: {
    table: 'item_code_counters',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'The mark records numbers already issued; lowering it would re-issue them. Decides from OLD/NEW only (T-386, 0189).',
  },
  sales_day_tenders_lock: {
    table: 'sales_day_tenders',
    mode: 'origin',
    kind: 'validator',
    reason: "A linked store's tender rows change only inside the derivation (0185); the tender rows of a pos_receipts day (0247, T-531) likewise, while the day is open or submitted - reads the day's source, status and the store's link.",
  },
  sales_day_channels_lock: {
    table: 'sales_day_channels',
    mode: 'origin',
    kind: 'validator',
    reason: "A feed day's remitted channel rows change only inside the derivation; platform rows only while the day is unverified (0185). A pos_receipts day (0247, T-531) takes platform rows while open or submitted and no remitted row.",
  },
  pos_v1_store_links_store_fixed: {
    table: 'pos_v1_store_links',
    mode: 'origin',
    kind: 'validator',
    reason: "A POS link's store never changes (0185, T-375 R6).",
  },
  // T-401 S1 (0196): the menu catalog guards. Origin validators: each reads the clock or another row’s current state.
  menu_categories_parent_guard: {
    table: 'menu_categories',
    mode: 'origin',
    kind: 'validator',
    reason: "A category has at most one level of parent (0196). Reads another category row.",
  },
  menu_categories_retire_guard: {
    table: 'menu_categories',
    mode: 'origin',
    kind: 'validator',
    reason: "A category holding an active item cannot be retired (0196). Reads the items’ current status.",
  },
  menu_items_category_guard: {
    table: 'menu_items',
    mode: 'origin',
    kind: 'validator',
    reason: "An active item cannot sit in a retired category (0196). Reads the category’s current status.",
  },
  menu_items_type_guard: {
    table: 'menu_items',
    mode: 'origin',
    kind: 'validator',
    reason: "item_type is fixed once any variant has an offer (0196). Reads the offers table.",
  },
  menu_items_retire_guard: {
    table: 'menu_items',
    mode: 'origin',
    kind: 'validator',
    reason: "An item with an offer in force or scheduled cannot be retired (0196). Reads offers and the clock.",
  },
  menu_item_variants_retire_guard: {
    table: 'menu_item_variants',
    mode: 'origin',
    kind: 'validator',
    reason: "A variant with an offer in force or scheduled cannot be retired (0196). Reads offers and the clock.",
  },
  menu_item_variants_default_guard: {
    table: 'menu_item_variants',
    mode: 'origin',
    kind: 'validator',
    reason: "An active item keeps exactly one active default variant (0196, deferred constraint trigger). Reads sibling variants.",
  },
  menu_package_refills_pair_guard: {
    table: 'menu_package_refills',
    mode: 'origin',
    kind: 'validator',
    reason: "Package variant to refill item only (0196). Reads the two items’ types.",
  },
  menu_depletion_rules_insert_guard: {
    table: 'menu_depletion_rules',
    mode: 'origin',
    kind: 'validator',
    reason: "No back-dating (0196): decides from the clock. Origin: a restore loads historic rows.",
  },
  menu_depletion_rules_update_guard: {
    table: 'menu_depletion_rules',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A price or depletion history row is never updated (0196, ENABLE ALWAYS). Decides only from TG_OP, so replica mode must not rewrite history.',
  },
  menu_depletion_rules_delete_guard: {
    table: 'menu_depletion_rules',
    mode: 'origin',
    kind: 'validator',
    reason: "Only a future rule may go, and only if no live offer is left uncovered (0196). Reads the clock and the offers.",
  },
  menu_offers_insert_guard: {
    table: 'menu_offers',
    mode: 'origin',
    kind: 'validator',
    reason: "No back-dating; refill/amount/bundle shape; a live offer needs a depletion rule in force (0196); daypart active, no overlap, no all-day beside dayparted (0233). Reads the clock and other rows.",
  },
  menu_dayparts_update_guard: {
    table: 'menu_dayparts',
    mode: 'origin',
    kind: 'validator',
    reason: "id/org/store never change; retire refused while a live offer uses the daypart; a days/time edit may not create an overlap (0233). Reads other rows.",
  },
  menu_dayparts_version_insert_trg: {
    table: 'menu_dayparts',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Opens window version 1 of a new daypart from the row itself (0253). A replica-mode bulk load must not run it twice.',
  },
  menu_dayparts_version_update_trg: {
    table: 'menu_dayparts',
    mode: 'origin',
    kind: 'derivation',
    reason: 'On a changed window or status, closes the open window version and opens the next from the row itself (0253). Derived, so a replay does not re-run it.',
  },
  menu_daypart_versions_append_guard: {
    table: 'menu_daypart_versions',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A daypart window version is never deleted, and its only change is closing valid_to once from NULL (0253, ENABLE ALWAYS). Decides only from TG_OP and OLD/NEW.',
  },
  menu_offers_update_guard: {
    table: 'menu_offers',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A price or depletion history row is never updated (0196, ENABLE ALWAYS). Decides only from TG_OP, so replica mode must not rewrite history.',
  },
  menu_offers_delete_guard: {
    table: 'menu_offers',
    mode: 'origin',
    kind: 'validator',
    reason: "Only a future offer may be deleted, a cancelled scheduled change (0196). Decides from the clock.",
  },
  menu_offers_delete_slot_guard: {
    table: 'menu_offers',
    mode: 'origin',
    kind: 'validator',
    reason: "A scheduled offer may be deleted only if no all-day offer would end up beside a dayparted one, nor two overlapping dayparts (0233, T-510 audit F1). Reads other rows and the clock.",
  },
  menu_option_offers_insert_guard: {
    table: 'menu_option_offers',
    mode: 'origin',
    kind: 'validator',
    reason: "No back-dating (0196): decides from the clock.",
  },
  menu_option_offers_update_guard: {
    table: 'menu_option_offers',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A price or depletion history row is never updated (0196, ENABLE ALWAYS). Decides only from TG_OP, so replica mode must not rewrite history.',
  },
  menu_option_offers_delete_guard: {
    table: 'menu_option_offers',
    mode: 'origin',
    kind: 'validator',
    reason: "Only a future option offer may be deleted (0196). Decides from the clock.",
  },
  menu_item_variants_parent_guard: {
    table: 'menu_item_variants',
    mode: 'origin',
    kind: 'validator',
    reason: 'A variant\u2019s parent item is fixed once it has an offer or package refill (0196). Reads other rows.',
  },
  menu_item_requests_guard: {
    table: 'menu_item_requests',
    mode: 'origin',
    kind: 'validator',
    reason: "A request resolves once and its identity columns are frozen (0196). Decides from OLD/NEW status.",
  },
  menu_pos_v1_links_guard: {
    table: 'menu_pos_v1_links',
    mode: 'origin',
    kind: 'validator',
    reason: "A link needs an active variant with a depletion rule in force now, a location in its store, immutable identity (0196). Reads other rows and the clock.",
  },
  menu_usage_source_switches_insert_guard: {
    table: 'menu_usage_source_switches',
    mode: 'origin',
    kind: 'derivation',
    reason: "A switch is immediate: created_at is set to now() (0196). Derives a value from the clock.",
  },
  menu_usage_source_switches_update_guard: {
    table: 'menu_usage_source_switches',
    mode: 'always',
    kind: 'history_guard',
    reason: "A usage-source switch is never updated (0196, ENABLE ALWAYS). Decides only from TG_OP.",
  },
  menu_usage_source_switches_delete_guard: {
    table: 'menu_usage_source_switches',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A usage-source switch is never deleted (0196, ENABLE ALWAYS). Decides only from TG_OP.',
  },
  statutory_payments_history_guard: {
    table: 'statutory_payments',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A statutory payment is never deleted, un-voided or rewritten except its void and its one journal link (0222, T-193). Decides only from OLD/NEW.',
  },
  statutory_payment_lines_parent_open_trg: {
    table: 'statutory_payment_lines',
    mode: 'origin',
    kind: 'validator',
    reason: 'A line may be added only while its parent payment is posted with no journal entry yet (0222, T-193). Reads the PARENT row current state.',
  },
  statutory_rates_immutable: {
    table: 'statutory_rates',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A confirmed statutory rate is never edited or deleted (0206, T-190). Decides only from OLD/NEW.',
  },
  withholding_brackets_immutable: {
    table: 'withholding_brackets',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A confirmed withholding bracket is never edited or deleted (0206, T-190). Decides only from OLD/NEW.',
  },
  minimum_wages_immutable: {
    table: 'minimum_wages',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A confirmed minimum wage is never edited or deleted (0206, T-190). Decides only from OLD/NEW.',
  },
  withholding_brackets_set_closed: {
    table: 'withholding_brackets',
    mode: 'origin',
    kind: 'validator',
    reason: 'No row may join a bracket set that already holds a confirmed row (0206, T-190). Reads other rows of the set.',
  },
  // ---------------------------------------------------------------------------------------------
  // ORIGIN / VALIDATOR (55) - T-398 S4 / DEF-491 same-org guards on the derived-scope FKs (0214).
  // ---------------------------------------------------------------------------------------------
  ap_payment_allocations_expense_id_same_org_trg: {
    table: 'ap_payment_allocations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): expense_id must point at a expenses row of the organisation of the header ap_payments. Decides from another row organisation.',
  },
  ar_collection_allocations_ar_charge_id_same_org_trg: {
    table: 'ar_collection_allocations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): ar_charge_id must point at a ar_charges row of the organisation of the header ar_collections. Decides from another row organisation.',
  },
  attendance_adjustments_decided_by_session_id_same_org_trg: {
    table: 'attendance_adjustments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): decided_by_session_id must point at a sessions row of the organisation of this row. Decides from another row organisation.',
  },
  attendance_punches_captured_by_session_id_same_org_trg: {
    table: 'attendance_punches',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): captured_by_session_id must point at a sessions row of the organisation of this row. Decides from another row organisation.',
  },
  count_lines_counted_by_same_org_trg: {
    table: 'count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): counted_by must point at a persons row of the organisation of the header count_sessions. Decides from another row organisation.',
  },
  count_lines_item_id_same_org_trg: {
    table: 'count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header count_sessions. Decides from another row organisation.',
  },
  count_lines_location_id_same_org_trg: {
    table: 'count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): location_id must point at a stock_locations row of the organisation of the header count_sessions. Decides from another row organisation.',
  },
  count_lines_movement_id_same_org_trg: {
    table: 'count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): movement_id must point at a stock_movements row of the organisation of the header count_sessions. Decides from another row organisation.',
  },
  count_session_locations_location_id_same_org_trg: {
    table: 'count_session_locations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): location_id must point at a stock_locations row of the organisation of the header count_sessions. Decides from another row organisation.',
  },
  customer_return_lines_item_id_same_org_trg: {
    table: 'customer_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header customer_returns. Decides from another row organisation.',
  },
  customer_return_lines_movement_id_same_org_trg: {
    table: 'customer_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): movement_id must point at a stock_movements row of the organisation of the header customer_returns. Decides from another row organisation.',
  },
  customer_return_lines_trade_order_line_id_same_org_trg: {
    table: 'customer_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): trade_order_line_id must point at a trade_order_lines row of the organisation of the header customer_returns. Decides from another row organisation.',
  },
  delivery_lines_item_id_same_org_trg: {
    table: 'delivery_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header deliveries. Decides from another row organisation.',
  },
  delivery_lines_location_id_same_org_trg: {
    table: 'delivery_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): location_id must point at a stock_locations row of the organisation of the header deliveries. Decides from another row organisation.',
  },
  employment_positions_position_id_same_org_trg: {
    table: 'employment_positions',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): position_id must point at a positions row of the organisation of the header employments. Decides from another row organisation.',
  },
  expense_payments_cash_request_id_same_org_trg: {
    table: 'expense_payments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): cash_request_id must point at a cash_requests row of the organisation of the header expenses. Decides from another row organisation.',
  },
  expense_payments_money_account_id_same_org_trg: {
    table: 'expense_payments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): money_account_id must point at a money_accounts row of the organisation of the header expenses. Decides from another row organisation.',
  },
  expense_payments_staff_id_same_org_trg: {
    table: 'expense_payments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): staff_id must point at a persons row of the organisation of the header expenses. Decides from another row organisation.',
  },
  journal_lines_account_id_same_org_trg: {
    table: 'journal_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): account_id must point at a accounts row of the organisation of the header journal_entries. Decides from another row organisation.',
  },
  journal_lines_store_id_same_org_trg: {
    table: 'journal_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): store_id must point at a stores row of the organisation of the header journal_entries. Decides from another row organisation.',
  },
  order_wastage_allocations_person_id_same_org_trg: {
    table: 'order_wastage_allocations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): person_id must point at a persons row of the organisation of the header order_wastages. Decides from another row organisation.',
  },
  person_credentials_revoked_by_same_org_trg: {
    table: 'person_credentials',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): revoked_by must point at a persons row of the organisation of the header persons. Decides from another row organisation.',
  },
  person_credentials_store_id_same_org_trg: {
    table: 'person_credentials',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): store_id must point at a stores row of the organisation of the header persons. Decides from another row organisation.',
  },
  person_grants_granted_by_same_org_trg: {
    table: 'person_grants',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): granted_by must point at a persons row of the organisation of the header persons. Decides from another row organisation.',
  },
  person_grants_source_ref_same_org_trg: {
    table: 'person_grants',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): source_ref must point at a position_capability_defaults row of the organisation of the header persons. Decides from another row organisation.',
  },
  person_grants_store_id_same_org_trg: {
    table: 'person_grants',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): store_id must point at a stores row of the organisation of the header persons. Decides from another row organisation.',
  },
  person_store_scope_granted_by_same_org_trg: {
    table: 'person_store_scope',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): granted_by must point at a persons row of the organisation of the header persons. Decides from another row organisation.',
  },
  person_store_scope_store_id_same_org_trg: {
    table: 'person_store_scope',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): store_id must point at a stores row of the organisation of the header persons. Decides from another row organisation.',
  },
  pos_usage_pull_lines_item_id_same_org_trg: {
    table: 'pos_usage_pull_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header pos_usage_pulls. Decides from another row organisation.',
  },
  pos_usage_pull_lines_location_id_same_org_trg: {
    table: 'pos_usage_pull_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): location_id must point at a stock_locations row of the organisation of the header pos_usage_pulls. Decides from another row organisation.',
  },
  pos_usage_pull_lines_usage_record_id_same_org_trg: {
    table: 'pos_usage_pull_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): usage_record_id must point at a stock_usage_records row of the organisation of the header pos_usage_pulls. Decides from another row organisation.',
  },
  production_recipe_lines_item_id_same_org_trg: {
    table: 'production_recipe_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header production_recipes. Decides from another row organisation.',
  },
  production_record_lines_item_id_same_org_trg: {
    table: 'production_record_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header production_records. Decides from another row organisation.',
  },
  production_record_lines_movement_id_same_org_trg: {
    table: 'production_record_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): movement_id must point at a stock_movements row of the organisation of the header production_records. Decides from another row organisation.',
  },
  remittance_allocations_sales_day_id_same_org_trg: {
    table: 'remittance_allocations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): sales_day_id must point at a sales_days row of the organisation of the header remittances. Decides from another row organisation.',
  },
  remittance_allocations_from_money_account_id_same_org_trg: {
    table: 'remittance_allocations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0369, DEF-1107, DEF-491): from_money_account_id must point at a money_accounts row of the organisation of the header remittances. Decides from another row organisation.',
  },
  remittance_lines_from_money_account_id_same_org_trg: {
    table: 'remittance_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): from_money_account_id must point at a money_accounts row of the organisation of the header remittances. Decides from another row organisation.',
  },
  remittance_lines_money_transfer_id_same_org_trg: {
    table: 'remittance_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): money_transfer_id must point at a money_transfers row of the organisation of the header remittances. Decides from another row organisation.',
  },
  remittance_lines_to_money_account_id_same_org_trg: {
    table: 'remittance_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): to_money_account_id must point at a money_accounts row of the organisation of the header remittances. Decides from another row organisation.',
  },
  sales_day_channels_channel_id_same_org_trg: {
    table: 'sales_day_channels',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): channel_id must point at a sales_channels row of the organisation of the header sales_days. Decides from another row organisation.',
  },
  sales_day_tenders_money_account_id_same_org_trg: {
    table: 'sales_day_tenders',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): money_account_id must point at a money_accounts row of the organisation of the header sales_days. Decides from another row organisation.',
  },
  sessions_credential_id_same_org_trg: {
    table: 'sessions',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): credential_id must point at a person_credentials row of the organisation of the header persons. Decides from another row organisation.',
  },
  sessions_store_id_same_org_trg: {
    table: 'sessions',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): store_id must point at a stores row of the organisation of the header persons. Decides from another row organisation.',
  },
  stock_layers_invoice_line_id_same_org_trg: {
    table: 'stock_layers',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): invoice_line_id must point at a supplier_invoice_lines row of the organisation of this row. Decides from another row organisation.',
  },
  stock_transfer_lines_in_movement_id_same_org_trg: {
    table: 'stock_transfer_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): in_movement_id must point at a stock_movements row of the organisation of the header stock_transfers. Decides from another row organisation.',
  },
  stock_transfer_lines_item_id_same_org_trg: {
    table: 'stock_transfer_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header stock_transfers. Decides from another row organisation.',
  },
  stock_transfer_lines_out_movement_id_same_org_trg: {
    table: 'stock_transfer_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): out_movement_id must point at a stock_movements row of the organisation of the header stock_transfers. Decides from another row organisation.',
  },
  stock_usage_lines_item_id_same_org_trg: {
    table: 'stock_usage_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header stock_usage_records. Decides from another row organisation.',
  },
  stock_usage_lines_movement_id_same_org_trg: {
    table: 'stock_usage_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): movement_id must point at a stock_movements row of the organisation of the header stock_usage_records. Decides from another row organisation.',
  },
  supplier_invoice_lines_item_id_same_org_trg: {
    table: 'supplier_invoice_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header supplier_invoices. Decides from another row organisation.',
  },
  supplier_return_lines_delivery_line_id_same_org_trg: {
    table: 'supplier_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): delivery_line_id must point at a delivery_lines row of the organisation of the header supplier_returns. Decides from another row organisation.',
  },
  supplier_return_lines_item_id_same_org_trg: {
    table: 'supplier_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): item_id must point at a items row of the organisation of the header supplier_returns. Decides from another row organisation.',
  },
  supplier_return_lines_location_id_same_org_trg: {
    table: 'supplier_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): location_id must point at a stock_locations row of the organisation of the header supplier_returns. Decides from another row organisation.',
  },
  supplier_return_lines_movement_id_same_org_trg: {
    table: 'supplier_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): movement_id must point at a stock_movements row of the organisation of the header supplier_returns. Decides from another row organisation.',
  },
  till_count_lines_counted_by_same_org_trg: {
    table: 'till_count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): counted_by must point at a persons row of the organisation of the header till_custody_shifts. Decides from another row organisation.',
  },
  till_count_lines_money_account_id_same_org_trg: {
    table: 'till_count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Same-org guard (0214, T-398 S4, DEF-491): money_account_id must point at a money_accounts row of the organisation of the header till_custody_shifts. Decides from another row organisation.',
  },
  // ---------------------------------------------------------------------------------------------
  // T-455 S1 (0215) — the customer lobby. The three forward-only triggers decide only from OLD/NEW and refuse
  // a rewrite of a closed row: history guards, ENABLE ALWAYS (R1; precedent item_code_counters_forward_only).
  // lobby_discount_claims_cap and lobby_entries_party_size_cap (T-479) count OTHER rows: validator, origin.
  // ---------------------------------------------------------------------------------------------
  lobby_entries_forward_only: {
    table: 'lobby_entries',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'Lobby entry status only moves forward (waiting -> called -> seated, or out to cancelled / removed / expired); terminal rows are frozen except the purge columns going to NULL; code, store, source and device are frozen. Decides from OLD/NEW only (0215, T-455 S1).',
  },
  lobby_birthday_requests_forward_only: {
    table: 'lobby_birthday_requests',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'Birthday request is born requested and only moves forward (requested -> accepted -> played, or out to declined / expired / cancelled); terminal rows are frozen; the accepted time is kept. Decides from OLD/NEW only (0215, T-455 S1).',
  },
  lobby_discount_claims_forward_only: {
    table: 'lobby_discount_claims',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A discount claim leaves pending exactly once (approved / rejected / expired) and is then frozen; entry and kind never change. Decides from OLD/NEW only (0215, T-455 S1).',
  },
  lobby_discount_claims_cap: {
    table: 'lobby_discount_claims',
    mode: 'origin',
    kind: 'validator',
    reason:
      'At most party_size pending-or-approved claims per lobby entry; decides from the entry row (locked FOR UPDATE) and the sibling claims, other rows current state (0215, T-455 S1).',
  },
  lobby_entries_party_size_cap: {
    table: 'lobby_entries',
    mode: 'origin',
    kind: 'validator',
    reason:
      'A lobby entry party_size may not be lowered below its pending-or-approved discount claims (the other side of lobby_discount_claims_cap); counts the sibling claims, other rows current state, under the entry row lock the UPDATE already holds (0215, T-479, DEF-774).',
  },
  // ---------------------------------------------------------------------------------------------
  // T-398 S5 (0218) - the inter-entity shipment link guard. Reads the shipping organisation's order and customer rows: validator, origin.
  // ---------------------------------------------------------------------------------------------
  inter_entity_shipments_link_check_trg: {
    table: 'inter_entity_shipments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'A shipment may only go to the organisation the order customer is linked to (customers.counterparty_org_id = buyer_org_id) and may only be written by the shipping organisation; decides from the order and customer rows, other rows current state (0218, T-398 S5).',
  },
  inter_entity_shipments_receipt_guard_trg: {
    table: 'inter_entity_shipments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Only receive_inter_entity_shipment() (the table owner) may write received_at / received_by / received_total / status received; the app role is refused 42501. Decides from the calling role, not from row history (0218, T-398 S5).',
  },
  inter_entity_shipment_lines_receipt_guard_trg: {
    table: 'inter_entity_shipment_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Only receive_inter_entity_shipment() (the table owner) may write received_quantity; the app role is refused 42501. Decides from the calling role, not from row history (0218, T-398 S5).',
  },
  inter_entity_shipments_freeze_guard_trg: {
    table: 'inter_entity_shipments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Once a shipment is received or void the app role may not change billed_total, credited_total, the organisations or the order link (42501); credited_total moves only on the owner path. Decides from the calling role and OLD/NEW (0218, T-398 S5 audit).',
  },
  inter_entity_shipment_lines_freeze_guard_trg: {
    table: 'inter_entity_shipment_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Once the parent shipment is received or void the app role may not change a line quantity, rate, line_total, item or links (42501); reads the parent shipment status, another row current state (0218, T-398 S5 audit).',
  },
  inter_entity_shipments_billed_sum_trg: {
    table: 'inter_entity_shipments',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Deferred constraint trigger: billed_total must equal the sum of the shipment lines line_total at commit (23514); reads the sibling lines, other rows current state (0218, T-398 S5 audit).',
  },
  inter_entity_shipment_lines_billed_sum_trg: {
    table: 'inter_entity_shipment_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Deferred constraint trigger on the lines side of the billed_total = sum(line_total) check; reads the header and sibling lines, other rows current state (0218, T-398 S5 audit).',
  },
  // ---------------------------------------------------------------------------------------------
  // T-511 S6a (loan legs migration, 0242) - two deferred validators on one check (origin / validator) and one append-only history guard on the legs (ALWAYS 39 -> 40).
  channel_settlement_loan_legs_append_only: {
    table: 'channel_settlement_loan_legs',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A settlement loan leg is never changed or removed; a void reverses the settlement and leaves its legs as history (0242, T-511 S6a). Decides only from TG_OP.',
  },
  // ---------------------------------------------------------------------------------------------
  channel_settlements_loan_legs_sum_trg: {
    table: 'channel_settlements',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Deferred constraint trigger: loan_deduction must equal the sum of the settlement loan legs at commit, a non-zero deduction needs a leg and a zero one has none (23514); reads the sibling legs, other rows current state (T-511 S6a).',
  },
  channel_settlement_loan_legs_sum_trg: {
    table: 'channel_settlement_loan_legs',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Deferred constraint trigger on the legs side of the loan_deduction = sum(legs) check; reads the header and sibling legs, other rows current state (T-511 S6a).',
  },
  // ---------------------------------------------------------------------------------------------
  // T-398 S6 (0220) - the franchisor's access log. The log's two guards are history_guard / ALWAYS (ALWAYS 35 -> 36); the rest decide from the calling role or derive a row.
  // ---------------------------------------------------------------------------------------------
  franchise_access_log_append_only_trg: {
    table: 'franchise_access_log',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A franchise access-log row can never be updated or deleted, by any role (0220, T-398 S6). Decides from nothing but the operation.',
  },
  franchise_agreements_app_guard_trg: {
    table: 'franchise_agreements',
    mode: 'origin',
    kind: 'validator',
    reason: 'The application role may not update or delete a franchise agreement (42501); the owner path may (0220, T-398 S6). Decides from the calling role.',
  },
  sessions_break_glass_log_trg: {
    table: 'sessions',
    mode: 'origin',
    kind: 'derivation',
    reason:
      'Every session created for an agreement franchisor person writes one break_glass_sign_in row in the franchisee access log, in the same transaction (0220, T-398 S6, K4). ' +
      'Derives a row from the new session row and the agreement; a no-op for everybody else.',
  },
  supplier_invoices_system_made_guard_trg: {
    table: 'supplier_invoices',
    mode: 'origin',
    kind: 'validator',
    reason:
      'A system-made bill (QI-2): the app role cannot set/clear the flag or link or change a flagged bill money/supplier/dates (42501); any role is refused 23514 unless it links a received shipment addressed to the invoice organisation and total = received_total. Reads the shipment, another row current state (0218, T-398 S5d).',
  },
  supplier_invoice_lines_system_made_guard_trg: {
    table: 'supplier_invoice_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'The app role may not add, change or delete a line of a system-made bill (42501); reads the parent invoice flag, another row current state (0218, T-398 S5d).',
  },
  // T-475 S3 (0217) - an admin may verify the supplier invoice they logged themselves. The capability trigger reads ANOTHER row's current state
  // (the verifier's active role): validator, origin. The flag guard decides only from OLD/NEW: history_guard, ENABLE ALWAYS (R3).
  // ---------------------------------------------------------------------------------------------
  supplier_invoices_self_verify_requires_capability: {
    table: 'supplier_invoices',
    mode: 'origin',
    kind: 'validator',
    reason:
      'A flagged (self-verified) pair needs a verifier holding an ACTIVE admin / super_admin role in the invoice org (Q3=A: role only, no grant branch); judged on INSERT, on setting the flag, and when verified_by / created_by move on a flagged row. Reads person_roles, other rows current state (0217, T-475 S3).',
  },
  supplier_invoices_self_verified_immutable: {
    table: 'supplier_invoices',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'The self-verified flag is history: it can be set once with the verification and never cleared, even under session_replication_role = replica. Decides only from OLD/NEW (0217, T-475 S3, R3).',
  },
  // T-732 S2 (0334) - the replay actor may verify a replayed bill while Ian's switch is on.
  supplier_invoices_replay_verify_requires_actor: {
    table: 'supplier_invoices',
    mode: 'origin',
    kind: 'validator',
    reason:
      'A replay-verified bill needs verified_by = the org stored v1 replay actor AND v1_replay_settings.verify_old_bills on; reads ANOTHER table row current state (0334, T-732 S2).',
  },
  supplier_invoices_replay_verified_immutable: {
    table: 'supplier_invoices',
    mode: 'always',
    kind: 'history_guard',
    reason: 'The replay-verified flag is history: set once with the verification, never cleared, even under session_replication_role = replica. Decides only from OLD/NEW (0334, T-732 S2).',
  },
  // T-502 (0224) - expense item catalog: 27 validators. Each reads ANOTHER row's current state (item kind, alias names, sub-category), so all are origin.
  commissary_item_offerings_service_item_guard: {
    table: 'commissary_item_offerings',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on commissary_item_offerings (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  count_lines_service_item_guard: {
    table: 'count_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on count_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  customer_return_lines_service_item_guard: {
    table: 'customer_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on customer_return_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  delivery_lines_service_item_guard: {
    table: 'delivery_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on delivery_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  item_aliases_name_guard: {
    table: 'item_aliases',
    mode: 'origin',
    kind: 'validator',
    reason:
      'An alias may not equal an item name in the org (R5): reads the items table, another row current state (0224, T-502).',
  },
  item_pricing_service_item_guard: {
    table: 'item_pricing',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on item_pricing (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  item_requests_subcategory_matches_category: {
    table: 'item_requests',
    mode: 'origin',
    kind: 'validator',
    reason:
      'The expense sub-category must belong to the chosen category: reads expense_subcategories, another row current state (0224, T-502).',
  },
  items_name_alias_guard: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason:
      'An item may not be created or renamed to a name an alias holds (R5): reads item_aliases, another row current state (0224, T-502).',
  },
  items_service_kind_has_history: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason:
      'An item with stock history cannot be turned into (or out of) a service: reads ledger rows, another table current state (0224, T-502).',
  },
  items_subcategory_matches_category: {
    table: 'items',
    mode: 'origin',
    kind: 'validator',
    reason:
      'The expense sub-category must belong to the chosen category: reads expense_subcategories, another row current state (0224, T-502).',
  },
  menu_depletion_rules_service_item_guard: {
    table: 'menu_depletion_rules',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on menu_depletion_rules (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  opening_counts_service_item_guard: {
    table: 'opening_counts',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on opening_counts (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  pos_item_maps_service_item_guard: {
    table: 'pos_item_maps',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on pos_item_maps (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  pos_usage_pull_lines_service_item_guard: {
    table: 'pos_usage_pull_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on pos_usage_pull_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  price_list_items_service_item_guard: {
    table: 'price_list_items',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on price_list_items (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  production_recipe_lines_service_item_guard: {
    table: 'production_recipe_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on production_recipe_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  production_recipes_service_output_guard: {
    table: 'production_recipes',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item as a recipe output (rule C): reads the item row current kind, another row state (0224, T-502).',
  },
  production_record_lines_service_item_guard: {
    table: 'production_record_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on production_record_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  stock_layers_service_item_guard: {
    table: 'stock_layers',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on stock_layers (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  stock_movements_service_item_guard: {
    table: 'stock_movements',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on stock_movements (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  stock_reservations_service_item_guard: {
    table: 'stock_reservations',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on stock_reservations (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  stock_transfer_lines_service_item_guard: {
    table: 'stock_transfer_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on stock_transfer_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  stock_usage_lines_service_item_guard: {
    table: 'stock_usage_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on stock_usage_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  store_item_sellability_service_item_guard: {
    table: 'store_item_sellability',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on store_item_sellability (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  store_item_thresholds_service_item_guard: {
    table: 'store_item_thresholds',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on store_item_thresholds (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  supplier_return_lines_service_item_guard: {
    table: 'supplier_return_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on supplier_return_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  trade_order_lines_service_item_guard: {
    table: 'trade_order_lines',
    mode: 'origin',
    kind: 'validator',
    reason:
      'Refuses a service item on trade_order_lines (service_item_never_stocked, rule C): reads the item row current kind, ANOTHER row state (0224, T-502).',
  },
  // T-523 (0238) - POS v2: eleven history guards, all ENABLE ALWAYS (ALWAYS 38 -> 49). Raise 23001 restrict_violation (a frozen / once-only / append-only write) or 23514 (a refused status transition).
  table_sessions_forward_only: {
    table: 'table_sessions',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A table session moves only open -> paid | voided (23514); paid and voided are final; how it was opened (id, org, store, stand, mode, opened_*, seating_counts) never changes, and a closed session keeps its note and customer (0238, T-523 R4; 0358, T-775). Decides only from OLD/NEW.',
  },
  voucher_batch_items_item_check: {
    table: 'voucher_batch_items',
    mode: 'origin',
    kind: 'validator',
    reason: 'A voucher batch may only give away a-la-carte menu items of its own organisation: a package or a refill is refused (23514). Reads the menu item\'s type, not this row alone (0327 T-729, moved to the items table by 0375 T-801).',
  },
  diner_order_requests_bump_state_trg: {
    table: 'diner_order_requests',
    mode: 'origin',
    kind: 'derivation',
    reason: 'After a phone request is inserted, adds 1 to the state_version of the request\'s own store (SECURITY DEFINER, trigger function only) so the POS poll sees "From phones" at once. It enqueues a side effect; a replay or restore must not re-run it (0330, T-723).',
  },
  diner_service_requests_bump_state_trg: {
    table: 'diner_service_requests',
    mode: 'origin',
    kind: 'derivation',
    reason: 'After a table\'s Call staff or Add griller request is inserted, adds 1 to the state_version of the request\'s own store (SECURITY DEFINER, trigger function only) so the POS poll sees "From phones" at once. It enqueues a side effect; a replay or restore must not re-run it (0332, T-733).',
  },
  diner_service_requests_bump_state_cancel_trg: {
    table: 'diner_service_requests',
    mode: 'origin',
    kind: 'derivation',
    reason: 'After a diner cancels its table\'s bill request (status set to cancelled), adds 1 to the state_version of the request\'s own store (SECURITY DEFINER, trigger function only) so the POS poll sees "From phones" at once. It enqueues a side effect; a replay or restore must not re-run it (0347, T-738).',
  },
  table_session_lines_guard: {
    table: 'table_session_lines',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'No line is inserted into a paid or voided session (reads the PARENT session status, as journal_lines does for its entry); kitchen_status moves queued -> served | cancelled once; served_qty / cancelled_qty only go up and cancelled_qty never rises on a paid or voided session; every other column is frozen (0238, T-523 R5; 0302, T-668).  paid_cleared_qty (0308, T-671 S4) only rises, up to served_qty. There is no way back: a served line never returns to queued (Ian, 3 Dec 2026). taken_off_qty only rises, and never on a paid or voided session (0373, T-800).',
  },
  pos_sales_receipts_session_guard: {
    table: 'pos_sales_receipts',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No sales receipt is inserted for a voided table session (reads the PARENT session status, as table_session_lines_guard does) (0238, T-523 audit fix).',
  },
  pos_sales_receipts_frozen: {
    table: 'pos_sales_receipts',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A sales receipt is frozen at insert; only day_close_id may go NULL -> a value once; never deleted (0238, T-523 R6). Decides only from OLD/NEW.',
  },
  pos_sales_receipt_lines_append_only: {
    table: 'pos_sales_receipt_lines',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'The frozen copy of what was billed: UPDATE and DELETE refused (0238, T-523 R7). Decides only from TG_OP.',
  },
  pos_sales_receipt_payments_frozen: {
    table: 'pos_sales_receipt_payments',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A payment is frozen at insert; checked_by / checked_at may go NULL -> a value once; never deleted (0238, T-523 R8). Decides only from OLD/NEW.',
  },
  pos_day_closes_append_only: {
    table: 'pos_day_closes',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'A Z reading is append-only: UPDATE and DELETE refused (0238, T-523 R9, row 390). Decides only from TG_OP.',
  },
  pos_day_close_tenders_append_only: {
    table: 'pos_day_close_tenders',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'The tender totals of a Z are append-only: UPDATE and DELETE refused (0238, T-523 R9). Decides only from TG_OP.',
  },
  pos_events_frozen: {
    table: 'pos_events',
    mode: 'always',
    kind: 'history_guard',
    reason:
      'An inbox event is frozen at insert; only the three resolution columns may go NULL -> a value once; never deleted (0238, T-523 R10). Lifted once by migration 0252 (T-572, DEF-823) to redact senior/PWD IDs in stored payloads, then re-enabled ALWAYS. Decides only from OLD/NEW.',
  },
  pos_sales_receipt_line_discounts_append_only: {
    table: 'pos_sales_receipt_line_discounts',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A discount on a frozen receipt line is append-only: UPDATE and DELETE refused (0238, T-523 R13). Decides only from TG_OP.',
  },
  table_session_line_discounts_guard: {
    table: 'table_session_line_discounts',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No discount is inserted on a line of a paid or voided session (reads the PARENT session status, as table_session_lines_guard does); a discount moves active -> removed once and every other column is frozen (0238, T-523 R13).',
  },
  // T-524 (0240) - the sales-receipt append guard (R11): three BEFORE INSERT history guards, ENABLE ALWAYS (ALWAYS 49 -> 52). Raise 23001 restrict_violation.
  pos_sales_receipt_lines_append_guard: {
    table: 'pos_sales_receipt_lines',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No line is added to a sales receipt written by an earlier transaction (reads the PARENT receipt xmin, as table_session_lines_guard reads its parent session) (0240, T-524 R11).',
  },
  pos_sales_receipt_payments_append_guard: {
    table: 'pos_sales_receipt_payments',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No payment is added to a sales receipt written by an earlier transaction (reads the PARENT receipt xmin) (0240, T-524 R11).',
  },
  pos_sales_receipt_line_discounts_append_guard: {
    table: 'pos_sales_receipt_line_discounts',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No discount is added to a line of a sales receipt written by an earlier transaction (reads the receipt of the PARENT line, by xmin) (0240, T-524 R11).',
  },
  // T-627 (0275) - the store charges: three history guards, ENABLE ALWAYS. Raise 23001 restrict_violation (the status move: 23514).
  table_session_charges_guard: {
    table: 'table_session_charges',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No charge is inserted on a paid or voided session (reads the PARENT session status, as table_session_line_discounts_guard does); a charge moves active -> removed once and every other column is frozen (0275, T-627).',
  },
  pos_sales_receipt_charges_append_only: {
    table: 'pos_sales_receipt_charges',
    mode: 'always',
    kind: 'history_guard',
    reason: 'The frozen copy of the charges on a sales receipt: UPDATE and DELETE refused (0275, T-627). Decides only from TG_OP.',
  },
  pos_sales_receipt_charges_append_guard: {
    table: 'pos_sales_receipt_charges',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No charge is added to a sales receipt written by an earlier transaction (reads the PARENT receipt xmin, as the other receipt children do) (0275, T-627).',
  },
  // T-628 (0276) - reservations and their deposits: three history guards, ENABLE ALWAYS. Raise 23001 restrict_violation (a bad move or a balance breach: 23514).
  pos_reservations_guard: {
    table: 'pos_reservations',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A reservation is written as booked; only status, stand and table move (the table once), statuses only forward, and CLOSING is refused while a deposit is still held (0276, T-628). No DELETE.',
  },
  pos_reservation_deposits_frozen: {
    table: 'pos_reservation_deposits',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A deposit event is frozen once written except day_close_id, set once by the Z; DELETE refused (0276, T-628; the shared pos_v2_frozen_except_once).',
  },
  pos_reservation_deposits_guard: {
    table: 'pos_reservation_deposits',
    mode: 'always',
    kind: 'history_guard',
    reason: 'Under a row lock on the reservation (reads its status and its held balance from the events): a deposit is taken only on a booked or seated reservation, nothing leaves more than is held, a void is refused once a deposit was applied, an apply needs a seated reservation (0276, T-628).',
  },
  // T-629 (0277) - the payment-option master: three origin triggers (they read another row's CURRENT state: no ALWAYS).
  tenders_mirror_option: {
    table: 'tenders',
    mode: 'origin',
    kind: 'derivation',
    reason: 'A store tender takes its name and kind FROM its payment option, cannot change option, cannot be switched on while the option is retired (0277, T-629). A tender insert without an option fails on NOT NULL: nothing makes an option silently.',
  },
  payment_options_guard: {
    table: 'payment_options',
    mode: 'origin',
    kind: 'validator',
    reason: 'Reads the store tenders that use the option: its kind is frozen while any exists, and retiring is refused while any store has it switched on; the org never changes (0277, T-629).',
  },
  payment_options_rename_tenders: {
    table: 'payment_options',
    mode: 'origin',
    kind: 'derivation',
    reason: 'A renamed option copies its name onto the store tenders that mirror it (0277, T-629).',
  },
  // T-634 (0287) - the charge master: three origin triggers (they read another row's CURRENT state: no ALWAYS).
  pos_charge_presets_mirror_option: {
    table: 'pos_charge_presets',
    mode: 'origin',
    kind: 'derivation',
    reason: 'A store charge row takes its name, amount, per unit and percent (T-776) FROM its charge option, cannot change option, cannot be switched on while the option is retired (0287, T-634). An insert without an option fails on NOT NULL.',
  },
  charge_options_guard: {
    table: 'charge_options',
    mode: 'origin',
    kind: 'validator',
    reason: 'Reads the store charge rows of the option: retiring is refused while any store has it switched on; the org, the name and the kind (peso or percent, T-776) never change (0287, T-634).',
  },
  charge_options_mirror_presets: {
    table: 'charge_options',
    mode: 'origin',
    kind: 'derivation',
    reason: 'A changed amount, percent or per unit is copied onto every store charge row that mirrors the option (0287, T-634). A charge already on a table is a snapshot and does not move.',
  },
  // T-534 S1 (0265) - the post-sale documents: eight history guards, all ENABLE ALWAYS (ALWAYS 62 -> 70). Raise 23001 restrict_violation.
  pos_payment_conversions_frozen: {
    table: 'pos_payment_conversions',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A Convert record is frozen at insert; only day_close_id and the void triple (voided_by, voided_at, void_reason) may go NULL -> a value once; never deleted (0265, T-534 S1). Decides only from OLD/NEW.',
  },
  pos_payment_conversions_void_before_close: {
    table: 'pos_payment_conversions',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A Convert is voided only while it has no Z: refused once day_close_id is set, or in the same write that sets it, so a closed Z never changes (0265, T-534 S1). Decides only from OLD/NEW.',
  },
  pos_tender_corrections_frozen: {
    table: 'pos_tender_corrections',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A payment-method correction is frozen at insert; only day_close_id may go NULL -> a value once; never deleted (0265, T-534 S1). Decides only from OLD/NEW.',
  },
  pos_refunds_frozen: {
    table: 'pos_refunds',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A refund is frozen at insert; only day_close_id may go NULL -> a value once; never deleted (0265, T-534 S1). Decides only from OLD/NEW.',
  },
  pos_refund_lines_append_only: {
    table: 'pos_refund_lines',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A refund line is append-only: UPDATE and DELETE refused (0265, T-534 S1). Decides only from TG_OP.',
  },
  pos_refund_payments_append_only: {
    table: 'pos_refund_payments',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A refund money-back line is append-only: UPDATE and DELETE refused (0265, T-534 S1). Decides only from TG_OP.',
  },
  pos_refund_lines_append_guard: {
    table: 'pos_refund_lines',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No line is added to a refund written by an earlier transaction (reads the PARENT refund xmin, the 0240 pattern) (0265, T-534 S1).',
  },
  pos_refund_payments_append_guard: {
    table: 'pos_refund_payments',
    mode: 'always',
    kind: 'history_guard',
    reason: 'No money-back line is added to a refund written by an earlier transaction (reads the PARENT refund xmin, the 0240 pattern) (0265, T-534 S1).',
  },
  pos_refund_payment_tender_guard: {
    table: 'pos_refund_payments',
    mode: 'origin',
    kind: 'validator',
    reason: 'A money-back line goes back by the paid row own tender or by the target of a correction of that row (0269, T-613 D1). It reads OTHER rows (the payment and its corrections), so a replay must not re-run it.',
  },
  issued_document_versions_sequence: {
    table: 'issued_document_versions',
    mode: 'origin',
    kind: 'validator',
    reason: 'Checks a new version number against the CURRENT highest version of its document, and whether the document is void (0259, T-584). It reads the mutable state of another row, so a replay must not re-run it.',
  },
  issued_document_signatures_current_version: {
    table: 'issued_document_signatures',
    mode: 'origin',
    kind: 'validator',
    reason: 'Checks a new signature against the CURRENT version of its document and its void state (0259, T-584). It reads the mutable state of another row, so a replay must not re-run it.',
  },
  // T-766 S1 (0354) - fills tablet_no with the store's next number when an insert omits it (so every writer and every hand-inserted fixture stays valid). Origin: a replay carries tablet_no already.
  // max+1 is safe only because every app insert holds the store row lock (approve and pairPosTablet both do); the unique (store_id, tablet_no) constraint is the backstop.
  pos_tablet_pairings_set_tablet_no_trg: {
    table: 'pos_tablet_pairings',
    mode: 'origin',
    kind: 'derivation',
    reason: 'Computes the tablet number (the highest in its store plus 1) for an insert that left it empty (0354, T-766 S1). A restored or replayed row already carries its number, so a replay must not renumber it.',
  },
  // T-681 S3 (0312) - a change request is decided once: history guard, ENABLE ALWAYS. Raises 23001 (already decided) or 23514 (not a valid next status).
  pos_change_requests_status_guard: {
    table: 'pos_change_requests',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A change request moves only pending -> approved | rejected | closed, once; a decided request never changes again (0312, T-681 audit L7). Decides only from OLD/NEW.',
  },
  // T-752 (0355) - an approved private document is never edited and its status only moves forward: history guard, ENABLE ALWAYS. Raises 23514.
  ai_knowledge_guard: {
    table: 'ai_knowledge',
    mode: 'always',
    kind: 'history_guard',
    reason: 'An approved or retired private document (a manual Ask ERP reads) never changes its title, audience or text, who approved it, or goes back a status; a correction is a new row (0355, T-752). Decides only from OLD/NEW.',
  },
  // T-778 WO-1 (0360) - site_order_events is append-only: history guard, ENABLE ALWAYS. Raises 23001 on UPDATE or DELETE.
  site_order_events_append_only: {
    table: 'site_order_events',
    mode: 'always',
    kind: 'history_guard',
    reason: 'Status history events of an online shop order are append-only: UPDATE and DELETE are always refused (0360, T-778 WO-1). Decides only from TG_OP.',
  },
  // T-779 WO-15 (0361) - an accepted checklist report never changes (status, who, when, note) and no report is ever deleted: history guard, ENABLE ALWAYS.
  checklist_reports_guard: {
    table: 'checklist_reports',
    mode: 'always',
    kind: 'history_guard',
    reason: 'A checklist report is never deleted, its identity/date/submitter never change, and once accepted nothing on the report ever changes (0361, T-779 WO-15). Decides only from OLD/NEW.',
  },
  // T-779 WO-15 (0361) - copied checklist item wording/photo requirement never change, no item is deleted, and items on an accepted report never change: history guard, ENABLE ALWAYS.
  checklist_report_items_guard: {
    table: 'checklist_report_items',
    mode: 'always',
    kind: 'history_guard',
    reason: 'Checklist report items are never deleted, their copied wording and photo flag never change, and no insert or edit is allowed once the parent report is accepted (reads the parent report status, as table_session_lines_guard does) (0361, T-779 WO-15).',
  },
} as const;
