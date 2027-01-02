/**
 * T-402 S1b (R2, R3, R4, R7, R8, R10, R13) - the event catalogue: closed, typed, in ONE file.
 *
 * Every action the activity log can hold has exactly one entry here, and the entry - never the call site - decides
 * its category, sensitivity (and so severity), retention, scope, who may write it, who may read it and the entity
 * it is about. The writer (`repo/audit-log.ts`) refuses an unknown action, a reserved one, an actor or a scope
 * that does not match. `catalogueProblems` is the build guard (Invariant 9).
 *
 * `reserved: true` means no caller exists yet: the S2/S3 entries until their slice flips them, and every POS v2 /
 * customer v2 entry until those apps exist. A reserved entry cannot be written by `append` / `appendSystem`.
 *
 * PURE: no imports, so the unit tests run before any migration. The 48 snake_case legacy actions keep their
 * strings byte-identical and carry exactly the labels migration 0197 copied them under (Invariants 10, 13); new
 * actions are dotted `<area>.<verb>`.
 */
export type AuditCategory = 'security' | 'order' | 'money' | 'menu_price' | 'stock' | 'staff' | 'settings' | 'data' | 'customer';
export type AuditSensitivity = 'critical' | 'high' | 'normal' | 'low';
export type AuditRetention = 'r10y' | 'r2y';

export interface CatalogueEntry {
  readonly action: string;
  readonly category: AuditCategory;
  readonly sensitivity: AuditSensitivity;
  /** Derived from category + sensitivity (R7), never written by hand. */
  readonly retention: AuditRetention;
  /** `store`: store_id is required. `org`: store_id must be null (R14). */
  /** 'either' (T-412): the record may or may not have a store (an organisation-level approval carries none). */
  readonly scope: 'store' | 'org' | 'either';
  readonly actor: 'person' | 'system' | 'either';
  /** Who may read it (R8): `store` = view_activity_log, `admin` = view_activity_log_restricted. */
  readonly viewers: 'store' | 'admin';
  readonly entity: string;
  /** The task that owns (writes) this entry. */
  readonly owner: string;
  readonly reserved: boolean;
  /** Sources allowed to send it through the R10 envelope. `[]` for every server-only entry. */
  readonly clientSources: readonly ('pos' | 'customer')[];
}

const SEVERITY: Readonly<Record<AuditSensitivity, 2 | 4 | 5 | 6>> = { critical: 2, high: 4, normal: 5, low: 6 };

/** R4: critical 2, high 4, normal 5, low 6 (RFC 5424). */
export function severityFor(sensitivity: AuditSensitivity): 2 | 4 | 5 | 6 {
  return SEVERITY[sensitivity];
}

/** R7: money, order, menu_price and customer are always 10 years; otherwise only `low` is the 2-year class. */
export function retentionFor(category: AuditCategory, sensitivity: AuditSensitivity): AuditRetention {
  if (category === 'money' || category === 'order' || category === 'menu_price' || category === 'customer') return 'r10y';
  return sensitivity === 'low' ? 'r2y' : 'r10y';
}

interface Opts {
  actor?: CatalogueEntry['actor'];
  viewers?: CatalogueEntry['viewers'];
  reserved?: boolean;
  clientSources?: CatalogueEntry['clientSources'];
}

function def(
  action: string,
  category: AuditCategory,
  sensitivity: AuditSensitivity,
  scope: 'store' | 'org' | 'either',
  entity: string,
  owner: string,
  o: Opts = {},
): CatalogueEntry {
  return {
    action,
    category,
    sensitivity,
    retention: retentionFor(category, sensitivity),
    scope,
    actor: o.actor ?? 'person',
    viewers: o.viewers ?? 'store',
    entity,
    owner,
    reserved: o.reserved ?? false,
    clientSources: o.clientSources ?? [],
  };
}

const RES: Opts = { reserved: true };
const ADMIN: Opts = { viewers: 'admin' };
const ADMIN_RES: Opts = { reserved: true, viewers: 'admin' };
const POS: Opts = { reserved: true, clientSources: ['pos'] };
const LOYALTY: Opts = { reserved: true, clientSources: ['customer'] };

