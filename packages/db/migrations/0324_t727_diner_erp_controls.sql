-- 0324 - T-727 (diner app slice C6): the ERP controls for the customer app. Spec: docs/tasks/727-diner-erp-controls.md. Hand-authored per ADR-012 s5.
-- Journal idx 324 (0323 is T-721); `when` = 0323's (1813980707084) + 1 x 86400000 = 1814067107084.
-- NUMBER MAY BE RENUMBERED AT MERGE (T-722 / T-726 may claim 0324 too): the capability list inside log_break_glass_approval below is restated from 0322's; whichever
-- migration merges last must carry every capability of the ones before it (the T-398 S6 pin test fails until the list equals CAPABILITIES).
--
-- WHAT IT ADDS
--   pos_stores.diner_app_enabled   boolean NOT NULL DEFAULT false. The STORE's switch for the diner app. The app works at a store only when the org switch (business rule
--                                  customer.app_enabled) AND this switch are on AND pos_stores.mode is test or live.
--   charge_options.is_griller      boolean NOT NULL DEFAULT false. Marks the ONE charge that is the "griller" (staff confirm a griller is free before it is added; the diner app's
--                                  Add griller button uses its price). Partial unique index: one ACTIVE griller charge per org.
--   stored_files_purpose_check     widened with 'diner_banner' (0299 pattern: DROP, ADD NOT VALID, VALIDATE).
--   diner_banners                  the store's promo banners the diner app shows once per session (v1 "flash ads"): an image (stored_files), what a tap does (close | open a link), active, order.
--   log_break_glass_approval       re-created with manage_customer_app in its capability list (body identical to 0322 otherwise).
-- GRANTS (ADR-012 s5 4a)
--   shareat_app    pos_stores UPDATE (diner_app_enabled); charge_options UPDATE (is_griller); diner_banners SELECT, INSERT, UPDATE (stored_file_id, click_behavior, link_url, active, sort_order,
--                  updated_by, updated_at) - never DELETE (a banner is set inactive, the row is kept).
--   shareat_diner  pos_stores SELECT (diner_app_enabled) added to its column list (the join checks the store's switch). NOTHING on diner_banners and NOTHING on stored_files: the diner
--                  reads banners through a server function under the system principal that returns short-lived signed URLs (staff face photos live in stored_files, T-659).
-- RLS: diner_banners org_id = app_current_org(), ENABLE + FORCE. Composite same-org FKs from birth.
-- LOCK BUDGET: lock_timeout 5s first; two ADD COLUMN with constant defaults (metadata only, PG 11+), one new empty table, one CHECK swap on stored_files validated after (a few thousand rows),
--   one index on charge_options (a handful of rows), a function replace.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_stores" ADD COLUMN "diner_app_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "charge_options" ADD COLUMN "is_griller" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "charge_options_one_griller_key" ON "charge_options" ("org_id") WHERE "is_griller" AND "status" = 'active';
--> statement-breakpoint

ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_purpose_check" CHECK ("purpose" IN ('receipt_photo', 'ar_collection_proof', 'memo_document', 'wastage_dispute', 'onboarding_document', 'staff_photo', 'staff_signature', 'leave_document', 'channel_settlement_file', 'staff_deduction_agreement', 'punch_photo', 'diner_banner')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "stored_files" VALIDATE CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint

CREATE TABLE "diner_banners" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"stored_file_id" uuid NOT NULL,
	"click_behavior" text NOT NULL,
	"link_url" text,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "diner_banners_click_behavior_check" CHECK ("click_behavior" IN ('close', 'link')),
	CONSTRAINT "diner_banners_link_shape_check" CHECK (("click_behavior" = 'link') = ("link_url" IS NOT NULL)),
	CONSTRAINT "diner_banners_link_url_check" CHECK ("link_url" IS NULL OR ("link_url" ~ '^https://[^[:space:]]+$' AND char_length("link_url") <= 500)),
	CONSTRAINT "diner_banners_sort_order_check" CHECK ("sort_order" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_stored_file_id_stored_files_id_fk" FOREIGN KEY ("stored_file_id") REFERENCES "stored_files" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_created_by_persons_id_fk" FOREIGN KEY ("created_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_updated_by_persons_id_fk" FOREIGN KEY ("updated_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_stored_file_id_same_org_fk" FOREIGN KEY ("org_id", "stored_file_id") REFERENCES "stored_files" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_banners" ADD CONSTRAINT "diner_banners_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "diner_banners_store_idx" ON "diner_banners" ("store_id", "active", "sort_order");
--> statement-breakpoint
CREATE INDEX "diner_banners_file_idx" ON "diner_banners" ("stored_file_id");
--> statement-breakpoint

ALTER TABLE "diner_banners" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "diner_banners" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "diner_banners_org_isolation" ON "diner_banners" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

GRANT UPDATE ("diner_app_enabled") ON "pos_stores" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("is_griller") ON "charge_options" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON "diner_banners" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("stored_file_id", "click_behavior", "link_url", "active", "sort_order", "updated_by", "updated_at") ON "diner_banners" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT ("diner_app_enabled") ON "pos_stores" TO "shareat_diner";
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-727 adds manage_customer_app. Body identical to 0322 otherwise (grants survive CREATE OR REPLACE).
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
		'manage_customer_app'])) THEN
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
