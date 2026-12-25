/**
 * T-398 S1 / DEF-491 -- the ONE place a same-org foreign-key gap is allowed to live.
 *
 * Read by packages/db/tests/integration/t398-s1-same-org-fk-census.test.ts, which reads
 * pg_constraint and fails the build on any foreign key that crosses a tenant boundary without a
 * same-org guard and is not listed here. Spec: docs/tasks/398-padre-garcia-franchise-org.md R1, A8.
 *
 * Every list is PINNED BY VALUE in that test: changing this file without changing the test is red.
 *
 * Key shape: <child table>.<child column>-><parent table>.
 * Kinds: 'org->org' (both ends carry org_id: the guard is a composite (org_id, col) twin);
 *   'derived->org' / 'derived->derived' / 'org->derived' (an end has no org_id: the guard is an
 *   assert_same_org_via_parent trigger whose tgargs name the FK).
 */

export type FkKind = 'org->org' | 'derived->org' | 'org->derived' | 'derived->derived';

export interface OpenFkEntry {
  readonly fk: string;
  readonly kind: FkKind;
  /** Set on the entries the S1 builder must DELETE in the same change as the migration. */
  readonly closedBy?: 'T-398 S1';
}

export interface ByDesignEntry {
  readonly fk: string;
  readonly reason: string;
  /** The planner ruling that allows it, e.g. 'T-398 R5' or 'bible row 305'. */
  readonly ruling: string;
}

/** Permanent. Never grows without a planner ruling (spec R1). S5 adds the inter-entity links. */
export const CROSS_ORG_BY_DESIGN: readonly ByDesignEntry[] = [];

/** Tables with no tenancy at all (no org_id here or anywhere up their FK chain): FKs among them are out of scope. */
export const ORG_LESS_TABLES: readonly string[] = [
  'etl_quarantine',
  'etl_reconciliation',
  'etl_runs',
  'etl_source_documents',
];

/** The ratchet. S3 and S4 deleted what they fixed: empty since T-398 S4 (0214). A new gap must be fixed, not listed. */
export const OPEN_DEF_491: readonly OpenFkEntry[] = [];

/**
 * T-398 S4 (D3): the 27 derived-scope FKs that ARE their table's own RLS via header (rls/registry.ts). The
 * policy's WITH CHECK forces each one to a header of the caller's organisation, so they are guarded by construction and carry
 * no trigger. PINNED BY VALUE in t398-s4-derived-same-org.test.ts. Key shape: <child>.<col>-><header table>.
 */
export const VIA_HEADER_GUARDED: readonly string[] = [
  'ap_payment_allocations.ap_payment_id->ap_payments',
  'ar_collection_allocations.ar_collection_id->ar_collections',
  'count_lines.session_id->count_sessions',
  'count_session_locations.session_id->count_sessions',
  'customer_return_lines.return_id->customer_returns',
  'delivery_lines.delivery_id->deliveries',
  'employment_positions.employment_id->employments',
  'expense_payments.expense_id->expenses',
  'journal_lines.entry_id->journal_entries',
  'order_wastage_allocations.wastage_id->order_wastages',
  'person_credentials.person_id->persons',
  'person_grants.person_id->persons',
  'person_identities.person_id->persons',
  'person_store_scope.person_id->persons',
  'pos_usage_pull_lines.pull_id->pos_usage_pulls',
  'production_recipe_lines.recipe_id->production_recipes',
  'production_record_lines.record_id->production_records',
  'remittance_allocations.remittance_id->remittances',
  'remittance_lines.remittance_id->remittances',
  'sales_day_channels.sales_day_id->sales_days',
  'sales_day_tenders.sales_day_id->sales_days',
  'sessions.person_id->persons',
  'stock_transfer_lines.transfer_id->stock_transfers',
  'stock_usage_lines.record_id->stock_usage_records',
  'supplier_invoice_lines.supplier_invoice_id->supplier_invoices',
  'supplier_return_lines.return_id->supplier_returns',
  'till_count_lines.shift_id->till_custody_shifts',
];

