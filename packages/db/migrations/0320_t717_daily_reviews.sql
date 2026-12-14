-- 0320 - T-717 S1: the stored daily review. Spec: docs/tasks/717-daily-ai-review.md. Hand-authored per ADR-012 s5.
-- Journal idx 320; `when` = 0319's (1813635107084) + 1 x 86400000 = 1813721507084.
--
-- WHAT IT ADDS
--   daily_reviews   one row per (organisation, Manila business day): the rule-found hits as produced (jsonb), and the AI summary columns (null until S3).
--                   The nightly job replaces the row on a re-run (unique org_id + business_day), so a re-read is free and idempotent.
--   scheduler_runs_job_check  restates the WHOLE list of 0309 and ADDS 'daily_review' (the nightly job; migration + schema/scheduler.ts list + SCHEDULER_JOBS together).
--   log_break_glass_approval is re-created with the new capability view_daily_review in its list (T-398 S6 pin: the list must equal CAPABILITIES); body identical to 0316.
-- GRANTS: shareat_app SELECT, INSERT and UPDATE of the replaceable columns (the job replaces a day in place); no DELETE. RLS same-org, FORCED.
-- No *_id column besides org_id, so no composite same-org FK is needed (nothing to add to rls/same-org-fk-exemptions.ts).
-- LOCK BUDGET: lock_timeout 5s first; one new, empty table; the scheduler_runs CHECK is re-added NOT VALID then VALIDATEd (a scan of a small table).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "daily_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"business_day" date NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"hits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text,
	"model" text,
	"cost" numeric(14,4),
	"status" text DEFAULT 'rules_only' NOT NULL,
	CONSTRAINT "daily_reviews_status_check" CHECK ("status" IN ('rules_only', 'ai_summarised', 'ai_failed')),
	CONSTRAINT "daily_reviews_hits_array_check" CHECK (jsonb_typeof("hits") = 'array'),
	CONSTRAINT "daily_reviews_cost_check" CHECK ("cost" IS NULL OR "cost" >= 0),
	CONSTRAINT "daily_reviews_cost_finite_check" CHECK ("cost" > '-Infinity'::numeric AND "cost" < 'Infinity'::numeric),
	CONSTRAINT "daily_reviews_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "daily_reviews_org_day_key" ON "daily_reviews" ("org_id", "business_day");
--> statement-breakpoint
ALTER TABLE "daily_reviews" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "daily_reviews" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "daily_reviews_org_isolation" ON "daily_reviews" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "daily_reviews" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("generated_at", "hits", "summary", "model", "cost", "status") ON "daily_reviews" TO "shareat_app";
--> statement-breakpoint
ALTER TABLE "scheduler_runs" DROP CONSTRAINT "scheduler_runs_job_check";
--> statement-breakpoint
ALTER TABLE "scheduler_runs" ADD CONSTRAINT "scheduler_runs_job_check"
	CHECK ("job" IN ('depreciation', 'amortisation', 'attendance_sweep', 'mirror_publish', 'inbox_relay',
	                 'order_wastage_backstop', 'finding_observation', 'budget_reissue', 'recurring_expenses',
	                 'orphan_file_sweep', 'fiscal_period_seed', 'usage_auto_post', 'pos_day_import', 'pos_receipt_bridge', 'inter_entity_reconcile',
	                 'sold_out_day_start', 'daily_review')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "scheduler_runs" VALIDATE CONSTRAINT "scheduler_runs_job_check";
--> statement-breakpoint
-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-717 adds view_daily_review. Body identical to 0316 otherwise (grants survive CREATE OR REPLACE).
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
		'manage_licensee_agreements', 'view_daily_review'])) THEN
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
