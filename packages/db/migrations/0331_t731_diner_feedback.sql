-- 0331 - T-731 (diner app slice C5): diner feedback, one per device per table visit. Spec: docs/tasks/731-diner-feedback.md. Hand-authored per ADR-012 s5.
-- Journal idx 331 (0330 is T-723); `when` = 0330's (1814585507084) + 1 x 86400000 = 1814671907084.
-- Renumbered 0327 -> 0331 at merge (T-729/T-722/T-726/T-723 took 0327-0330): the capability list inside log_break_glass_approval below is restated from 0327's (incl. manage_vouchers); whichever migration merges last must carry every capability of the
-- ones before it (the T-398 S6 pin test fails until the list equals CAPABILITIES).
--
-- WHAT IT ADDS
--   diner_feedback              one row per device per table visit: rating 1-5, optional suggestion (<= 1000) and name (<= 80), the Manila business day, an `alert` flag (the rating was at or under
--                               the business rule customer.feedback_alert_max_stars when it was filed) and who acknowledged the alert and when. UNIQUE (session_id, participant_id) WHERE participant_id IS
--                               NOT NULL = one feedback per phone; another phone at the table has its own participant row. participant_id is NULLed by the lobby purge when it purges the participant.
--   diner_participants          UNIQUE (session_id, id) so diner_feedback can carry a same-session composite FK to it.
--   pos_stores.google_review_url  the store's Google review link a happy diner is offered (https only, <= 500). Business rules hold numbers only and are per company, so a per-store link lives on the store.
--   log_break_glass_approval    re-created with manage_diner_feedback in its capability list (body identical to 0327 otherwise).
-- GRANTS (ADR-012 s5 4a)
--   shareat_app    diner_feedback SELECT, INSERT, UPDATE (participant_id, alert_acknowledged_by, alert_acknowledged_at) - never DELETE; pos_stores UPDATE (google_review_url).
--   shareat_diner  diner_feedback SELECT (id, org_id, store_id, session_id, participant_id, rating) - enough to know "I already sent one" and with what stars; never the suggestion or name -
--                  and INSERT (org_id, store_id, session_id, participant_id, rating, suggestion, name, alert); pos_stores SELECT (google_review_url) added to its column list.
-- RLS: org_id = app_current_org(), ENABLE + FORCE (the diner role gets its org from app.org_id exactly as the staff role does). PLUS a RESTRICTIVE insert policy for shareat_diner only: the row's
--   participant must be a live (not revoked, not purged) participant of the very session, store and org the row names, so a phone cannot file feedback against a table it never joined.
-- LOCK BUDGET: lock_timeout 5s first; one ADD COLUMN (nullable, metadata only), one new empty table, one unique constraint on diner_participants (a handful of rows per open table), GRANTs.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_stores" ADD COLUMN "google_review_url" text;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD CONSTRAINT "pos_stores_google_review_url_check" CHECK ("google_review_url" IS NULL OR ("google_review_url" ~ '^https://[^[:space:]]+$' AND char_length("google_review_url") <= 500));
--> statement-breakpoint

ALTER TABLE "diner_participants" ADD CONSTRAINT "diner_participants_session_id_id_unique" UNIQUE ("session_id", "id");
--> statement-breakpoint

CREATE TABLE "diner_feedback" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"participant_id" uuid,
	"rating" integer NOT NULL,
	"suggestion" text,
	"name" text,
	"alert" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"manila_day" date DEFAULT ((now() at time zone 'Asia/Manila')::date) NOT NULL,
	"alert_acknowledged_by" uuid,
	"alert_acknowledged_at" timestamp with time zone,
	CONSTRAINT "diner_feedback_rating_check" CHECK ("rating" BETWEEN 1 AND 5),
	CONSTRAINT "diner_feedback_suggestion_check" CHECK ("suggestion" IS NULL OR char_length("suggestion") BETWEEN 1 AND 1000),
	CONSTRAINT "diner_feedback_name_check" CHECK ("name" IS NULL OR char_length("name") BETWEEN 1 AND 80),
	CONSTRAINT "diner_feedback_ack_shape_check" CHECK (("alert_acknowledged_at" IS NULL) = ("alert_acknowledged_by" IS NULL)),
	CONSTRAINT "diner_feedback_ack_alert_check" CHECK ("alert_acknowledged_at" IS NULL OR "alert")
);
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_session_same_store_fk" FOREIGN KEY ("store_id", "session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_participant_same_session_fk" FOREIGN KEY ("session_id", "participant_id") REFERENCES "diner_participants" ("session_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_ack_by_persons_id_fk" FOREIGN KEY ("alert_acknowledged_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_feedback" ADD CONSTRAINT "diner_feedback_ack_by_same_org_fk" FOREIGN KEY ("org_id", "alert_acknowledged_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "diner_feedback_one_per_device_key" ON "diner_feedback" ("session_id", "participant_id") WHERE "participant_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "diner_feedback_store_day_idx" ON "diner_feedback" ("store_id", "manila_day");
--> statement-breakpoint
CREATE INDEX "diner_feedback_open_alert_idx" ON "diner_feedback" ("store_id", "created_at") WHERE "alert" AND "alert_acknowledged_at" IS NULL;
--> statement-breakpoint

ALTER TABLE "diner_feedback" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "diner_feedback" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "diner_feedback_org_isolation" ON "diner_feedback" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
-- RESTRICTIVE = ANDed with the org policy; TO shareat_diner = no effect on staff roles. A phone files feedback only for a live participant of the very table the row names.
CREATE POLICY "diner_feedback_diner_insert" ON "diner_feedback" AS RESTRICTIVE FOR INSERT TO "shareat_diner" WITH CHECK (
	"participant_id" IS NOT NULL
	AND EXISTS (
		SELECT 1 FROM "diner_participants" p
		 WHERE p."id" = "diner_feedback"."participant_id" AND p."session_id" = "diner_feedback"."session_id"
		   AND p."store_id" = "diner_feedback"."store_id" AND p."org_id" = "diner_feedback"."org_id"
		   AND p."revoked_at" IS NULL AND p."purged_at" IS NULL)
);
--> statement-breakpoint

GRANT SELECT, INSERT ON "diner_feedback" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("participant_id", "alert_acknowledged_by", "alert_acknowledged_at") ON "diner_feedback" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("google_review_url") ON "pos_stores" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "session_id", "participant_id", "rating") ON "diner_feedback" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("org_id", "store_id", "session_id", "participant_id", "rating", "suggestion", "name", "alert") ON "diner_feedback" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("google_review_url") ON "pos_stores" TO "shareat_diner";
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-731 adds manage_diner_feedback on top of 0327's list (manage_vouchers). Body identical to 0327 otherwise (grants survive CREATE OR REPLACE).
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
		'manage_vouchers',
		'manage_diner_feedback'])) THEN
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