export const AUDIT_CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  // ---- LIVE: the 48 actions written today (labels identical to migration 0197's copy list) ----
  def('reopen_pin_sign_in', 'security', 'high', 'store', 'store', 'T-395'),
  // T-412: an administrator's PIN approved a destructive action. Store-scoped when the record has a store, org-level when it has none.
  def('destructive.approved', 'security', 'high', 'either', 'persons', 'T-412', { actor: 'either' }),
  def('set_supplier_credit_terms', 'money', 'normal', 'org', 'suppliers', 'T-362'),
  def('set_supplier_status', 'money', 'normal', 'org', 'suppliers', 'T-391'),
  def('supplier.renamed', 'money', 'normal', 'org', 'suppliers', 'T-598'),
  def('set_supplier_bank_account', 'money', 'high', 'org', 'suppliers', 'T-365'),
  def('set_supplier_counterparty_store', 'money', 'normal', 'org', 'suppliers', 'T-391'),
  def('set_channel_payout', 'money', 'high', 'store', 'sales_channels', 'T-350'),
  def('set_customer_status', 'customer', 'normal', 'org', 'customers', 'T-391'),
  def('customer.price_list_set', 'customer', 'normal', 'org', 'customers', 'T-713'),
  def('customer.retired', 'customer', 'normal', 'org', 'customers', 'T-715'),
  def('customer.reactivated', 'customer', 'normal', 'org', 'customers', 'T-715'),
  def('change_item_base_unit', 'stock', 'normal', 'org', 'items', 'T-391'),
  def('set_item_purchase_unit', 'stock', 'normal', 'org', 'items', 'T-391'),
  def('rename_item', 'stock', 'normal', 'org', 'items', 'T-391'),
  // T-453 (DEF-728): the three T-443 catalogue writes that were unaudited.
  def('item.variant_set', 'stock', 'normal', 'org', 'items', 'T-453'),
  def('item.sellability_set', 'stock', 'normal', 'store', 'store_item_sellability', 'T-696'),
  // T-502 S1/S2: other names for an item, and the item's default expense category.
  def('item_alias.added', 'stock', 'normal', 'org', 'item_aliases', 'T-502'),
  def('item_alias.removed', 'stock', 'normal', 'org', 'item_aliases', 'T-502'),
  def('item.expense_category_set', 'stock', 'normal', 'org', 'items', 'T-502'),
  def('item.barcode_set', 'stock', 'normal', 'org', 'items', 'T-728'),
  def('item.merged', 'stock', 'normal', 'org', 'items', 'T-502'),
  def('item_pricing.set', 'stock', 'normal', 'org', 'item_pricing', 'T-638'),
  def('price_list.default_set', 'settings', 'normal', 'org', 'price_lists', 'T-649'),
  def('price_list.renamed', 'settings', 'normal', 'org', 'price_lists', 'T-718'),
  def('price_list.default_rule_set', 'settings', 'normal', 'org', 'price_lists', 'T-701'),
  def('reason_option.created', 'settings', 'normal', 'org', 'reason_options', 'T-741'),
  def('reason_option.updated', 'settings', 'normal', 'org', 'reason_options', 'T-741'),
  def('item.imported', 'stock', 'normal', 'org', 'items', 'T-502'),
  def('expense_subcategory.created', 'settings', 'normal', 'org', 'expense_subcategories', 'T-502'),
  def('expense_subcategory.renamed', 'settings', 'normal', 'org', 'expense_subcategories', 'T-502'),
  def('expense_subcategory.active_set', 'settings', 'normal', 'org', 'expense_subcategories', 'T-502'),
  def('item_duplicate.dismissed', 'stock', 'normal', 'org', 'item_duplicate_dismissals', 'T-453'),
  def('item_duplicate.dismissal_undone', 'stock', 'normal', 'org', 'item_duplicate_dismissals', 'T-453'),
  def('retire_item', 'stock', 'normal', 'org', 'items', 'T-383'),
  def('restore_item', 'stock', 'normal', 'org', 'items', 'T-383'),
  // One-time T-386 S5 recode script (removed): old rows carry it (0197's list); reserved so nothing new writes it.
  def('recode_item', 'stock', 'normal', 'org', 'items', 'T-386', { reserved: true }),
  // T-464: retired writer - every staff code is allocated now, none is typed - so it is reserved (no caller); rows already logged keep their labels.
  def('set_staff_code', 'security', 'high', 'store', 'employments', 'T-391', { viewers: 'admin', reserved: true }),
  def('link_store_to_pos', 'settings', 'normal', 'store', 'pos_v1_store_links', 'T-375'),
  // T-707: an admin saved a store's v1 ERP store id and its channel mapping (dotted: new). Entity = the store's POS link row.
  def('v1_erp_link.saved', 'settings', 'normal', 'store', 'pos_v1_store_links', 'T-707'),
  def('unlink_store_from_pos', 'settings', 'normal', 'store', 'pos_v1_store_links', 'T-382'),
  // T-424 S5: registering a POS v2 tablet as an ERP terminal person (dotted: new, never in 0197's copy list).
  def('pos_terminal_link.provision', 'settings', 'high', 'store', 'pos_terminal_links', 'T-424'),
  def('pos_terminal_link.revoke', 'settings', 'high', 'store', 'pos_terminal_links', 'T-424'),
  // T-464: pairing a store's POS tablet and un-pairing it (dotted: new).
  def('pos_tablet.paired', 'security', 'high', 'store', 'pos_tablet_pairings', 'T-464'),
  def('pos_tablet.unpaired', 'security', 'high', 'store', 'pos_tablet_pairings', 'T-464'),
  def('pos_tablet.renamed', 'settings', 'normal', 'store', 'pos_tablet_pairings', 'T-667'),
  // T-766 S1: linking a tablet by QR (dotted: new). The approval itself is recorded as pos_tablet.paired (via: qr, request id). No secret, digest or match code is ever in a payload.
  def('tablet_link.requested', 'security', 'normal', 'store', 'tablet_link_requests', 'T-766'),
  def('tablet_link.declined', 'security', 'normal', 'store', 'tablet_link_requests', 'T-766'),
  def('tablet_link.contested', 'security', 'high', 'store', 'tablet_link_requests', 'T-766', { actor: 'system' }),
  def('pos_tablet.pos_set', 'settings', 'normal', 'store', 'pos_tablet_pairings', 'T-766'),
  def('pos_tablet.stockroom_set', 'settings', 'normal', 'store', 'pos_tablet_pairings', 'T-785'),
  // T-766 S2: the Clock switch of a tablet (dotted: new). Never a token or a uid in a payload. `revoked` is written by a person (Remove) or by the daily job when a tablet died (actor either).
  def('clock_terminal.switched_on', 'security', 'high', 'store', 'clock_terminals', 'T-766'),
  def('clock_terminal.switched_off', 'security', 'high', 'store', 'clock_terminals', 'T-766'),
  def('clock_terminal.renamed', 'settings', 'normal', 'store', 'clock_terminals', 'T-766'),
  def('clock_terminal.revoked', 'security', 'high', 'store', 'clock_terminals', 'T-766', { actor: 'either' }),
  // T-511 S2b: an admin names a sales channel's delivery platform and statement store code, and records a loan's expected daily repayment (dotted: new).
  def('sales_channel.platform_code_edited', 'settings', 'high', 'store', 'sales_channels', 'T-511'),
  def('loan.repayment_amount_edited', 'money', 'high', 'store', 'loans', 'T-511'),
  // T-564 (T-515 re-applied): a store's settlement wiring saved, and a channel's bank hints edited (dotted: new). Payloads are keys, labels and hints, no personal data.
  def('store_settlement.wiring_saved', 'settings', 'normal', 'store', 'store_channel_settlement_configs', 'T-564'),
  def('sales_channel.bank_hints_edited', 'settings', 'normal', 'store', 'sales_channels', 'T-564'),
  // T-584: HR documents (dotted: new). Payloads carry ids, a number, a kind and a reason, never the document text or a PIN. A document with no store (an org-wide memo) is scope 'either'.
  def('document_template.version_saved', 'settings', 'normal', 'org', 'document_templates', 'T-584'),
  def('document_template.retired', 'settings', 'normal', 'org', 'document_templates', 'T-584'),
  // T-637: the org's own list of document kinds (entity = the document_kinds row). Org-level, no store.
  def('document_kind.created', 'settings', 'normal', 'org', 'document_kinds', 'T-637'),
  def('document_kind.renamed', 'settings', 'normal', 'org', 'document_kinds', 'T-637'),
  def('document_kind.retired', 'settings', 'normal', 'org', 'document_kinds', 'T-637'),
  def('document_kind.reactivated', 'settings', 'normal', 'org', 'document_kinds', 'T-637'),
  // T-640: the AI hub (org level, admin-readable). Payloads carry the provider, the last 4 characters of a key and ids, NEVER key material, a ciphertext, a prompt or a reply.
  def('ai_key.saved', 'security', 'high', 'org', 'ai_provider_keys', 'T-640', ADMIN),
  def('ai_key.removed', 'security', 'high', 'org', 'ai_provider_keys', 'T-640', ADMIN),
  def('ai_model.activated', 'settings', 'high', 'org', 'ai_models', 'T-640', ADMIN),
  def('ai_model.deactivated', 'settings', 'high', 'org', 'ai_models', 'T-640', ADMIN),
  def('ai_model.order_set', 'settings', 'normal', 'org', 'ai_models', 'T-640', ADMIN),
  // T-807: a typed price (it sets what the monthly cap counts), and a retired model replaced by itself.
  def('ai_model.price_set', 'settings', 'high', 'org', 'ai_models', 'T-807', ADMIN),
  def('ai_model.replaced', 'settings', 'high', 'org', 'ai_models', 'T-807', ADMIN),
  // T-640: the AI switch, the monthly cap, the daily limit, the peso rate, the warning percent, or one store's switch (after.store names the store when it is a store).
  def('ai_settings.changed', 'settings', 'high', 'org', 'ai_settings', 'T-640', ADMIN),
  // T-640: one store's AI switch (entity = the ai_store_switches row; after.store is the store id; org scope, so no store_id on the audit row).
  def('ai_store_switch.set', 'settings', 'normal', 'org', 'ai_store_switches', 'T-640', ADMIN),
  // T-752: private documents (manuals) for Ask ERP. Payloads carry the id, the title, the audience and the character count: NEVER the body. security class (a document decides what Ask ERP tells whom).
  def('ai_knowledge.saved', 'security', 'high', 'org', 'ai_knowledge', 'T-752', ADMIN),
  def('ai_knowledge.approved', 'security', 'high', 'org', 'ai_knowledge', 'T-752', ADMIN),
  def('ai_knowledge.retired', 'security', 'high', 'org', 'ai_knowledge', 'T-752', ADMIN),
  // T-654 S1: the Messenger inbox. Payloads carry ids, the page name and WHICH secrets were replaced ("page_token", "app_secret", "verify_token"), NEVER a secret, a ciphertext or customer text.
  def('social_channel.connected', 'settings', 'high', 'org', 'social_channels', 'T-654', ADMIN),
  def('social_channel.updated', 'settings', 'high', 'org', 'social_channels', 'T-654', ADMIN),
  def('social_channel.status_set', 'settings', 'normal', 'org', 'social_channels', 'T-654', ADMIN),
  // T-654 S1: the org's drafter person (the non-human person the AI drafter runs as) was created, once, on first use. Written by the system, never by a person.
  def('social_channel.drafter_person_created', 'settings', 'normal', 'org', 'persons', 'T-654', { actor: 'system', viewers: 'admin' }),
  // T-654 S1: a staff member sent a reply to a customer (entity = the sent social_messages row; the text is NOT in the payload). Store-scoped: the channel's store.
  def('social_message.sent', 'customer', 'normal', 'store', 'social_messages', 'T-654'),
  // T-654 S1: the retention purge (counts only; org scope).
  // T-654 S1: a staff member discarded an AI draft (entity = the deleted draft's id; the text is NOT in the payload). Store-scoped.
  def('social_message.discarded', 'customer', 'low', 'store', 'social_messages', 'T-654'),
  // T-654 S2: staff marked a menu item (or one size) sold out for the store's business day, or put it back. Store-scoped; payload carries ids, the business date and the item name, no person data.
  def('menu.sold_out_set', 'menu_price', 'normal', 'store', 'menu_sold_out', 'T-654'),
  def('menu.sold_out_cleared', 'menu_price', 'normal', 'store', 'menu_sold_out', 'T-654'),
  // T-673 S2: the SYSTEM marked a menu item sold out because its stock reached zero, or put it back because stock arrived. Store-scoped; ids, the business date, the item name and the reason; no person data.
  def('menu.sold_out_auto_set', 'menu_price', 'normal', 'store', 'menu_sold_out', 'T-673', { actor: 'system' }),
  def('menu.sold_out_auto_cleared', 'menu_price', 'normal', 'store', 'menu_sold_out', 'T-673', { actor: 'system' }),
  // T-654 S1 re-audit: a person settled a reply stuck pending as "it reached Facebook" (sent) or "it did not" (failed). Entity = the social_messages row; no text. Store-scoped.
  def('social_message.send_resolved', 'customer', 'normal', 'store', 'social_messages', 'T-654'),
  def('social_message.purged', 'data', 'normal', 'org', 'social_messages', 'T-654', ADMIN),
  def('document.issued', 'staff', 'normal', 'either', 'issued_documents', 'T-584'),
  def('document.revised', 'staff', 'high', 'either', 'issued_documents', 'T-584'),
  def('document.signed', 'security', 'high', 'either', 'issued_documents', 'T-584'),
  def('document.sign_refused', 'security', 'high', 'either', 'issued_documents', 'T-584', { viewers: 'admin' }),
  def('document.voided', 'staff', 'high', 'either', 'issued_documents', 'T-584'),
  // T-519 S1: a signed staff deduction agreement recorded or cancelled (dotted: new). Payloads carry amounts and ids, never the employee's explanation.
  def('staff_deduction_agreement.recorded', 'money', 'high', 'store', 'staff_deduction_agreements', 'T-519'),
  def('staff_deduction_agreement.cancelled', 'money', 'high', 'store', 'staff_deduction_agreements', 'T-519'),
  // T-678: salary advance (dotted: new). Payloads carry ids, amounts and the typed reasons; no employee explanation.
  def('salary_advance.recorded', 'money', 'high', 'store', 'salary_advances', 'T-678'),
  def('salary_advance.override', 'money', 'high', 'store', 'salary_advances', 'T-678'),
  def('salary_advance.voided', 'money', 'high', 'store', 'salary_advances', 'T-678'),
  def('salary_advance.repaid_cash', 'money', 'high', 'store', 'salary_advances', 'T-678'),
  def('salary_advance_policy.set', 'settings', 'normal', 'store', 'salary_advance_policies', 'T-678'),
  def('payroll.advance_amount_set', 'money', 'high', 'store', 'payroll_advance_deductions', 'T-678'),
  // T-785 S2: a try at counting waiting goods into a room (ids and the result, never a quantity), and a manager's choice about a difference.
  def('stock.put_away', 'stock', 'normal', 'store', 'stock_putaway_counts', 'T-785'),
  def('stock.put_away_decided', 'stock', 'high', 'store', 'stock_putaway_counts', 'T-785'),
  def('stock.taken_out', 'stock', 'normal', 'store', 'stock_movements', 'T-785'),
  def('online_ordering.settings_set', 'settings', 'normal', 'store', 'site_store_settings', 'T-778'),
  def('store.receiving_alert_set', 'settings', 'high', 'store', 'stores', 'T-785'),
  def('position_default.backfilled', 'settings', 'high', 'org', 'position_capability_defaults', 'T-678', { actor: 'system', reserved: true }),
  // T-508 S2a: kitchen stations and the item-to-station routes (dotted: new). Payloads are station settings and item/station ids, no personal data.
  def('kitchen_station.created', 'settings', 'high', 'store', 'kitchen_stations', 'T-508'),
  def('kitchen_station.renamed', 'settings', 'high', 'store', 'kitchen_stations', 'T-508'),
  def('kitchen_station.updated', 'settings', 'high', 'store', 'kitchen_stations', 'T-508'),
  def('kitchen_station.retired', 'settings', 'high', 'store', 'kitchen_stations', 'T-508'),
  def('kitchen_route.set', 'settings', 'high', 'store', 'kitchen_routes', 'T-508'),
  def('kitchen_route.cleared', 'settings', 'high', 'store', 'kitchen_routes', 'T-508'),
  def('kitchen_route.category_set', 'settings', 'high', 'store', 'kitchen_routes', 'T-508'),
  // T-510 S2: a store's dayparts (a repeating weekly window an offer can be tied to). Payloads are name, days, start, end, status; no personal data.
  def('menu_daypart.created', 'settings', 'high', 'store', 'menu_dayparts', 'T-510'),
  def('menu_daypart.edited', 'settings', 'high', 'store', 'menu_dayparts', 'T-510'),
  def('menu_daypart.retired', 'settings', 'high', 'store', 'menu_dayparts', 'T-510'),
  // T-611 S1: an administrator copied one store's menu hours or prices onto another (one row per target store; payload = kind, source store, counts, approver; no personal data). Dotted: new.
  def('settings.copied', 'settings', 'high', 'store', 'stores', 'T-611'),
  // T-511 S4: one file ingested into the staging tables (nothing is booked); store-scoped to the MATCHED store.
  def('settlement_upload.ingested', 'data', 'normal', 'store', 'settlement_uploads', 'T-511'),
  // T-511 S5b: the review stage. A day rejected / reopened and an admin's loan re-allocation; entity = the staged day line. Nothing here posts.
  def('settlement_day.rejected', 'data', 'normal', 'store', 'settlement_day_lines', 'T-511'),
  def('settlement_day.reopened', 'data', 'normal', 'store', 'settlement_day_lines', 'T-511'),
  def('settlement_loan.allocation_overridden', 'data', 'normal', 'store', 'settlement_day_lines', 'T-511'),
  // T-705: an administrator recorded that part of a store's loan payment was docked from ANOTHER store's payout (one entry posts, the loan check counts it), and reversed one; entity = the statement row (dotted: new).
  def('settlement_loan.dock_statement_recorded', 'money', 'high', 'store', 'settlement_loan_statements', 'T-705'),
  def('settlement_loan.dock_statement_reversed', 'money', 'high', 'store', 'settlement_loan_statements', 'T-705'),
  // T-511 S7a: a person approved a staged day and the books moved (correction + settlement in one transaction), and a void of that settlement returned the day to pending; entity = the staged day line (dotted: new).
  def('settlement_day.approved', 'money', 'high', 'store', 'settlement_day_lines', 'T-511'),
  def('settlement_day.unbooked', 'data', 'normal', 'store', 'settlement_day_lines', 'T-511'),
  // T-716: a channel settlement's approve resolved a platform wastage `platform_paid` (never a person), and a void of that settlement reopened it; entity = the order_wastages row (dotted: new).
  def('order_wastage.resolved_by_settlement', 'money', 'high', 'store', 'order_wastages', 'T-716'),
  def('order_wastage.reopened_by_settlement_void', 'money', 'high', 'store', 'order_wastages', 'T-716'),
