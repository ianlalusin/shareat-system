-- 0322 - T-725 R0: the v1 -> v2 replay harness - its runs, its link table and its actor row, and the capability run_legacy_replay.
-- Spec: docs/tasks/725-replay-harness.md. Hand-authored per ADR-012 s5.
-- Journal idx 322; `when` = 0320's (1813721507084) + 2 x 86400000 = 1813894307084. 0321 is T-724's (pos_v1_store_links.v1_last_day, PR #499): this file does not depend on it.
-- NUMBER MAY BE RENUMBERED AT MERGE: the capability list inside log_break_glass_approval below is restated from 0320's; whichever migration merges last must carry every
-- capability added by the ones before it (T-398 S6 pin: the list must equal CAPABILITIES).
--
-- WHAT IT ADDS
--   v1_replay_runs   one row per replay or wipe command (who, kinds, stores, dates, mode, status, counts).
--   v1_replay_links  one row per v1 record the replay judged: landed (the v2 document it made, polymorphic v2_table + v2_id, no FK) or refused (a plain reason).
--                    UNIQUE (org_id, kind, v1_path). v1_amount is the record's money in v1 (pesos, two decimals) for the match report.
--   v1_replay_settings  one row per org: the stored id of the replay actor person (identified by this id, never by display name - an audit blocker: anyone who could
--                    enrol or rename a person could otherwise take the name). Same-org FK to persons. Written once by ensureReplayActor; never updated or deleted.
--   log_break_glass_approval is re-created with run_legacy_replay in its list; body identical to 0320 otherwise.
-- GRANTS: shareat_app: runs SELECT, INSERT, UPDATE (the run is finished in place); links SELECT, INSERT, UPDATE (a refused record is judged again, a landed one is
--   flagged changed) and DELETE (a wipe clears the links it owns); settings SELECT, INSERT. RLS same-org, FORCED, on all three.
-- LOCK BUDGET: lock_timeout 5s first; three new, empty tables; no existing table is rewritten.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "v1_replay_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"kinds" text[] NOT NULL,
	"store_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"date_from" date NOT NULL,
	"date_to" date NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"counts" jsonb,
	CONSTRAINT "v1_replay_runs_mode_check" CHECK ("mode" IN ('replay', 'wipe')),
	CONSTRAINT "v1_replay_runs_status_check" CHECK ("status" IN ('running', 'succeeded', 'failed')),
	CONSTRAINT "v1_replay_runs_dates_check" CHECK ("date_from" <= "date_to"),
	CONSTRAINT "v1_replay_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_runs_started_by_persons_id_fk" FOREIGN KEY ("started_by") REFERENCES "persons" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_runs_started_by_same_org_fk" FOREIGN KEY ("org_id", "started_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_runs_org_id_id_unique" UNIQUE ("org_id", "id")
);
--> statement-breakpoint
CREATE INDEX "v1_replay_runs_org_started_idx" ON "v1_replay_runs" ("org_id", "started_at");
--> statement-breakpoint
CREATE TABLE "v1_replay_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"store_id" uuid,
	"business_date" date,
	"v1_path" text NOT NULL,
	"v1_hash" text NOT NULL,
	"state" text NOT NULL,
	"v2_table" text,
	"v2_id" uuid,
	"reason" text,
	"v1_amount" numeric(14,2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "v1_replay_links_state_check" CHECK ("state" IN ('landed', 'refused')),
	CONSTRAINT "v1_replay_links_state_shape_check" CHECK (
		("state" = 'landed' AND "v2_table" IS NOT NULL AND "v2_id" IS NOT NULL)
		OR ("state" = 'refused' AND "v2_table" IS NULL AND "v2_id" IS NULL AND "reason" IS NOT NULL)),
	CONSTRAINT "v1_replay_links_v1_path_not_blank_check" CHECK (btrim("v1_path") <> ''),
	CONSTRAINT "v1_replay_links_v1_amount_finite_check" CHECK ("v1_amount" > '-Infinity'::numeric AND "v1_amount" < 'Infinity'::numeric),
	CONSTRAINT "v1_replay_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_links_run_id_v1_replay_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "v1_replay_runs" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_links_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_links_run_id_same_org_fk" FOREIGN KEY ("org_id", "run_id") REFERENCES "v1_replay_runs" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_links_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "v1_replay_links_org_kind_path_key" ON "v1_replay_links" ("org_id", "kind", "v1_path");
--> statement-breakpoint
CREATE INDEX "v1_replay_links_org_kind_date_idx" ON "v1_replay_links" ("org_id", "kind", "business_date");
--> statement-breakpoint
CREATE INDEX "v1_replay_links_v2_idx" ON "v1_replay_links" ("org_id", "v2_table", "v2_id");
--> statement-breakpoint
CREATE TABLE "v1_replay_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"actor_person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "v1_replay_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_settings_actor_person_id_persons_id_fk" FOREIGN KEY ("actor_person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_replay_settings_actor_person_id_same_org_fk" FOREIGN KEY ("org_id", "actor_person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
ALTER TABLE "v1_replay_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "v1_replay_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "v1_replay_runs_org_isolation" ON "v1_replay_runs" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "v1_replay_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "v1_replay_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "v1_replay_links_org_isolation" ON "v1_replay_links" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "v1_replay_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "v1_replay_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "v1_replay_settings_org_isolation" ON "v1_replay_settings" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "v1_replay_runs" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "v1_replay_links" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON "v1_replay_settings" TO "shareat_app";
--> statement-breakpoint
-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-725 adds run_legacy_replay. Body identical to 0320 otherwise (grants survive CREATE OR REPLACE).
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
		'run_legacy_replay'])) THEN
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