export interface NoFkReference {
  readonly column: string;
  readonly kind: 'external-key' | 'idempotency-key' | 'polymorphic' | 'asserted-party' | 'ref-gap' | 'snapshot';
  readonly reason: string;
}

/** Every *_id / *_by column with no foreign key. A new one with no entry here fails the census (leg C6). */
export const NO_FK_REFERENCES: readonly NoFkReference[] = [
  { column: 'attendance_credentials.card_id', kind: 'external-key', reason: 'physical card number printed on a badge; not a row reference' },
  { column: 'attendance_face_nonces.terminal_id', kind: 'snapshot', reason: 'T-659 S4: the terminal a face challenge nonce was issued to, as bound into the signed nonce; a short-lived single-use ledger row (purged after its window) that must never block, or be cascaded by, a terminal change' },
  { column: 'attendance_punches.client_punch_id', kind: 'idempotency-key', reason: 'client-generated idempotency key from the offline clock terminal' },
  { column: 'attendance_punches.device_id', kind: 'external-key', reason: 'device identifier string reported by the terminal; not a row reference' },
  { column: 'audit_log.device_id', kind: 'external-key', reason: 'T-402: the device that recorded an offline event (POS v2 tablet); no device table exists until POS v2 P1; validated against the attested terminal at upload, not by FK' },
  { column: 'audit_log.entity_id', kind: 'polymorphic', reason: 'audit rows carry their own org_id; entity_id points at whichever table entity_type names, so no single FK is possible' },
  { column: 'clock_terminals.firebase_uid', kind: 'external-key', reason: 'Firebase Auth uid of the terminal account' },
  { column: 'social_channels.external_page_id', kind: 'external-key', reason: "T-654: Meta's Facebook page id, a number Meta issues; not a row reference" },
  { column: 'social_conversations.external_user_id', kind: 'external-key', reason: "T-654: Meta's page-scoped id of the customer (PSID); not a row reference" },
  { column: 'social_messages.external_message_id', kind: 'external-key', reason: "T-654: Meta's message id (mid), the idempotency key of a webhook delivery; not a row reference" },
  { column: 'etl_runs.started_by', kind: 'external-key', reason: 'operator label of an ETL run; the ETL tables have no tenancy' },
  { column: 'etl_source_documents.doc_id', kind: 'external-key', reason: 'Firestore document id of the v1 source row' },
  { column: 'inbox_quarantine.client_punch_id', kind: 'idempotency-key', reason: 'client-generated idempotency key of the quarantined inbox event' },
  { column: 'franchise_access_log.session_id', kind: 'snapshot', reason: 'T-398 S6 (K12): the session a break-glass sign-in created, copied at write time; sessions is purged at cutover and the log is kept, so an FK would block the purge' },
  { column: 'journal_entries.source_id', kind: 'polymorphic', reason: 'text id of the source document named by source_type; written by the posting layer' },
  { column: 'journal_lines.channel_id', kind: 'external-key', reason: 'free-text second reporting dimension, no channels table (journal_lines schema comment)' },
  { column: 'journal_lines.party_id', kind: 'asserted-party', reason: 'text counterparty id with party_type; ASSERTED by census leg C5 against the party table of the line\'s own org (journal_lines has no org_id: its org is journal_entries.org_id)' },
  { column: 'mirror_outbox.entity_id', kind: 'polymorphic', reason: 'outbox rows carry their own org_id; entity_id points at whichever table entity_type names' },
  { column: 'pos_sales_receipt_lines.option_value_ids', kind: 'snapshot', reason: 'T-557: the menu_option_values ids chosen on this frozen receipt line, copied from the session line at write time; a uuid[] cannot carry a foreign key, and the receipt line must keep the ids after the menu value is deleted' },
  { column: 'table_session_lines.option_value_ids', kind: 'snapshot', reason: 'T-557: the menu_option_values ids chosen on this line, written at order time and never updated; a uuid[] cannot carry a foreign key, and the line must keep the ids after the menu value is deleted' },
  { column: 'person_credentials.external_id', kind: 'external-key', reason: 'Firebase/IdP subject id' },
  { column: 'lobby_entries.client_request_id', kind: 'idempotency-key', reason: 'T-455: the diner phone\'s retry key for one check-in (unique per store); a minted string, not a row of ours' },
  { column: 'pos_bridge_day_checks.pos_store_id', kind: 'external-key', reason: 'T-472: POS Firestore store id string the day was read from; mapped through pos_v1_store_links, store_id carries the real composite FK' },
  { column: 'pos_bridge_receipt_lines.pos_item_id', kind: 'external-key', reason: 'T-472: POS menu item id string as POS wrote it on the receipt line; not a row of ours' },
  { column: 'pos_bridge_receipts.firestore_doc_id', kind: 'external-key', reason: 'T-472: Firestore document id of the POS receipt; the identity of the copy' },
  { column: 'pos_bridge_receipts.parent_doc_id', kind: 'external-key', reason: 'T-472: Firestore document id of the receipt a refund refunds; a POS id, may name a receipt not yet copied' },
  { column: 'pos_bridge_receipts.pos_store_id', kind: 'external-key', reason: 'T-472: POS Firestore store id string the receipt was read from; store_id carries the real composite FK' },
  { column: 'pos_payment_conversions.request_id', kind: 'idempotency-key', reason: 'T-534 S1: the tablet\'s retry key for one Convert (unique per org); a minted uuid, not a row of ours' },
  { column: 'pos_refunds.request_id', kind: 'idempotency-key', reason: 'T-534 S1: the tablet\'s retry key for one refund (unique per org); a minted uuid, not a row of ours' },
  { column: 'pos_tender_corrections.request_id', kind: 'idempotency-key', reason: 'T-534 S1: the tablet\'s retry key for one payment-method correction (unique per org); a minted uuid, not a row of ours' },
  { column: 'pos_terminal_links.device_id', kind: 'external-key', reason: 'the POS v2 tablet install id (a uuid minted on the device), shown on its Settings page; not a row of ours' },
  { column: 'pos_v1_day_feeds.batch_id', kind: 'idempotency-key', reason: 'T-398 S3 D2: a minted grouping id of one feed batch; no parent table exists, so there is nothing to point a foreign key at' },
  { column: 'pos_v1_day_feeds.pos_store_id', kind: 'external-key', reason: 'v1 POS store id string, mapped through pos_v1_store_links' },
  { column: 'pos_v1_store_links.pos_store_id', kind: 'external-key', reason: 'v1 POS store id string' },
  { column: 'pos_v1_store_links.v1_erp_store_id', kind: 'external-key', reason: 'external v1 ERP Firestore id (T-707), not a v2 row' },
  { column: 'stock_putaway_counts.request_id', kind: 'idempotency-key', reason: 'T-785: the retry key of one count into a room (unique per org and item); a minted uuid, not a row of ours' },
  { column: 'deliveries.request_id', kind: 'idempotency-key', reason: 'T-785: the once-per-page-view request id of the goods form (unique per org); a minted uuid, not a row of ours' },
  { column: 'salary_advances.request_id', kind: 'idempotency-key', reason: 'T-678: the once-per-render retry key of the form for one salary advance (unique per org); a minted uuid, not a row of ours' },
  { column: 'pos_approval_requests.request_id', kind: 'idempotency-key', reason: 'T-742: the client idempotency key for one approval request (unique per org); a minted uuid, not a row reference' },
  { column: 'pos_approval_requests.subject_id', kind: 'polymorphic', reason: 'T-742: the receipt or the reservation id, by kind; polymorphic so no single FK is possible' },
  { column: 'sessions.superseded_by_session_id', kind: 'snapshot', reason: 'T-676: the session whose cashier sign-in evicted this one, written in the same transaction; sessions has no org_id (derived scope via person), so a self-FK would be derived->derived and need an assert_same_org_via_parent trigger plus new census pins; the link is written once in the evicting transaction and only read for a notice line, so a dangling id just shows no line' },
  { column: 'sessions.device_id', kind: 'external-key', reason: 'device identifier string of a session' },
  { column: 'stock_layers.source_id', kind: 'polymorphic', reason: 'id of the source row named by the layer\'s source type' },
  { column: 'stock_movements.source_id', kind: 'polymorphic', reason: 'id of the source row named by the movement\'s source type' },
  { column: 'v1_erp_channel_links.v1_channel_id', kind: 'external-key', reason: 'external v1 ERP Firestore id (T-707), not a v2 row' },
  { column: 'v1_master_links.v1_id', kind: 'external-key', reason: 'v1 Firestore document id' },
  { column: 'v1_master_links.v1_store_id', kind: 'external-key', reason: 'v1 store id string' },
  { column: 'v1_master_links.v2_id', kind: 'polymorphic', reason: 'uuid of the v2 row named by the link\'s entity type; carries its own org_id' },
  { column: 'v1_replay_links.v2_id', kind: 'polymorphic', reason: 'T-725: uuid of the v2 row named by the link\'s v2_table (the replay made it); carries its own org_id, and a wipe resolves it and refuses a row the link does not own' },
  { column: 'diner_order_requests.confirmed_line_ids', kind: 'snapshot', reason: 'T-723: the bill line ids a confirmed phone request made (a uuid[]), written with the confirm in the same transaction and derived from the request id; a uuid[] cannot carry a foreign key and the request is the record of what was confirmed, not a reference read back' },
  { column: 'vouchers.used_line_id', kind: 'snapshot', reason: 'T-729: the bill line a used voucher was redeemed on, written with the voucher in the same transaction; table_session_lines.voucher_id already points back to the voucher, and a second foreign key the other way is a cycle the cutover purge cannot order (both tables are purged), so the partial unique index vouchers_used_line_key and the used-shape check carry the integrity' },
  { column: 'voucher_batches.store_ids', kind: 'snapshot', reason: 'T-729: the stores a voucher batch works at, as a uuid[] chosen at issue (null = every store); a uuid[] cannot carry a foreign key, every id is checked against the organisation\'s own stores at issue, and the batch is a record of what was issued' },
  { column: 'loyalty_ledger.session_id', kind: 'snapshot', reason: 'T-734: the table session a points row came from; sessions are purged at cutover while the kept ledger must not point at them by FK' },
  { column: 'loyalty_ledger.receipt_id', kind: 'snapshot', reason: 'T-734: the receipt a points row came from; receipts are purged at cutover while the kept ledger must not point at them by FK' },
  { column: 'loyalty_ledger.replay_link_id', kind: 'snapshot', reason: 'T-734: the replay link of a row landed from v1; replay links are wiped and redone, the kept ledger row stays' },
  { column: 'loyalty_redemptions.session_id', kind: 'snapshot', reason: 'T-734: the table session a code was made for; purged at cutover, so no FK' },
  { column: 'loyalty_redemptions.receipt_id', kind: 'snapshot', reason: 'T-734: the receipt a code was spent on; purged at cutover, so no FK' },
  { column: 'loyalty_session_links.session_id', kind: 'snapshot', reason: 'T-734: the table session a member\'s card is linked to; purged at cutover, so no FK' },
  { column: 'v1_replay_runs.store_ids', kind: 'snapshot', reason: 'T-725: the stores a replay run was asked about, as a uuid[] copied at start; a uuid[] cannot carry a foreign key and the run is a record of the command, not a reference' },
];

