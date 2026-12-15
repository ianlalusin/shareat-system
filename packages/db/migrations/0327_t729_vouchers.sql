-- 0327 - T-729: one-time promo and complaint vouchers (a free item, booked as marketing cost). Spec: docs/tasks/729-promo-and-complaint-vouchers.md S1. Hand-authored per ADR-012 s5.
-- Journal idx 327 (0324 is T-727, 0325 T-728, 0326 T-730); `when` = 0326's (1814239907084) + 1 x 86400000 = 1814326307084.
-- Renumbered from 0325 at the merge with main. The capability list inside log_break_glass_approval below is restated from 0324's (0325/0326 do not touch it); whichever migration merges last must carry every
-- capability of the ones before it (the T-398 S6 pin test fails until the list equals CAPABILITIES).
--
-- WHAT IT ADDS
--   voucher_batches            one issue run: reason (promo | complaint), a name, the ONE free a-la-carte item, the stores it works at (null = every store), the expiry. Never edited.
--   vouchers                   one row per code. Stored status active | used | cancelled; "expired" is DERIVED (active and now() > the batch's expires_at), never stored (spec ruling 3).
--                              The code is 8 characters from ABCDEFGHJKLMNPQRSTUVWXYZ23456789, unique per organisation (ruling 4). The used_* columns are all set iff status = 'used'
--                              and all cleared when an unpaid void frees the voucher (ruling 5). One voucher sits on at most one bill line (partial unique on used_line_id). used_line_id has NO foreign key: vouchers and table_session_lines are both purged at cutover and table_session_lines.voucher_id already points back, so a second FK would be a cycle the purge cannot order (NO_FK_REFERENCES).
--   table_session_lines.voucher_id   the voucher a free line was redeemed with (set at insert, frozen afterwards by the existing line guard). Plain FK + index, NOT unique: a
--                              freed voucher is used again on a new line while the old (cancelled) line keeps its voucher_id as history; "one live line per voucher" is held by vouchers_used_line_key.
--   voucher_batches_item_check trigger   the batch's item must be an a-la-carte menu item of the same organisation (a package or a refill is refused, 23514).
--   manage_vouchers            capability, super admin only (the owner). OWNER BACKFILL below (B0327, same shape as B0284), and log_break_glass_approval re-created with the capability list.
-- GRANTS to shareat_app: voucher_batches SELECT, INSERT (never edited). vouchers SELECT, INSERT and UPDATE of the status / used_* / cancelled_* columns only (code, batch, org never change).
-- RLS: both tables org_id = app_current_org(), ENABLE + FORCE. Composite same-org FKs from birth.
-- LOCK BUDGET: lock_timeout 5s first; two new empty tables, one nullable ADD COLUMN (metadata only), one index on table_session_lines (a pilot table, a few thousand rows), one trigger function.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "voucher_batches" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"name" text NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"store_ids" uuid[],
	"expires_at" timestamp with time zone NOT NULL,
	"issued_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_batches_reason_check" CHECK ("reason" IN ('promo', 'complaint')),
	CONSTRAINT "voucher_batches_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "voucher_batches_expiry_check" CHECK ("expires_at" > "created_at"),
	CONSTRAINT "voucher_batches_stores_check" CHECK ("store_ids" IS NULL OR cardinality("store_ids") >= 1)
);
--> statement-breakpoint
CREATE TABLE "vouchers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"code" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"used_store_id" uuid,
	"used_session_id" uuid,
	"used_line_id" uuid,
	"used_by" uuid,
	"used_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vouchers_code_check" CHECK ("code" ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$'),
	CONSTRAINT "vouchers_status_check" CHECK ("status" IN ('active', 'used', 'cancelled')),
	CONSTRAINT "vouchers_used_shape_check" CHECK (
		("status" = 'used') = ("used_store_id" IS NOT NULL AND "used_session_id" IS NOT NULL AND "used_line_id" IS NOT NULL AND "used_by" IS NOT NULL AND "used_at" IS NOT NULL)
		AND ("status" = 'used' OR ("used_store_id" IS NULL AND "used_session_id" IS NULL AND "used_line_id" IS NULL AND "used_by" IS NULL AND "used_at" IS NULL))
	),
	CONSTRAINT "vouchers_cancelled_shape_check" CHECK (("status" = 'cancelled') = ("cancelled_by" IS NOT NULL AND "cancelled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD COLUMN "voucher_id" uuid;
--> statement-breakpoint

ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_item_same_org_fk" FOREIGN KEY ("org_id", "menu_item_id") REFERENCES "menu_items" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_issued_by_same_org_fk" FOREIGN KEY ("org_id", "issued_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_org_code_key" UNIQUE ("org_id", "code");
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_batch_same_org_fk" FOREIGN KEY ("org_id", "batch_id") REFERENCES "voucher_batches" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_used_store_same_org_fk" FOREIGN KEY ("org_id", "used_store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_used_session_same_store_fk" FOREIGN KEY ("used_store_id", "used_session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_used_by_same_org_fk" FOREIGN KEY ("org_id", "used_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_cancelled_by_same_org_fk" FOREIGN KEY ("org_id", "cancelled_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "vouchers" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_voucher_same_org_fk" FOREIGN KEY ("org_id", "voucher_id") REFERENCES "vouchers" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_used_line_key" ON "vouchers" ("used_line_id") WHERE "used_line_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "vouchers_batch_idx" ON "vouchers" ("batch_id", "status");
--> statement-breakpoint
CREATE INDEX "vouchers_used_session_idx" ON "vouchers" ("used_session_id") WHERE "used_session_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "voucher_batches_org_idx" ON "voucher_batches" ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX "table_session_lines_voucher_idx" ON "table_session_lines" ("voucher_id") WHERE "voucher_id" IS NOT NULL;
--> statement-breakpoint

-- The batch's item must be a-la-carte (a package or a refill cannot be given away free; ruling 1). The item's type is fixed at creation in practice, so the check at issue is enough.
CREATE FUNCTION "voucher_batches_item_check"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
	t text;
BEGIN
	SELECT m."item_type" INTO t FROM "menu_items" m WHERE m."org_id" = NEW."org_id" AND m."id" = NEW."menu_item_id";
	IF t IS DISTINCT FROM 'a_la_carte' THEN
		RAISE EXCEPTION 'A voucher gives away one a-la-carte menu item; a package or a refill cannot be a voucher item.' USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE TRIGGER "voucher_batches_item_check" BEFORE INSERT ON "voucher_batches" FOR EACH ROW EXECUTE FUNCTION "voucher_batches_item_check"();
--> statement-breakpoint

ALTER TABLE "voucher_batches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "voucher_batches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "voucher_batches_org_isolation" ON "voucher_batches" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "vouchers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vouchers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "vouchers_org_isolation" ON "vouchers" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

GRANT SELECT, INSERT ON "voucher_batches", "vouchers" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "used_store_id", "used_session_id", "used_line_id", "used_by", "used_at", "cancelled_by", "cancelled_at") ON "vouchers" TO "shareat_app";
--> statement-breakpoint

-- The owner BACKFILL for manage_vouchers, the tenth super-admin-only capability (same shape and reasoning as B0284): SUPER_ADMIN_ONLY_CAPABILITIES is materialised as person_grants once, at
-- createFirstAdmin, so an organisation created before today holds nine. Every existing OWNER (an active admin holding all NINE current super-admin-only grants) is granted the tenth.
-- Idempotent. Test: packages/db/tests/integration/t729-voucher-backfill.test.ts runs the block between the B0327 markers in a rolled-back transaction.
-- B0327:begin
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "person_grants" ("person_id", "grant_name", "granted_by", "grant_source")
SELECT g."person_id", 'manage_vouchers', NULL, 'owner'
  FROM "person_grants" g
 WHERE g."revoked_at" IS NULL
   AND g."grant_name" IN ('approve_item', 'post_journal_entry', 'cross_org_access', 'view_franchise_sales', 'unlink_store_from_pos', 'verify_own_sales_day', 'add_menu_item', 'pair_menu_dayparts', 'manage_ai_hub')
   AND EXISTS (SELECT 1 FROM "person_roles" r
                WHERE r."person_id" = g."person_id" AND r."role" = 'admin' AND r."revoked_at" IS NULL)
   AND NOT EXISTS (SELECT 1 FROM "person_grants" u
                    WHERE u."person_id" = g."person_id" AND u."grant_name" = 'manage_vouchers'
                      AND u."revoked_at" IS NULL AND u."store_id" IS NULL)
 GROUP BY g."person_id"
HAVING count(DISTINCT g."grant_name") = 9;
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0327:end
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-729 adds manage_vouchers. Body identical to 0324 otherwise (grants survive CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION "log_break_glass_approval"("p_person" uuid, "p_capability" text, "p_store" uuid) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_agreement uuid;
	v_org uuid;
	v_franchisor uuid;
	v_name text;
	v_store uuid;
BEGIN
	IF p_person IS NULL THEN
		RETURN false;
	END IF;
	SELECT f."id", f."org_id", f."franchisor_org_id" INTO v_agreement, v_org, v_franchisor FROM "franchise_agreements" f WHERE f."franchisor_person_id" = p_person;
	IF NOT FOUND OR v_org IS DISTINCT FROM app_current_org() THEN
		RETURN false;
	END IF;
	-- Only the franchisor's own person logs his own approval: the caller's signed-in person must BE p_person (audit A1). Nobody else can write a row in his name.
	IF nullif(current_setting('app.person_id', true), '')::uuid IS DISTINCT FROM p_person THEN
		RAISE EXCEPTION 'Only the franchisor person himself can log his own approval.' USING ERRCODE = '42501';
	END IF;
	IF p_capability IS NULL OR NOT (p_capability = ANY (ARRAY[
		'record_sale', 'submit_sales_day', 'verify_sales_day', 'void_sales_day',
		'record_statutory_discount', 'void_statutory_discount', 'approve_pos_correction', 'accept_remittance',
		'record_till_count', 'resolve_till_variance', 'transfer_funds', 'create_expense',
		'edit_own_expense', 'edit_any_expense', 'void_expense', 'approve_expense',
		'record_stock_movement', 'adjust_inventory', 'record_wastage', 'charge_staff_for_discrepancy',
		'transfer_stock', 'void_transfer', 'record_supplier_return', 'void_supplier_return',
		'apply_supplier_credit', 'record_customer_return', 'void_customer_return', 'apply_customer_credit',
		'refund_customer', 'confirm_receipt', 'resolve_trade_discrepancy', 'set_item_threshold',
		'post_order_message', 'place_branch_order', 'fulfil_branch_order', 'dispatch_branch_order',
		'manage_locations', 'receive_delivery', 'allow_over_receipt', 'post_usage',
		'void_usage_record', 'open_count_session', 'commit_count', 'approve_supplier',
		'approve_buyer', 'set_credit_limit', 'manage_expense_budgets', 'manage_recurring_expenses',
		'override_credit_limit', 'record_ap_payment', 'record_ar_collection', 'write_off_receivable',
		'run_cutover', 'manage_items', 'approve_item', 'record_supplier_invoice',
		'verify_supplier_invoice', 'void_supplier_invoice', 'create_wholesale_order', 'dispatch_wholesale_order',
		'view_financial_reports', 'view_trial_balance', 'reverse_entry', 'close_period',
		'override_period_lock', 'create_missing_period', 'book_missed_month', 'post_journal_entry',
		'enrol_staff', 'manage_users', 'manage_stores', 'grant_capability',
		'manage_attendance', 'view_leave_document', 'set_pay_rate', 'run_payroll',
		'manage_payroll_rates', 'remit_statutory', 'view_staff_signature', 'pair_pos_tablet', 'provision_clock_terminal',
		'manage_store_settings', 'set_cash_policy', 'set_channel_payout', 'manage_price_lists',
		'view_menu', 'add_menu_item', 'manage_menu', 'request_menu_item',
		'set_menu_price', 'set_menu_depletion', 'switch_usage_source', 'manage_commissary_offerings',
		'manage_commissary_map', 'manage_fixed_assets', 'run_depreciation', 'manage_prepaid_items',
		'run_amortisation', 'manage_chart_of_accounts', 'post_production', 'edit_posted_production',
		'void_production', 'record_order_wastage', 'resolve_order_wastage', 'charge_staff_for_wastage',
		'reverse_auto_charge', 'manage_recipes', 'manage_pos_map', 'request_pos_map',
		'decide_pos_map_request', 'finalize_pos_usage_pull', 'unlink_store_from_pos', 'verify_own_sales_day',
		'view_activity_log', 'view_activity_log_restricted', 'verify_own_supplier_invoice', 'cross_org_access',
		'view_franchise_sales', 'view_franchise_access_log', 'approve_item_request',
		'upload_settlement_files', 'edit_platform_store_code', 'edit_loan_repayment_amount', 'pair_menu_dayparts',
		'request_pos_refill', 'serve_pos_ticket', 'confirm_pos_heads',
		'manage_business_rules',
		'manage_document_templates', 'issue_documents', 'view_documents',
		'manage_ai_hub',
		'use_ask_erp',
		'manage_social_channels', 'reply_social_messages',
		'record_salary_advance',
		'manage_licensee_agreements', 'view_daily_review',
		'run_legacy_replay',
		'manage_customer_app',
		'manage_vouchers'])) THEN
		RAISE EXCEPTION 'That is not a known capability, so no approval was logged.' USING ERRCODE = '22023';
	END IF;
	SELECT p."display_name" INTO v_name FROM "persons" p WHERE p."id" = p_person AND p."org_id" = v_org;
	SELECT s."id" INTO v_store FROM "stores" s WHERE s."id" = p_store AND s."org_id" = v_org;
	INSERT INTO "franchise_access_log" ("org_id", "franchisor_org_id", "agreement_id", "what", "franchisee_person_id", "person_name", "store_id", "capability")
	VALUES (v_org, v_franchisor, v_agreement, 'break_glass_approval', p_person, v_name, v_store, p_capability);
	RETURN true;
END;
$$;
--> statement-breakpoint
RESET lock_timeout;