// T-725: the v1 replay. A sales day the replay landed (entity = the sales_days row; the after-image keeps the v1 path and provenance), and a wipe (entity = the replay run).
  def('replay.sales_day_landed', 'money', 'normal', 'store', 'sales_days', 'T-725'),
  def('replay.remittance_landed', 'money', 'normal', 'store', 'remittances', 'T-726'),
  def('replay.cash_transfer_landed', 'money', 'normal', 'store', 'money_transfers', 'T-777'),
  // T-732: a supplier invoice the replay landed (entity = the supplier_invoices row; the after-image keeps the v1 path, status, photo outcome and provenance).
  def('replay.supplier_invoice_landed', 'money', 'normal', 'store', 'supplier_invoices', 'T-732'),
  // T-732 S2: an expense the replay landed; a bill the replay actor verified because v1 shows it verified (no checklist ticks claimed); Ian's Verify-old-bills switch changed.
  def('replay.expense_landed', 'money', 'normal', 'store', 'expenses', 'T-732'),
  // T-732 S3: a supplier payment the replay landed through recordPayment (entity = the ap_payments row; the after-image keeps the v1 path and provenance).
  def('replay.supplier_payment_landed', 'money', 'normal', 'store', 'ap_payments', 'T-732'),
  // T-777 S7: a v1 salary advance, staff charge or repayment the replay landed (entity = its journal entry; the after-image keeps the v1 path, record type and provenance).
  def('replay.salary_advance_landed', 'money', 'normal', 'store', 'journal_entries', 'T-777'),
  // T-777 S6: a v1 cash request the replay landed (entity = the cash_requests row; the after-image keeps the v1 path and provenance).
  def('replay.cash_request_landed', 'money', 'normal', 'store', 'cash_requests', 'T-777'),
  // T-777 S6: a v1 login uid linked to a person by hand, so the replay knows who asked for a cash request (entity = the person).
  def('replay.requester_linked', 'data', 'normal', 'org', 'persons', 'T-777', ADMIN),
  def('ap_invoice.verified_by_replay', 'money', 'high', 'store', 'ap_invoices', 'T-732'),
  def('replay.verify_old_bills_changed', 'data', 'high', 'org', 'v1_replay_settings', 'T-732', ADMIN),
  def('replay.wiped', 'data', 'high', 'org', 'v1_replay_runs', 'T-725', ADMIN),
  // T-734 S5: a v1 loyalty log row archived by the replay (the R4 archive does not exist yet). Carries the log's type, time and a KEYED HASH of the member - never a phone.
  def('replay.loyalty_log_archived', 'customer', 'low', 'org', 'loyalty_logs', 'T-734'),
  // T-735: a person set aside a finding about a v1 record deleted after the replay copied it (with a reason); the finding was only a report, nothing in v2 changed.
  def('replay.drift_dismissed', 'data', 'normal', 'either', 'v1_drift', 'T-735'),
  // T-698: an administrator booked a day before the earlier days of its channel were decided (only when the day balances to 0.00 on its own); written beside settlement_day.approved in the same transaction.
  def('settlement_day.booked_out_of_order', 'money', 'high', 'store', 'settlement_day_lines', 'T-698'),
  // T-511 S6b: the platform file figure replaced the staff figure for one channel and day through a correcting entry; entity = the correction row (dotted: new).
  def('platform_sales.corrected', 'money', 'high', 'store', 'sales_day_platform_corrections', 'T-511'),
  // T-511 S6c: a platform charge with no sales day was booked (Dr 6400 fee + VAT / Cr 1220 that channel); entity = the channel_period_charges row (dotted: new).
  def('channel_charge.posted', 'money', 'high', 'store', 'channel_period_charges', 'T-511'),
  // T-606 S4: an admin moves a delivery-platform channel's balance and setting to the channel receivable (dotted: new).
  def('sales_channel.receivable_moved', 'money', 'high', 'store', 'sales_channels', 'T-606'),
  // T-512 (T-511 S5c): an admin changed a business rule (value, from-date, reason). Org scope: a rule is the organisation's, never a store's (dotted: new).
  def('business_rule.changed', 'settings', 'high', 'org', 'business_rule_values', 'T-512', ADMIN),
  // T-455 S2: a cashier's moves on the customer lobby line (park a walk-in, call, seat, remove). Payloads carry code, size, stand and session id - never a name or phone.
  def('lobby.park', 'order', 'normal', 'store', 'lobby_entry', 'T-455'),
  def('lobby.call', 'order', 'low', 'store', 'lobby_entry', 'T-455'),
  def('lobby.seat', 'order', 'normal', 'store', 'lobby_entry', 'T-455'),
  def('lobby.remove', 'order', 'normal', 'store', 'lobby_entry', 'T-455'),
  // T-455 S5: the POS lobby card pauses / resumes the store's diner check-in (entity = the store; payload: paused + the cashier's name).
  def('lobby.pause', 'order', 'normal', 'store', 'stores', 'T-455'),
  def('lobby.resume', 'order', 'normal', 'store', 'stores', 'T-455'),
  // T-741 S1: the ERP saves the store's lobby check-in record (on, paused, most waiting, birthday songs, discount claims). Entity = the store (lobby_stores has no id column); before/after hold only the changed fields.
  def('lobby.settings_set', 'settings', 'normal', 'store', 'lobby_stores', 'T-741'),
  // T-455 S6a: the cashier / tablet answers the diner's birthday-song request (entity = the request; payload: code, status, time, reason, cashier - no name).
  def('lobby.birthday_accept', 'order', 'low', 'store', 'lobby_birthday_request', 'T-455'),
  def('lobby.birthday_decline', 'order', 'low', 'store', 'lobby_birthday_request', 'T-455'),
  def('lobby.birthday_play', 'order', 'low', 'store', 'lobby_birthday_request', 'T-455'),
  // T-455 S7a: the cashier / tablet opens (the only full view of name + ID), approves or rejects a senior/PWD claim (entity = the claim; payload: code, kind, status, last 4, reason, cashier - NEVER a name or an ID number).
  def('lobby.claim_open', 'order', 'normal', 'store', 'lobby_discount_claim', 'T-455'),
  def('lobby.claim_approve', 'order', 'normal', 'store', 'lobby_discount_claim', 'T-455'),
  def('lobby.claim_reject', 'order', 'low', 'store', 'lobby_discount_claim', 'T-455'),
  // T-190: a change to the statutory tables (rate row, withholding table, minimum wage): add, confirm or discard. ONE entry (the catalogue
  // size is capped); `after.table` / `after.event` say which. Dotted: new. Org-scoped, admin-readable; rows are immutable once confirmed.
  // T-190: a person's government numbers were set or cleared. Records FIELD NAMES only, never a number.
  def('staff_gov_ids.changed', 'security', 'high', 'store', 'persons', 'T-190', { viewers: 'admin' }),
  // T-636: a person's "deduct SSS / PhilHealth / Pag-IBIG" ticks changed on the staff page (entity = the persons row; before/after = each changed tick). Money:
  // it decides what the next payslip deducts and what the employer remits. Ian: for staff not covered, such as on-call staff, checked with the accountant.
  def('person.statutory_deduction_set', 'money', 'high', 'store', 'persons', 'T-636', ADMIN),
  def('payroll_rate.change', 'money', 'high', 'org', 'statutory_rates', 'T-190', ADMIN),
  // T-193 S3: recording (and, S4, voiding) a payment to SSS / PhilHealth / Pag-IBIG / BIR. Org-scoped, admin-readable; payloads carry agency, month, receipt no. and amounts, never a government number.
  def('statutory_payment.record', 'money', 'high', 'org', 'statutory_payments', 'T-193', ADMIN),
  def('statutory_payment.void', 'money', 'high', 'org', 'statutory_payments', 'T-193', ADMIN),
  // T-193 S6: one row per month-detail CSV download (personal data leaves the system). Payload: agency, month, row count - never a government number.
  def('statutory_payment.export', 'security', 'normal', 'org', 'statutory_payments', 'T-193', ADMIN),
  // T-193 S6: an employer number or due day was set or changed on /payroll/rates. Org-scoped, admin-readable; before/after carry the old and new number and due day.
  def('statutory_employer.change', 'money', 'high', 'org', 'statutory_employers', 'T-193', ADMIN),
  // T-524: the POS v2 floor and till (entity = the table session, except discounts: the line discount; the sale: the sales receipt). Payloads carry ids, counts and amounts - NEVER a senior's name or card number (row 353).
  def('pos.stand_opened', 'order', 'normal', 'store', 'table_sessions', 'T-524'),
  def('pos.session_details_set', 'order', 'normal', 'store', 'table_sessions', 'T-775'),
  def('pos.lines_added', 'order', 'low', 'store', 'table_session_lines', 'T-524'),
  def('pos.line_cancelled', 'order', 'normal', 'store', 'table_session_lines', 'T-524'),
  def('pos.heads_changed', 'order', 'normal', 'store', 'table_sessions', 'T-524'),
  // T-671 S1: a manager opened a bill the server had not counted heads for (reason + approver in the payload).
  def('pos.heads_unlocked', 'order', 'high', 'store', 'table_sessions', 'T-671'),
  // T-742: a cashier asked a manager to approve a refund or deposit refund/keep from the ERP, and a manager approved or declined it (entity = the request; payload: kind, subject, amount, reason - never a person's name).
  def('pos.approval_requested', 'money', 'normal', 'store', 'pos_approval_requests', 'T-742'),
  def('pos.approval_approved', 'money', 'high', 'store', 'pos_approval_requests', 'T-742'),
  def('pos.approval_declined', 'money', 'high', 'store', 'pos_approval_requests', 'T-742'),
  // T-681 S3: a server asked for a guest-count or package change, and the cashier approved or rejected it (entity = the request; payload carries the table, the old and new value, the reason and who).
  def('pos.change_requested', 'order', 'normal', 'store', 'pos_change_requests', 'T-681'),
  def('pos.change_approved', 'order', 'high', 'store', 'pos_change_requests', 'T-681'),
  def('pos.change_rejected', 'order', 'normal', 'store', 'pos_change_requests', 'T-681'),
  // T-721: a cashier issued, or re-issued, the table code a diner joins with (entity = the code row; payload: table, version, expiry, how many phones were signed out - never the code itself).
  def('diner_join.issued', 'order', 'low', 'store', 'diner_join_codes', 'T-721'),
  def('diner_join.reissued', 'order', 'normal', 'store', 'diner_join_codes', 'T-721'),
  // T-727: an ERP manager ended a live table code from the Table codes page (entity = the code row; payload: table, version, how many phones were signed out - never the code).
  def('diner_join.cleared', 'order', 'normal', 'store', 'diner_join_codes', 'T-727'),
  // T-731: a manager acknowledged a low-star diner feedback alert on the POS (entity = the feedback row; payload: stars, table - never the diner's words or name).
  def('diner_feedback.alert_acknowledged', 'order', 'low', 'store', 'diner_feedback', 'T-731'),
  // T-731: the store's Google review link was set, changed or cleared (entity = the pos_stores row; before/after: the link, a public web address).
  def('diner_app.review_link_set', 'settings', 'low', 'store', 'pos_stores', 'T-731'),
  // T-729: one-time vouchers. Entity = the voucher (the batch for an issue). Payloads carry ids, counts, reason and store - NEVER the code text.
  def('voucher.issued', 'order', 'normal', 'org', 'voucher_batches', 'T-729'),
  def('voucher.cancelled', 'order', 'normal', 'org', 'vouchers', 'T-729'),
  def('voucher.redeemed', 'order', 'normal', 'store', 'vouchers', 'T-729'),
  def('voucher.freed', 'order', 'normal', 'store', 'vouchers', 'T-729'),
  def('voucher.terms_changed', 'order', 'normal', 'org', 'voucher_batches', 'T-801'),
  def('voucher.terms_template_saved', 'order', 'normal', 'org', 'voucher_terms_templates', 'T-801'),
  def('voucher.terms_template_retired', 'order', 'normal', 'org', 'voucher_terms_templates', 'T-801'),
  // T-734: loyalty. Payloads carry ids, counts and points - NEVER a phone, a code, a name or a password. (The reserved loyalty.points_* entries below are the T-402 placeholders and stay reserved.)
  def('loyalty.reward_saved', 'settings', 'normal', 'org', 'loyalty_rewards', 'T-734'),
  def('loyalty.store_switched', 'settings', 'normal', 'store', 'loyalty_store_switches', 'T-734'),
  def('loyalty.member_signed_up', 'customer', 'normal', 'org', 'loyalty_members', 'T-734', { actor: 'either' }),
  def('loyalty.card_code_issued', 'security', 'normal', 'store', 'loyalty_members', 'T-758'),
  def('loyalty.card_linked', 'customer', 'low', 'store', 'loyalty_session_links', 'T-734', { actor: 'either' }),
  def('loyalty.code_created', 'customer', 'normal', 'store', 'loyalty_redemptions', 'T-734', { actor: 'either' }),
  def('loyalty.code_cancelled', 'customer', 'normal', 'store', 'loyalty_redemptions', 'T-734', { actor: 'either' }),
  def('loyalty.code_applied', 'customer', 'normal', 'store', 'loyalty_redemptions', 'T-734'),
  def('loyalty.sale_settled', 'customer', 'normal', 'store', 'loyalty_ledger', 'T-734'),
  def('loyalty.sale_reversed', 'customer', 'normal', 'store', 'loyalty_ledger', 'T-734'),
  def('loyalty.member_points_adjusted', 'customer', 'high', 'org', 'loyalty_ledger', 'T-734', ADMIN),
  def('loyalty.member_password_changed', 'security', 'normal', 'org', 'loyalty_members', 'T-734', { actor: 'either' }),
  def('loyalty.member_temp_password_set', 'security', 'high', 'org', 'loyalty_members', 'T-734', ADMIN),
  def('loyalty.member_deleted', 'customer', 'high', 'org', 'loyalty_members', 'T-734', ADMIN),
  // T-727: the store's diner-app switch (entity = the pos_stores row; before/after the flag).
  def('diner_app.store_set', 'settings', 'normal', 'store', 'pos_stores', 'T-727'),
  // T-727: a diner app banner was added, edited (image, tap, link, order, on/off) or set inactive (entity = the banner row; payload: click, order, active - never the image bytes).
  def('diner_banner.created', 'settings', 'low', 'store', 'diner_banners', 'T-727'),
  def('diner_banner.updated', 'settings', 'low', 'store', 'diner_banners', 'T-727'),
  def('diner_banner.deactivated', 'settings', 'low', 'store', 'diner_banners', 'T-727'),
  def('pos.refill_requested', 'order', 'low', 'store', 'table_session_lines', 'T-524'),
  // T-723: a server or cashier confirmed or declined a phone order (the confirm's lines carry their own pos.lines_added / pos.refill_requested rows).
  def('pos.diner_request_confirmed', 'order', 'low', 'store', 'diner_order_requests', 'T-723'),
  def('pos.diner_request_declined', 'order', 'low', 'store', 'diner_order_requests', 'T-723'),
  // T-733: staff answered a phone's Call staff (acknowledged) or Add griller (confirmed - the charge carries its own pos.charge_added row - or declined).
  def('pos.diner_call_acknowledged', 'order', 'low', 'store', 'diner_service_requests', 'T-733'),
  def('pos.diner_griller_confirmed', 'order', 'low', 'store', 'diner_service_requests', 'T-733'),
  def('pos.diner_griller_declined', 'order', 'low', 'store', 'diner_service_requests', 'T-733'),
  // T-738 S3: a table's bill request. The phone asked for it or took it back (no person: the diner role writes these, the same shape as loyalty.*); staff closed it by hand, or the sale / void closed it (entity = the request; payload: table, outcome, reason).
  def('diner_bill_request.requested', 'customer', 'normal', 'store', 'diner_service_requests', 'T-738', { actor: 'system' }),
  def('diner_bill_request.cancelled', 'customer', 'normal', 'store', 'diner_service_requests', 'T-738', { actor: 'system' }),
  def('pos.bill_request_closed', 'order', 'low', 'store', 'diner_service_requests', 'T-738'),
  // T-778 WO-5: staff actions on a website order (no phone, name, address or wallet reference in a payload).
  def('site_order.status_changed', 'order', 'low', 'store', 'site_orders', 'T-778'),
  def('site_order.payment_confirmed', 'money', 'normal', 'store', 'site_orders', 'T-778'),
  def('site_order.payment_unconfirmed', 'money', 'high', 'store', 'site_orders', 'T-778'),
  // T-778 WO-33: the retention sweep blanked old orders' contact details (one row per org and run; a count and the limit, never a value).
  def('site_order.contacts_cleared', 'data', 'normal', 'org', 'site_orders', 'T-778', { actor: 'system', viewers: 'admin' }),
  def('pos.line_served', 'order', 'low', 'store', 'table_session_lines', 'T-524'),
  // T-671 S4: the kitchen put a served line back on the board (who = the audit actor, when = `at`).
  def('pos.discount_added', 'money', 'normal', 'store', 'table_session_line_discounts', 'T-524'),
  def('pos.discount_removed', 'order', 'normal', 'store', 'table_session_line_discounts', 'T-524', { clientSources: ['pos'] }),
  // T-524 took over two reserved T-402 entries (pos.session_voided, pos.discount_removed): same label, now written, entity moved to the v2 tables.
  def('pos.session_voided', 'order', 'high', 'store', 'table_sessions', 'T-524', { clientSources: ['pos'] }),
  def('pos.sale_completed', 'money', 'normal', 'store', 'pos_sales_receipts', 'T-524'),
  def('pos.paid_with_pending_orders', 'order', 'high', 'store', 'table_sessions', 'T-787'),
  def('pos.sale_recompute_mismatch', 'money', 'high', 'store', 'pos_sales_receipts', 'T-524'),
  // T-558 (row 453): a sale paid short of the server's total is recorded, never refused. Up to the tolerance it is a routine variance; above it, a finding for a manager.
  def('pos.sale_payment_variance', 'money', 'low', 'store', 'pos_sales_receipts', 'T-558'),
  def('pos.sale_payment_shortfall', 'money', 'high', 'store', 'pos_sales_receipts', 'T-558'),
  // T-673 S1 (Ian, 3 Dec 2026, "Count each sale live"): what lowering stock at a sale could not do. The sale itself always went through (entity = the receipt). Each is read back by a derived finding.
  def('pos.sale_stock_late_replay', 'stock', 'normal', 'store', 'pos_sales_receipts', 'T-673'),
  def('pos.sale_stock_short', 'stock', 'normal', 'store', 'pos_sales_receipts', 'T-673'),
  def('pos.sale_stock_failed', 'stock', 'high', 'store', 'pos_sales_receipts', 'T-673'),
  def('pos.sale_stock_needs_setup', 'stock', 'normal', 'store', 'pos_sales_receipts', 'T-673'),
  // T-575 (row 462): a senior/PWD card number already used at this store within the repeat window; the sale went through (entity = the receipt). The details name receipts, never the card or the holder.
  def('pos.senior_id_repeat', 'order', 'high', 'store', 'pos_sales_receipts', 'T-575'),
  // T-576 (row 460): a line cancel / line discount went through with no manager PIN while the rule asks for one (the till was offline, or said so); a manager reviews it (entity = the line).
  def('pos.line_action_unapproved', 'order', 'high', 'store', 'table_session_lines', 'T-576'),
  // T-525: a manager replayed or discarded a quarantined tablet event (entity = the pos_events row). Server-only: the tablet never sends them.
  def('pos.event_replayed', 'order', 'normal', 'store', 'pos_events', 'T-525'),
  def('pos.event_discarded', 'order', 'high', 'store', 'pos_events', 'T-525'),
  // T-563: a carried-over event whose person could not be vouched for on the tablet it was made on is set aside for a manager (entity = that earlier pairing).
  def('pos_events.carry_over_refused', 'order', 'high', 'store', 'pos_tablet_pairings', 'T-563', { actor: 'system' }),
  // T-563 (audit P-004): a tablet that was replaced or paired back sent sales made under its earlier pairing of the SAME store (entity = that earlier pairing). Server-written, once per batch that stored anything.
  def('pos_events.carried_over', 'order', 'high', 'store', 'pos_tablet_pairings', 'T-563', { actor: 'system' }),
  // T-755 S2 (audit S-04): a batch held events the tablet said were made under an OFFLINE sign-in (entity = the pairing the events were made on). One row per batch and person; server-written; those events never self-approve a line action.
  def('pos_events.offline_actor', 'order', 'high', 'store', 'pos_tablet_pairings', 'T-755', { actor: 'system' }),
  // T-546: a manager or admin added a till, chose its tablet, or set its receipt printer (entity = the pos_terminals row). Written from the ERP screen only.
  def('pos.terminal_created', 'settings', 'normal', 'store', 'pos_terminals', 'T-546'),
  def('pos.terminal_linked', 'settings', 'normal', 'store', 'pos_terminals', 'T-546'),
  def('pos.terminal_printer_set', 'settings', 'normal', 'store', 'pos_terminals', 'T-546'),
  // T-533 S2: the one-time store setup load (and later T-535's screen) added a stand (entity = the pos_stands row) or set a discount preset (entity = the pos_discount_presets row; created or its value changed).
  def('pos.stand_added', 'settings', 'normal', 'store', 'pos_stands', 'T-533'),
  def('pos.discount_preset_set', 'settings', 'normal', 'store', 'pos_discount_presets', 'T-533'),
  // T-622: a named discount retired from the ERP screen (entity = the pos_discount_presets row; before = name, type, value). The row is kept: past sales name it.
  def('pos.discount_preset_retired', 'settings', 'normal', 'store', 'pos_discount_presets', 'T-622'),
  // T-627: a store charge (leftover, an extra griller) set from the ERP screen (entity = the pos_charge_presets row; created, or its amount / per-unit changed) or retired (the row is kept: past sales name it).
  def('pos.charge_preset_set', 'settings', 'normal', 'store', 'pos_charge_presets', 'T-627'),
  def('pos.charge_preset_retired', 'settings', 'normal', 'store', 'pos_charge_presets', 'T-627'),
  // T-633: a table number retired from the ERP Tables section (entity = the pos_stands row; before/after = number and status). The row is kept and the number is never reused.
  def('pos.stand_retired', 'settings', 'normal', 'store', 'pos_stands', 'T-633'),
  // T-655: a table's name set, changed or cleared from the Tables section (entity = the pos_stands row; before/after = { name }). Only a label: the number never changes.
  def('pos.stand_renamed', 'settings', 'normal', 'store', 'pos_stands', 'T-655'),
  // T-669 S2: a store's three refill timings saved or copied from another store (entity = the pos_stores row; before/after = the three numbers and whether they were set).
  def('pos.refill_timings_set', 'settings', 'normal', 'store', 'pos_stores', 'T-669'),
  // T-676: a store's "cashier tablets signed in at once" limit changed from Settings > Tablets (entity = the pos_stores row; before/after = { maxCashierSessions }).
  def('pos.cashier_session_limit_set', 'settings', 'normal', 'store', 'pos_stores', 'T-676'),
  // PR #419: a receipt reprinted from /pos/receipts (entity = the pos_sales_receipts row; after = { receiptId, receiptNo, copies }). Who and when come from the row.
  def('pos.receipt_reprinted', 'money', 'normal', 'store', 'pos_sales_receipts', 'T-419'),
  // T-627: a charge put on / taken off a table at the till (entity = the table_session_charges row). Money: it changes what the table owes. Payloads carry the name, unit amount and quantity.
  def('pos.charge_added', 'money', 'normal', 'store', 'table_session_charges', 'T-627'),
  def('pos.charge_removed', 'money', 'normal', 'store', 'table_session_charges', 'T-627'),
  // T-628: a table reservation (entity = the pos_reservations row): booked at the till, then its status moved (seated / cancelled / no_show / closed). Payloads carry the status and who.
  def('pos.reservation_created', 'order', 'normal', 'store', 'pos_reservations', 'T-628'),
  def('pos.reservation_status_set', 'order', 'normal', 'store', 'pos_reservations', 'T-628'),
  // T-628: money held for a reservation (entity = the pos_reservation_deposits row). Taken and applied are routine; a void, a refund and a keep each need a manager PIN and a reason, so they are high.
  def('pos.deposit_taken', 'money', 'normal', 'store', 'pos_reservation_deposits', 'T-628'),
  def('pos.deposit_applied', 'money', 'normal', 'store', 'pos_reservation_deposits', 'T-628'),
  def('pos.deposit_voided', 'money', 'high', 'store', 'pos_reservation_deposits', 'T-628'),
  def('pos.deposit_refunded', 'money', 'high', 'store', 'pos_reservation_deposits', 'T-628'),
  def('pos.deposit_kept', 'money', 'high', 'store', 'pos_reservation_deposits', 'T-628'),
  // T-635: slicer pay. The confirm / un-confirm of a slice record (store-scoped, entity = the production record) and a per-kg rate being set (org-level; entity = the rate row).
  def('production.slicing_confirmed', 'stock', 'normal', 'store', 'production_records', 'T-635'),
  def('production.slicing_unconfirmed', 'stock', 'normal', 'store', 'production_records', 'T-635'),
  def('slicer_rate.set', 'money', 'normal', 'org', 'slicer_pay_rates', 'T-635'),
  // T-629: the org's master list of payment options (entity = the payment_options row). Org-level (no store). A retire is the one that can stop a till taking a method, so it is high.
  def('payment_option.created', 'money', 'normal', 'org', 'payment_options', 'T-629'),
  def('payment_option.updated', 'money', 'normal', 'org', 'payment_options', 'T-629'),
  def('payment_option.retired', 'money', 'high', 'org', 'payment_options', 'T-629'),
  def('payment_option.reactivated', 'money', 'normal', 'org', 'payment_options', 'T-629'),
  // T-634: the org's master list of charges (entity = the charge_options row): added, its amount / per unit changed (every store follows), retired (refused while
  // any store has it on) or brought back. A store switching one on or off is pos.charge_preset_set / pos.charge_preset_retired (entity = its pos_charge_presets row).
  def('charge_option.created', 'settings', 'normal', 'org', 'charge_options', 'T-634'),
  def('charge_option.updated', 'settings', 'normal', 'org', 'charge_options', 'T-634'),
  def('charge_option.retired', 'settings', 'normal', 'org', 'charge_options', 'T-634'),
  def('charge_option.reactivated', 'settings', 'normal', 'org', 'charge_options', 'T-634'),
  // T-533 S1: a store's POS mode set or moved (off, test, live from a date, or the roll-back); entity = the pos_stores row. `high`: it decides whether real sales days come from the new POS.
  def('pos.store_mode_set', 'settings', 'high', 'store', 'pos_stores', 'T-533'),
  // T-531: the day close (the Z; entity = the pos_day_closes row, or the run id for the backlog), the ERP sales day it derives, and the December bridge to v1 (entity = the store).
  // Server-only: the tablet never sends them. A Z is money, so the 10-year class; a failed bridge is `high` (a day v1 does not have yet).
  // T-534 S2: a Convert (GCash cash-in / cash-out) recorded on the till, and one voided before the Z (entity = the pos_payment_conversions row). Payloads carry ids and amounts, never a note's text.
  def('pos.conversion_recorded', 'money', 'normal', 'store', 'pos_payment_conversions', 'T-534'),
  def('pos.conversion_voided', 'money', 'high', 'store', 'pos_payment_conversions', 'T-534'),
  // T-534 S3: a wrong payment method fixed before the Z (entity = the pos_tender_corrections row). The payload carries ids, the amount and the reason, never a reference number's text.
  def('pos.tender_corrected', 'money', 'high', 'store', 'pos_tender_corrections', 'T-534'),
  // T-623: a manager checked a wallet payment marked "to check" (entity = the pos_sales_receipt_payments row). The payload carries the receipt number, the amount and the tender, never a reference number's text.
  def('pos.payment_checked', 'money', 'normal', 'store', 'pos_sales_receipt_payments', 'T-623'),
  // T-534 S4: a refund of a paid receipt (entity = the pos_refunds row). The payload carries ids, amounts, the reason and the approver, never a wallet reference's text.
  def('pos.refund_recorded', 'money', 'high', 'store', 'pos_refunds', 'T-534'),
  def('pos.day_closed', 'money', 'high', 'store', 'pos_day_closes', 'T-531'),
  def('pos.day_closed_backlog', 'money', 'high', 'store', 'pos_day_closes', 'T-531'),
  def('pos.v1_bridge_sent', 'money', 'normal', 'store', 'stores', 'T-531'),
  def('pos.v1_bridge_failed', 'money', 'high', 'store', 'stores', 'T-531'),
  def('sales_day.derived_from_z', 'money', 'normal', 'store', 'sales_days', 'T-531'),
  def('create_tender', 'money', 'normal', 'store', 'tenders', 'T-375'),
  def('update_tender', 'money', 'normal', 'store', 'tenders', 'T-375'),
  def('reactivate_tender', 'money', 'normal', 'store', 'tenders', 'T-375'),
  def('retire_tender', 'money', 'normal', 'store', 'tenders', 'T-375'),
  def('edit_sales_day', 'money', 'high', 'store', 'sales_days', 'T-375'),
  def('reimport_sales_day', 'money', 'high', 'store', 'sales_days', 'T-375'),
  // T-396: the 06:00 Manila timer (or `--manual`) drafted a sales day from POS; the actor is the person who vouched for the store's link. Dotted: the catalogue only, never 0197's list.
  def('sales_day.auto_imported', 'money', 'normal', 'store', 'sales_days', 'T-396'),
  def('set_platform_sales', 'money', 'normal', 'store', 'sales_days', 'T-375'),
  def('dual_run.compare', 'money', 'normal', 'org', 'dual_run', 'T-392', { viewers: 'admin' }),
  def('dual_run.disposition', 'money', 'normal', 'store', 'dual_run_dispositions', 'T-392', { viewers: 'admin' }),
  // Legacy undotted action: old rows carry it (0197's list); reserved so nothing new writes it.
  def('master_data_load', 'data', 'high', 'org', 'organizations', 'T-391', { viewers: 'admin', reserved: true }),
  def('master_data.items_load', 'data', 'high', 'org', 'items', 'T-391', { viewers: 'admin' }),
  def('master_data.suppliers_load', 'data', 'high', 'org', 'suppliers', 'T-391', { viewers: 'admin' }),
  def('master_data.customers_load', 'data', 'high', 'org', 'customers', 'T-391', { viewers: 'admin' }),
  def('master_data.positions_load', 'data', 'high', 'org', 'positions', 'T-391', { viewers: 'admin' }),
  def('master_data.staff_load', 'data', 'high', 'org', 'staff', 'T-391', { viewers: 'admin' }),
  def('menu_category_create', 'menu_price', 'normal', 'org', 'menu_categories', 'T-401'),
  def('menu_category_edit', 'menu_price', 'normal', 'org', 'menu_categories', 'T-401'),
  def('menu_item_create', 'menu_price', 'normal', 'org', 'menu_items', 'T-401'),
  def('menu_item_edit', 'menu_price', 'normal', 'org', 'menu_items', 'T-401'),
  // T-722: a menu item's photo set, replaced or removed (the diner menu shows it). Org-scoped; ids only, never the image or its path.
  def('menu_item.photo_set', 'menu_price', 'normal', 'org', 'menu_item_photos', 'T-722'),
  def('menu_item.photo_removed', 'menu_price', 'normal', 'org', 'menu_item_photos', 'T-722'),
  def('menu_variant_create', 'menu_price', 'normal', 'org', 'menu_item_variants', 'T-401'),
  def('menu_variant_edit', 'menu_price', 'normal', 'org', 'menu_item_variants', 'T-401'),
  def('menu_offer_set', 'menu_price', 'high', 'store', 'menu_offers', 'T-401'),
  def('menu_offer_cancel', 'menu_price', 'high', 'store', 'menu_offers', 'T-401'),
  def('menu_offer_withdraw', 'menu_price', 'high', 'store', 'menu_offers', 'T-401'),
  def('menu_option_offer_cancel', 'menu_price', 'high', 'store', 'menu_option_offers', 'T-401'),
  def('production.recipe_create', 'stock', 'normal', 'org', 'production_recipes', 'T-413'),
  def('production.recipe_edit', 'stock', 'normal', 'org', 'production_recipes', 'T-413'),
  def('production.recipe_retire', 'stock', 'normal', 'org', 'production_recipes', 'T-413'),
  def('production.recipe_restore', 'stock', 'normal', 'org', 'production_recipes', 'T-413'),
  def('menu_depletion_rule_set', 'stock', 'high', 'org', 'menu_depletion_rules', 'T-401'),
  def('menu_depletion_rule_cancel', 'stock', 'high', 'org', 'menu_depletion_rules', 'T-401'),
  def('menu_item_request', 'menu_price', 'normal', 'store', 'menu_item_requests', 'T-401'),
  def('menu_item_request_approve', 'menu_price', 'normal', 'store', 'menu_item_requests', 'T-401'),
  def('menu_item_request_duplicate', 'menu_price', 'normal', 'store', 'menu_item_requests', 'T-401'),
  def('menu_item_request_reject', 'menu_price', 'normal', 'store', 'menu_item_requests', 'T-401'),
  def('menu_item_request_withdraw', 'menu_price', 'normal', 'store', 'menu_item_requests', 'T-401'),
  def('menu_option_group_create', 'menu_price', 'normal', 'org', 'menu_option_groups', 'T-401'),
  def('menu_option_group_edit', 'menu_price', 'normal', 'org', 'menu_option_groups', 'T-401'),
  def('menu_option_group_link', 'menu_price', 'normal', 'org', 'menu_option_group_links', 'T-401'),
  def('menu_option_group_unlink', 'menu_price', 'normal', 'org', 'menu_option_group_links', 'T-401'),
  // T-653: one flavour list; a package or refill's allowed flavours, and the "Use these flavours" merge.
  def('menu.flavours_allowed_set', 'menu_price', 'normal', 'org', 'menu_option_group_links', 'T-653'),
  def('menu.flavours_merged', 'menu_price', 'normal', 'org', 'menu_option_groups', 'T-653'),
  def('menu_option_value_create', 'menu_price', 'normal', 'org', 'menu_option_values', 'T-401'),
  def('menu_option_value_edit', 'menu_price', 'normal', 'org', 'menu_option_values', 'T-401'),
  def('menu_package_refills_set', 'menu_price', 'normal', 'org', 'menu_package_refills', 'T-401'),
  // T-651: one row per saved list on the Arrange menu screen (before and after are the id order).
  def('menu.categories_reordered', 'menu_price', 'normal', 'org', 'menu_categories', 'T-651'),
  def('menu.items_reordered', 'menu_price', 'normal', 'org', 'menu_items', 'T-651'),
  def('menu.variants_reordered', 'menu_price', 'normal', 'org', 'menu_item_variants', 'T-651'),
  def('menu.option_values_reordered', 'menu_price', 'normal', 'org', 'menu_option_values', 'T-651'),
  // S5 (Q3): the v1 usage seam. A link, an unlink, and a store's switch of usage source. Dotted: new, never in 0197's copy list.
  // T-685 retired the v1 link, the unlink, the usage-source switch and the usage auto-post: no code writes these now, so they are RESERVED (no caller); old rows in the audit log keep their labels.
  def('menu.pos_v1_link', 'stock', 'normal', 'store', 'menu_pos_v1_links', 'T-401', RES),
  def('menu.pos_v1_unlink', 'stock', 'normal', 'store', 'menu_pos_v1_links', 'T-401', RES),
  def('menu.usage_source_switch', 'stock', 'high', 'store', 'menu_usage_source_switches', 'T-401', RES),
  // S6: the usage tolerance band. The org setting and an item's override are admin-set; an out-of-band post a manager verified with a reason.
  def('menu.usage_tolerance_set', 'stock', 'normal', 'org', 'organizations', 'T-401'),
  def('menu.item_usage_tolerance_set', 'stock', 'normal', 'org', 'items', 'T-401'),
  def('stock.usage_tolerance_verified', 'stock', 'high', 'store', 'stock_usage_records', 'T-401'),
  // The system posted a pull-made usage draft itself (14:00 Manila the day after its business date); written by the usage auto-post job, never by a person.
  // The org's usage system person (the author of every POS-pull usage draft) was created, once, on first use (audit ruling A9).
  def('stock.usage_system_author_created', 'stock', 'normal', 'org', 'persons', 'T-401', { actor: 'system' }),
  // 22 Dec 2026: a physical count ran past its time limit and the system cancelled it (reason `expired`), freeing its rooms. One row per count; ids and the deadline only.
  // T-783: blank items the books still show, saved as 0 by "Save all".
  def('stock.count_zeros_saved', 'stock', 'normal', 'store', 'count_sessions', 'T-783'),
  def('stock.count_auto_cancelled', 'stock', 'normal', 'store', 'count_sessions', 'T-169', { actor: 'system' }),
  def('stock.usage_auto_posted', 'stock', 'normal', 'store', 'stock_usage_records', 'T-401', { actor: 'system', reserved: true }),
  // T-430: a recurring template was created (carries starts_on), resumed, or had its interval/anchor changed (the last two record dropped_due_dates).
  def('recurring.template_created', 'money', 'normal', 'store', 'recurring_expenses', 'T-430'),
  def('recurring.template_resumed', 'money', 'normal', 'store', 'recurring_expenses', 'T-430'),
  def('recurring.template_rescheduled', 'money', 'normal', 'store', 'recurring_expenses', 'T-430'),
  // Written by T-401's setOptionOffer (price / withdraw) but absent from 0197's copy list (a ternary the S1a scan missed). Dotted on purpose: never in 0197's list, so no row can carry the underscore form.
  def('menu.option_offer_set', 'menu_price', 'high', 'store', 'menu_option_offers', 'T-401'),
  def('menu.option_offer_withdraw', 'menu_price', 'high', 'store', 'menu_option_offers', 'T-401'),

  // ---- S2 (security events): live (T-402 S2 flipped them); the S3/S5 ones stay reserved ----
  def('auth.signin_succeeded', 'security', 'low', 'org', 'persons', 'T-402'),
  // Written reasons: `terminal_credential`, `not_a_firebase_credential`, `employment_ended`, `credential_revoked` (T-407: a KNOWN account that may not sign in). A bad token or an unknown identifier has no trustworthy org: one logger line, no row.
  def('auth.signin_refused', 'security', 'normal', 'org', 'persons', 'T-402', { actor: 'either' }),
  def('auth.pin_signin_succeeded', 'security', 'low', 'store', 'persons', 'T-402'),
  def('auth.pin_paused', 'security', 'high', 'store', 'stores', 'T-402', { actor: 'either' }),
  // T-416: the attempt that tripped a person's administrator-PIN cap (system-written; the person is the entity).
  def('auth.approval_pin_capped', 'security', 'high', 'org', 'persons', 'T-416', { actor: 'system' }),
  // T-416: an administrator cleared a person's cap.
  def('auth.approval_pin_cap_reset', 'security', 'high', 'org', 'persons', 'T-416'),
  // T-433: a charge let through over the customer's credit limit, with who and why.
  def('credit_limit.overridden', 'money', 'high', 'store', 'ar_charges', 'T-433'),
  // T-433: the pre-printed BIR booklet number set, changed or cleared on a trade order.
  def('trade_order.bir_invoice_set', 'money', 'normal', 'store', 'trade_orders', 'T-433'),
  def('auth.pin_stopped_for_day', 'security', 'critical', 'store', 'stores', 'T-402', { actor: 'either' }),
  def('session.ended', 'security', 'low', 'org', 'sessions', 'T-402'),
  def('session.ended_all', 'security', 'high', 'org', 'sessions', 'T-402', { actor: 'either' }),
  def('credential.linked', 'security', 'high', 'org', 'persons', 'T-402', ADMIN),
  def('credential.unlinked', 'security', 'high', 'org', 'persons', 'T-402', ADMIN),
  // T-759 (DEF-1065): one row for EVERY set-password link an administrator makes, first or new. Never the email, the uid or the link.
  def('credential.invite_link_made', 'security', 'high', 'org', 'persons', 'T-759', ADMIN),
  def('credential.pin_set', 'security', 'high', 'org', 'persons', 'T-402', ADMIN),
  // T-619 / DEF-920: a raised role retires the person's PIN; the system writes it when the role was assigned with no actor.
  def('credential.pin_reset_on_promotion', 'security', 'high', 'org', 'persons', 'T-619', { ...ADMIN, actor: 'either' }),
  // T-603 S1: a refused PIN set carries the employment's store, so it is store-scoped (an org-scoped row may not carry one).
  def('credential.pin_set_refused', 'security', 'high', 'store', 'persons', 'T-603', ADMIN),
  // T-659 S1: face clock-in. Enrolled = three captures stored after the person acknowledged the notice with their own passcode; revoked = every live template wiped.
  def('attendance.face_enrolled', 'security', 'high', 'store', 'persons', 'T-659', ADMIN),
  def('attendance.face_revoked', 'security', 'high', 'store', 'persons', 'T-659', ADMIN),
  def('attendance.face_notice_published', 'settings', 'normal', 'org', 'attendance_face_notices', 'T-659'),
  // T-659 S3: a manager decided a flagged or override camera clock-in (approved, or rejected so it does not count for pay); a manager OPENED a punch photo (or was refused: its own
  // transaction); the nightly retention purge (a count, system); a store was switched between the scanner and the camera. Entities are ids; no photo path, URL, score or vector anywhere.
  def('attendance.face_punch_approved', 'security', 'normal', 'store', 'attendance_punch_faces', 'T-659'),
  def('attendance.face_punch_rejected', 'security', 'high', 'store', 'attendance_punch_faces', 'T-659'),
  def('attendance.punch_photo_viewed', 'security', 'normal', 'store', 'attendance_punch_faces', 'T-659', ADMIN),
  def('attendance.punch_photo_view_refused', 'security', 'high', 'store', 'attendance_punch_faces', 'T-659', ADMIN),
  def('attendance.face_photos_purged', 'data', 'normal', 'org', 'attendance_punch_faces', 'T-659', { actor: 'system', viewers: 'admin' }),
  // T-659 S4 fix pass (BOSS-ruled names): the person acknowledged the face notice with their own passcode (entity = the person; after = noticeId + noticeVersion); a manager's override
  // passcode approved a camera clock-in at the moment it was recorded (entity = the face row; actor = the approving manager). Ids and a version only: no photo path, no vector.
  def('face.consent_given', 'security', 'normal', 'store', 'persons', 'T-659'),
  def('face.override_approved', 'security', 'normal', 'store', 'attendance_punch_faces', 'T-659'),
  def('attendance.clock_mode_changed', 'settings', 'high', 'store', 'store_attendance_config', 'T-659'),
  def('attendance.config_created', 'settings', 'high', 'store', 'store_attendance_config', 'T-771'),
  def('role.assigned', 'security', 'high', 'org', 'persons', 'T-402', ADMIN),
  // T-754 (S-02): a store added to or removed from one person's scope. entity_id = the person; store_id = the store; before/after = inScope.
  def('store_scope.granted', 'security', 'high', 'store', 'persons', 'T-754', ADMIN),
  def('store_scope.removed', 'security', 'high', 'store', 'persons', 'T-754', ADMIN),
  def('capability.granted', 'security', 'high', 'org', 'persons', 'T-402', ADMIN),
  // T-688: one permission taken away from ONE person (at one store, or org-wide), and given back. entity_id = the person; after = capability + store + reason.
  def('capability.blocked', 'security', 'high', 'org', 'persons', 'T-688', ADMIN),
  def('capability.unblocked', 'security', 'high', 'org', 'persons', 'T-688', ADMIN),
  // T-695: a hand-given permission taken off a person (entity_id = the person; after = capability + store + reason), a job default set or cleared (entity = the position; after = position + store +
  // capability + on), and one batch "Reset to job defaults" (after = batchId + reason + personIds + changes; every per-item row carries the same after.batchId).
  def('capability.grant_revoked', 'security', 'high', 'org', 'persons', 'T-695', ADMIN),
  def('position_default.set', 'settings', 'high', 'org', 'position_capability_defaults', 'T-695', ADMIN),
  def('permissions.reset_applied', 'security', 'high', 'org', 'persons', 'T-695', ADMIN),
  def('manager.elevated', 'security', 'critical', 'org', 'persons', 'T-402', { ...ADMIN, actor: 'either' }),
  def('security.authorize_denied', 'security', 'normal', 'org', 'persons', 'T-402', ADMIN),
  def('security.authorize_denied_summary', 'security', 'normal', 'org', 'persons', 'T-402', { ...ADMIN_RES, actor: 'system' }),
  def('security.event_replay_conflict', 'security', 'high', 'org', 'audit_log_event_keys', 'T-402', { actor: 'either' }),
  def('security.event_store_mismatch', 'security', 'high', 'store', 'stores', 'T-402', { actor: 'either' }),
  def('employment.created', 'staff', 'normal', 'store', 'employments', 'T-402'),
  def('employment.ended', 'staff', 'normal', 'store', 'employments', 'T-402'),
  // T-609: what ending an employment switched off (counts per kind: store scopes, grants, role, PIN, sessions). No ids, no PIN material.
  def('employment.access_revoked', 'security', 'high', 'store', 'employments', 'T-609'),
  // T-612: a person's ACCOUNT status moves (entity_id = the person; the store is the employment the button was pressed on). A suspend carries its reason and the sessions it ended.
  def('account.activated', 'security', 'normal', 'store', 'persons', 'T-612'),
  def('account.suspended', 'security', 'high', 'store', 'persons', 'T-612'),
  def('account.reinstated', 'security', 'normal', 'store', 'persons', 'T-612'),
  // T-434: a staff photo is changed on an EMPLOYMENT (the store's ID card). Photo VIEWS are deliberately not logged (every card load would flood it).
  def('staff_photo.set', 'staff', 'normal', 'store', 'employments', 'T-434'),
  def('staff_photo.replaced', 'staff', 'normal', 'store', 'employments', 'T-434'),
  def('staff_photo.removed', 'staff', 'normal', 'store', 'employments', 'T-434'),
  // T-434 / bible row 353: a signature belongs to the PERSON (entity_id = person id). Payloads carry NO file id, path or URL.
  // `viewed` / `view_refused` are every attempt to open it (DEF-668, signatures only); admin-read because who looked at a signature is itself sensitive.
  def('staff_signature.set', 'security', 'high', 'either', 'persons', 'T-434', { viewers: 'admin' }),
  def('staff_signature.replaced', 'security', 'high', 'either', 'persons', 'T-434', { viewers: 'admin' }),
  def('staff_signature.removed', 'security', 'high', 'either', 'persons', 'T-434', { viewers: 'admin' }),
  def('staff_signature.viewed', 'security', 'high', 'either', 'persons', 'T-434', { viewers: 'admin' }),
  def('staff_signature.view_refused', 'security', 'high', 'either', 'persons', 'T-434', { viewers: 'admin' }),
  // T-438 (bible row 360): a person renamed on the staff page (before/after displayName ONLY), and a hire that overrode the same-name guard.
  def('person.renamed', 'staff', 'normal', 'store', 'persons', 'T-438'),
  def('person.same_name_confirmed', 'staff', 'normal', 'store', 'persons', 'T-438'),
  def('employment.positions_set', 'staff', 'normal', 'store', 'employments', 'T-402'),
  def('position.reactivated', 'staff', 'normal', 'store', 'positions', 'T-402'),

  // ---- T-436: leave and absence tracking. Payloads carry person, dates and kind - NEVER the note (bible row 353) or a file id. ----
  def('leave.requested', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  def('leave.approved', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  // A super_admin approved their own leave: the one allowed exception to "nobody approves their own".
  def('leave.self_approved', 'staff', 'high', 'store', 'leave_requests', 'T-436'),
  def('leave.rejected', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  def('leave.cancelled', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  def('leave.recorded', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  def('leave.voided', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  // Approved or recorded with a pay mode other than the kind's default (a sixth SIL day as unpaid, a sick day as paid).
  def('leave.paid_override', 'staff', 'normal', 'store', 'leave_requests', 'T-436'),
  // Punches arrived on an approved, not-yet-paid leave date: the day is worked, not leave (written by the attendance recompute).
  def('leave.superseded_by_work', 'staff', 'normal', 'store', 'leave_requests', 'T-436', { actor: 'system' }),
  // A cap row set or changed. Org-wide defaults carry no store.
  def('leave_cap.changed', 'settings', 'normal', 'either', 'leave_caps', 'T-436'),
  def('leave_type.changed', 'settings', 'normal', 'org', 'leave_types', 'T-436'),
  // The year-end / final-pay cash payout of unused Service Incentive Leave was taken by a pay run or a separation.
  def('sil.commuted', 'money', 'normal', 'store', 'leave_commutations', 'T-436'),
  // A medical certificate was opened, or somebody tried and was refused. Admin-viewed: who looks at a certificate is itself sensitive.
  def('leave_document.viewed', 'security', 'normal', 'store', 'leave_requests', 'T-436', ADMIN),
  def('leave_document.view_refused', 'security', 'high', 'store', 'leave_requests', 'T-436', ADMIN),

  // ---- S3 (money / data steps before posting): the 15 S3_LIVE entries are live; expense.submitted/rejected, sales_day.reopened, remittance.confirmed and data.* stay reserved (no verb, C4/C5) ----
  def('expense.drafted', 'money', 'normal', 'store', 'expenses', 'T-402'),
  def('expense.submitted', 'money', 'normal', 'store', 'expenses', 'T-402', RES),
  def('expense.approved', 'money', 'normal', 'store', 'expenses', 'T-402'),
  def('expense.rejected', 'money', 'normal', 'store', 'expenses', 'T-402', RES),
  def('expense.voided', 'money', 'normal', 'store', 'expenses', 'T-402'),
  def('expense.batch_recorded', 'money', 'normal', 'store', 'expenses', 'T-502'),
  def('expense_budget.set', 'money', 'normal', 'store', 'expense_budgets', 'T-808'),
  def('expense_budget.removed', 'money', 'normal', 'store', 'expense_budgets', 'T-808'),
  def('sales_day.submitted', 'money', 'normal', 'store', 'sales_days', 'T-402'),
  def('sales_day.verified', 'money', 'normal', 'store', 'sales_days', 'T-402'),
  def('sales_day.reopened', 'money', 'normal', 'store', 'sales_days', 'T-402', RES),
  def('remittance.recorded', 'money', 'normal', 'store', 'remittances', 'T-402'),
  def('remittance.confirmed', 'money', 'normal', 'store', 'remittances', 'T-402', RES),
  def('cash_request.approved', 'money', 'normal', 'store', 'cash_requests', 'T-402'),
  def('cash_request.rejected', 'money', 'normal', 'store', 'cash_requests', 'T-402'),
  // T-414 R-AUTO: releasing a cash request at a store with no staff cash account creates one (actor = the releaser).
  def('money_account.created', 'money', 'normal', 'store', 'money_accounts', 'T-414'),
  def('money_account.v1_copied', 'money', 'normal', 'store', 'money_accounts', 'T-777'),
  def('ap_invoice.approved', 'money', 'normal', 'store', 'ap_invoices', 'T-402'),
  // T-475 S3: an admin verified the supplier invoice they logged themselves (written beside ap_invoice.approved).
  def('ap_invoice.self_verified', 'money', 'high', 'store', 'ap_invoices', 'T-475'),
  def('ap_payment.recorded', 'money', 'normal', 'store', 'ap_payments', 'T-402'),
  // T-569: live - the POS v2 data download writes it (store_id stays null: the store is in the details).
  def('data.export_downloaded', 'data', 'high', 'org', 'exports', 'T-402', ADMIN),
  def('data.bulk_import_applied', 'data', 'high', 'org', 'imports', 'T-402', RES),
  def('data.activity_log_exported', 'data', 'high', 'org', 'audit_log', 'T-402', ADMIN_RES),
  def('cutover.purge', 'data', 'critical', 'org', 'organizations', 'T-402', { ...ADMIN, actor: 'either' }),
  // T-398 S7b: a franchise company was onboarded (written in the FRANCHISOR's company, entity = the new company).
  def('onboard.franchise', 'data', 'high', 'org', 'organizations', 'T-398', ADMIN),
  // T-693 / T-694: a licensee company (a separate company that pays a percentage of its gross sales). Written in the LICENSOR's company, entity = the new company.
  def('onboard.licensee', 'data', 'high', 'org', 'organizations', 'T-694', ADMIN),
  // T-694: a half-set-up partner company was finished (which steps were missing and added).
  def('onboard.partner_resumed', 'data', 'high', 'org', 'organizations', 'T-694', ADMIN),
  def('licence.rate_set', 'settings', 'high', 'org', 'licence_rates', 'T-693', ADMIN),
  def('licence.billing_day_set', 'settings', 'normal', 'org', 'licence_agreements', 'T-693', ADMIN),
  def('licence.fee_prepared', 'money', 'high', 'org', 'licence_fee_invoices', 'T-693', ADMIN),
  def('licence.fee_voided', 'money', 'high', 'org', 'licence_fee_invoices', 'T-693', ADMIN),
  def('licence.sales_viewed', 'data', 'normal', 'org', 'licence_agreements', 'T-693', ADMIN),
  def('cutover.opening_entry', 'data', 'critical', 'org', 'organizations', 'T-402', { ...ADMIN, actor: 'either' }),
  def('cutover.step_completed', 'data', 'high', 'org', 'organizations', 'T-402', { ...ADMIN, actor: 'either' }),
  // T-783: the opening count of a store was locked (the zeros it wrote are named in the details) or unlocked.
  def('cutover.count_locked', 'data', 'high', 'org', 'organizations', 'T-783', ADMIN),
  def('cutover.count_unlocked', 'data', 'high', 'org', 'organizations', 'T-783', ADMIN),

  // ---- POS v2 (R3, v1 POS's 44 actions merged and graded; exceptions and control points only) ----
  def('pos.drawer_opened_no_sale', 'money', 'high', 'store', 'cash_drawers', 'T-402', POS),
  def('pos.drawer_counted', 'money', 'normal', 'store', 'cash_drawers', 'T-402', POS),
  def('pos.shift_closed', 'money', 'normal', 'store', 'pos_shifts', 'T-402', POS),
  def('pos.tender_changed_after_payment', 'money', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.tickets_voided', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.item_unvoided', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.discount_applied', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.discount_edited', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.bill_discount_applied', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.bill_discount_removed', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.statutory_discount_applied', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.statutory_discount_voided', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.item_marked_free', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.custom_charge_added', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.custom_charge_removed', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  def('pos.price_overridden', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.package_qty_overridden', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.receipt_edited', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.receipt_voided', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.receipt_refunded', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),
  def('pos.receipt_deleted', 'order', 'critical', 'store', 'pos_orders', 'T-402', POS),
  def('pos.guest_count_approved', 'order', 'normal', 'store', 'pos_orders', 'T-402', POS),
  // T-681 S4: no longer reserved; written when a cashier approves a package change (entity = the table session).
  def('pos.package_change_approved', 'order', 'normal', 'store', 'table_sessions', 'T-681'),
  def('pos.payment_completed', 'order', 'low', 'store', 'pos_orders', 'T-402', POS),
  def('pos.manager_override', 'order', 'high', 'store', 'pos_orders', 'T-402', POS),

  // ---- customer app v2 (R13: the diner password reset is in person, by a manager only; no self-service event) ----
  def('customer.password_reset_by_manager', 'security', 'high', 'store', 'diner_accounts', 'T-402', RES),
  def('customer.password_reset_refused', 'security', 'high', 'store', 'diner_accounts', 'T-402', RES),
  def('customer.signin_failed', 'security', 'normal', 'store', 'diner_accounts', 'T-402', { ...RES, actor: 'either' }),
  def('customer.account_created', 'security', 'normal', 'store', 'diner_accounts', 'T-402', { ...RES, actor: 'either' }),
  def('customer.account_locked', 'security', 'high', 'store', 'diner_accounts', 'T-402', { ...RES, actor: 'either' }),
  def('loyalty.points_earned', 'customer', 'normal', 'store', 'loyalty_points', 'T-402', LOYALTY),
  def('loyalty.points_redeemed', 'customer', 'normal', 'store', 'loyalty_points', 'T-402', LOYALTY),
  def('loyalty.points_transferred', 'customer', 'high', 'store', 'loyalty_points', 'T-402', LOYALTY),
  def('loyalty.points_adjusted', 'customer', 'high', 'store', 'loyalty_points', 'T-402', LOYALTY),
  def('loyalty.points_expired', 'customer', 'normal', 'store', 'loyalty_points', 'T-402', { reserved: true, actor: 'system' }),
  def('loyalty.session_linked', 'customer', 'low', 'store', 'loyalty_points', 'T-402', LOYALTY),

  // ---- T-779 (WO-15): shift checklists ----
  def('checklist.template_saved', 'settings', 'normal', 'store', 'checklist_templates', 'T-779'),
  def('checklist.submitted', 'staff', 'normal', 'store', 'checklist_reports', 'T-779'),
  def('checklist.sent_back', 'staff', 'normal', 'store', 'checklist_reports', 'T-779'),
  def('checklist.resubmitted', 'staff', 'normal', 'store', 'checklist_reports', 'T-779'),
  def('checklist.accepted', 'staff', 'normal', 'store', 'checklist_reports', 'T-779'),
]);

const BY_ACTION: ReadonlyMap<string, CatalogueEntry> = new Map(AUDIT_CATALOGUE.map((e) => [e.action, e]));

export function catalogueEntry(action: string): CatalogueEntry | undefined {
  return BY_ACTION.get(action);
}

/**
 * The build guard (Invariant 9). `written` = every action string a writer in the source tree passes. Returns the
 * problems found; `[]` is clean: no duplicate action, every written action catalogued and not reserved, every
 * non-reserved entry written somewhere, no reserved entry written.
 */
export function catalogueProblems(entries: readonly CatalogueEntry[], written: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.action)) problems.push(`duplicate catalogue entry: ${e.action}`);
    seen.add(e.action);
  }
  const byAction = new Map(entries.map((e) => [e.action, e]));
  for (const a of written) {
    const e = byAction.get(a);
    if (!e) problems.push(`written action is not in the catalogue: ${a}`);
    else if (e.reserved) problems.push(`reserved entry has a caller: ${a}`);
  }
  for (const e of entries) {
    if (!e.reserved && !written.has(e.action)) problems.push(`non-reserved entry has no caller: ${e.action}`);
  }
  return problems;
}