export interface JsonbReference {
  readonly column: string;
  readonly kind: 'snapshot' | 'diagnostic';
  readonly reason: string;
}

/** Every jsonb column, each declared as carrying no authoritative cross-row reference (A8). */
export const JSONB_REFERENCES: readonly JsonbReference[] = [
  { column: 'site_orders.lines', kind: 'snapshot', reason: 'T-778 WO-1: server-priced snapshot of ordered items (variant id, option value ids, names, qty, unit price as text money) frozen at placement; never read back as an authoritative cross-row reference' },
  { column: 'diner_order_requests.lines', kind: 'snapshot', reason: 'T-723: the lines a diner asked for (menu item id, size, options, quantity) exactly as the phone sent them; staff Confirm re-checks and prices every line from the live menu, so none is trusted or read back as a reference' },
  { column: 'pos_approval_requests.summary', kind: 'snapshot', reason: 'T-742: a display-only snapshot of what is being approved (amounts and kind words, no names); never read back as a reference' },
  { column: 'v1_replay_runs.counts', kind: 'snapshot', reason: 'T-725: what a replay or wipe run counted (seen, landed, refused, errors and the first few error sentences), for the run page; never read back as a reference' },
  { column: 'v1_replay_links.v1_checks', kind: 'snapshot', reason: 'T-726: the v1 values a replayed sales day holds for fields another v2 record owns (and the amounts of a refused day), saved for the match page to compare; never read back as a reference' },
  { column: 'daily_reviews.hits', kind: 'snapshot', reason: 'T-717: the stored daily-review lines as the rules produced them (store id, record link, who, text) for display; every read filters them again against the viewer’s own stores and record screens, and none is read back as a reference' },
  { column: 'audit_log.after', kind: 'snapshot', reason: 'post-change row snapshot for display; never read back as a reference' },
  { column: 'audit_log.before', kind: 'snapshot', reason: 'pre-change row snapshot for display; never read back as a reference' },
  { column: 'etl_source_documents.payload', kind: 'snapshot', reason: 'raw v1 document; no tenancy' },
  { column: 'inbox_quarantine.raw_event', kind: 'snapshot', reason: 'raw rejected inbox event kept for diagnosis' },
  { column: 'pos_usage_pull_lines.blocked', kind: 'diagnostic', reason: 'blocked-line diagnostics; not read back as a reference' },
  { column: 'dual_run_lines.per_day', kind: 'snapshot', reason: 'per-day {date, v1, v2, delta, state} comparison figures for display; holds no id and is never read back as a reference' },
  { column: 'pos_events.payload', kind: 'snapshot', reason: 'T-523: the tablet’s raw event body (facts only, bible 5.1); T-524 recomputes every outcome and looks every id up in its own tables, so nothing in it is a trusted cross-row reference' },
  { column: 'table_sessions.seating_counts', kind: 'snapshot', reason: 'T-775: the counts the kitchen brings to a new table, as [{label, qty}]: the words and numbers as typed at seating; holds no id and is never read back as a reference' },
  { column: 'issued_document_versions.letterhead', kind: 'snapshot', reason: 'T-584: the letterhead (name, address, logo, TIN) frozen as it stood when this version was issued, so a reprint is identical; holds no id and is never read back as a reference' },
  { column: 'issued_document_versions.body_doc', kind: 'snapshot', reason: 'T-637: the wording of this issued version as a JSON document (text and formatting only; the server whitelist refuses anything else); holds no id and is never read back as a reference' },
  { column: 'document_template_versions.body_doc', kind: 'snapshot', reason: 'T-637: the template wording as a JSON document (fields are names from a fixed list, not ids); holds no id and is never read back as a reference' },
  { column: 'document_template_versions.header_doc', kind: 'snapshot', reason: 'T-637: the template letterhead header as a JSON document; holds no id and is never read back as a reference' },
  { column: 'document_template_versions.footer_doc', kind: 'snapshot', reason: 'T-637: the template letterhead footer as a JSON document; holds no id and is never read back as a reference' },
  { column: 'pos_bridge_receipts.raw', kind: 'snapshot', reason: 'T-472: the copied POS receipt fields (no personal data); a faithful snapshot, never read back as a reference' },
  { column: 'pos_v1_day_feeds.payload', kind: 'snapshot', reason: 'raw v1 POS day payload' },
  { column: 'production_records.soft_warnings', kind: 'diagnostic', reason: 'warning list shown to the cook; not read back as a reference' },
  { column: 'scheduler_runs.failures', kind: 'diagnostic', reason: 'per-run failure list; not read back as a reference' },
  { column: 'settlement_uploads.prior_items', kind: 'snapshot', reason: 'T-511 S8b: the earlier items printed on the invoice Appendix C, as [{document, date, amount, remaining}]: plain figures and Foodpanda document numbers, no id of ours; matched by document number inside one channel, never read back as a reference' },
];
