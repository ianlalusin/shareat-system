-- 0311 - T-678: salary advance (cashier or manager hands cash to a colleague, records it at once, payroll takes it back). Spec: C:\shareat\678-spec.md "Ian's answers, 5 Dec - FINAL RULINGS" R1-R7; bible row 525.
-- Hand-authored per ADR-012 s5. Journal idx 311, `when` = 0310's + 86400000 = 0309's (1812771107084) + 2 x 86400000 = 1812943907084. 0310 is T-676's (PR #445) and is NOT on main when this was written:
-- this file assumes 0310 exists. It touches nothing 0310 touches EXCEPT the log_break_glass_approval capability list (below), which is re-copied from 0296 plus 'record_salary_advance':
-- if 0310 re-creates that function (a new capability of T-676's), merge the two lists in ONE file before this lands.
--
-- WHAT IT ADDS
--   salary_advances             one row per advance (store, person, amount, reason >= 8 chars, money account, who, server time, the journal entry it posted, optional override reason, void stamps).
--   salary_advance_policies     one row per store: max per advance, max owed per person, allowed weekdays. NULL = no limit (v1's default).
--   payroll_advance_deductions  the amount the manager typed for one person on one pay run (R7), with the pre-filled suggestion and who set it.
--   staff_deduction_agreements.source_type CHECK widened by 'salary_advance' (the request itself is the written consent: R1).
--   The capability record_salary_advance: Cashier default ON for every store (new stores: CANONICAL_POSITION_DEFAULTS) AND the four everyday rights a Cashier must hold are re-ticked where missing:
--   create_expense, edit_own_expense, receive_delivery, confirm_receipt (Ian, 4 Dec: "default all these to on to a cashier position"). INSERT-IF-ABSENT only: nothing is removed or revoked; the same
--   statements as 0152 / 0240 (defaults row per canonical position x store, then store-pinned person_grants for open employments holding the position). Admin can still untick in Admin > Access defaults.
--   One system audit row per organisation that received rows (position_default.backfilled): the counts AND every (store, capability) pair that was ticked.
--
-- GRANTS (ADR-012 s5 4a): salary_advances SELECT, INSERT + column UPDATE on the void columns; salary_advance_policies SELECT, INSERT + UPDATE on the three limits and the stamps;
-- payroll_advance_deductions SELECT, INSERT, and UPDATE on (amount, suggested, set_by, set_at) because a re-preview of a DRAFT run may re-save; no DELETE anywhere.
-- LOCK BUDGET: lock_timeout 5s first; three new tables (no rewrite), one CHECK swap on staff_deduction_agreements (a few rows, NOT VALID then VALIDATE).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "staff_deduction_agreements" DROP CONSTRAINT "staff_deduction_agreements_source_type_check";
--> statement-breakpoint
ALTER TABLE "staff_deduction_agreements" ADD CONSTRAINT "staff_deduction_agreements_source_type_check" CHECK ("source_type" IN ('cash_request_shortage', 'tillcountshortage', 'remittance_variance', 'trade_discrepancy', 'order_wastage', 'owner_pay_recovery', 'salary_advance')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "staff_deduction_agreements" VALIDATE CONSTRAINT "staff_deduction_agreements_source_type_check";
--> statement-breakpoint

CREATE TABLE "salary_advances" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"amount" numeric(14,2) NOT NULL,
	"reason" text NOT NULL,
	"money_account_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"override_reason" text,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'paid' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"void_entry_id" uuid,
	CONSTRAINT "salary_advances_org_id_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "salary_advances_amount_positive_check" CHECK ("amount" > 0),
	CONSTRAINT "salary_advances_amount_finite_check" CHECK ("amount" > '-Infinity'::numeric AND "amount" < 'Infinity'::numeric),
	CONSTRAINT "salary_advances_reason_check" CHECK (length(trim("reason")) >= 8),
	CONSTRAINT "salary_advances_status_check" CHECK ("status" IN ('paid', 'voided')),
	CONSTRAINT "salary_advances_void_stamps_check" CHECK (("status" = 'voided') = ("voided_at" IS NOT NULL) AND ("status" = 'voided') = ("voided_by" IS NOT NULL) AND ("status" = 'voided') = ("void_reason" IS NOT NULL) AND ("status" = 'voided') = ("void_entry_id" IS NOT NULL)),
	CONSTRAINT "salary_advances_override_reason_check" CHECK ("override_reason" IS NULL OR length(trim("override_reason")) >= 8)
);
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "public"."stores"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_person_id_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_money_account_id_same_org_fk" FOREIGN KEY ("org_id", "money_account_id") REFERENCES "public"."money_accounts"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_journal_entry_id_same_org_fk" FOREIGN KEY ("org_id", "journal_entry_id") REFERENCES "public"."journal_entries"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_recorded_by_same_org_fk" FOREIGN KEY ("org_id", "recorded_by") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_voided_by_same_org_fk" FOREIGN KEY ("org_id", "voided_by") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_void_entry_id_same_org_fk" FOREIGN KEY ("org_id", "void_entry_id") REFERENCES "public"."journal_entries"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "salary_advances_org_request_key" ON "salary_advances" ("org_id", "request_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "salary_advances_org_entry_key" ON "salary_advances" ("org_id", "journal_entry_id");
--> statement-breakpoint
CREATE INDEX "salary_advances_org_person_idx" ON "salary_advances" ("org_id", "person_id", "recorded_at");
--> statement-breakpoint
CREATE INDEX "salary_advances_org_store_idx" ON "salary_advances" ("org_id", "store_id", "recorded_at");
--> statement-breakpoint

CREATE TABLE "salary_advance_policies" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"max_per_advance" numeric(14,2),
	"max_owed" numeric(14,2),
	"allowed_weekdays" smallint[],
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_advance_policies_org_id_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "salary_advance_policies_max_per_advance_check" CHECK ("max_per_advance" IS NULL OR "max_per_advance" > 0),
	CONSTRAINT "salary_advance_policies_max_owed_check" CHECK ("max_owed" IS NULL OR "max_owed" > 0),
	CONSTRAINT "salary_advance_policies_max_per_advance_finite_check" CHECK ("max_per_advance" > '-Infinity'::numeric AND "max_per_advance" < 'Infinity'::numeric),
	CONSTRAINT "salary_advance_policies_max_owed_finite_check" CHECK ("max_owed" > '-Infinity'::numeric AND "max_owed" < 'Infinity'::numeric),
	CONSTRAINT "salary_advance_policies_weekdays_check" CHECK ("allowed_weekdays" IS NULL OR (cardinality("allowed_weekdays") BETWEEN 1 AND 7 AND "allowed_weekdays" <@ ARRAY[0,1,2,3,4,5,6]::smallint[]))
);
--> statement-breakpoint
ALTER TABLE "salary_advance_policies" ADD CONSTRAINT "salary_advance_policies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advance_policies" ADD CONSTRAINT "salary_advance_policies_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "public"."stores"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "salary_advance_policies" ADD CONSTRAINT "salary_advance_policies_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "salary_advance_policies_org_store_key" ON "salary_advance_policies" ("org_id", "store_id");
--> statement-breakpoint

CREATE TABLE "payroll_advance_deductions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"amount" numeric(14,2) NOT NULL,
	"suggested" numeric(14,2) NOT NULL,
	"set_by" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_advance_deductions_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "payroll_advance_deductions_suggested_check" CHECK ("suggested" >= 0),
	CONSTRAINT "payroll_advance_deductions_amount_finite_check" CHECK ("amount" > '-Infinity'::numeric AND "amount" < 'Infinity'::numeric),
	CONSTRAINT "payroll_advance_deductions_suggested_finite_check" CHECK ("suggested" > '-Infinity'::numeric AND "suggested" < 'Infinity'::numeric)
);
--> statement-breakpoint
ALTER TABLE "payroll_advance_deductions" ADD CONSTRAINT "payroll_advance_deductions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payroll_advance_deductions" ADD CONSTRAINT "payroll_advance_deductions_run_id_same_org_fk" FOREIGN KEY ("org_id", "run_id") REFERENCES "public"."pay_runs"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payroll_advance_deductions" ADD CONSTRAINT "payroll_advance_deductions_person_id_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payroll_advance_deductions" ADD CONSTRAINT "payroll_advance_deductions_set_by_same_org_fk" FOREIGN KEY ("org_id", "set_by") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_advance_deductions_run_person_key" ON "payroll_advance_deductions" ("org_id", "run_id", "person_id");
--> statement-breakpoint

ALTER TABLE "salary_advances" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "salary_advances" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "salary_advances_org_isolation" ON "salary_advances" USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "salary_advance_policies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "salary_advance_policies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "salary_advance_policies_org_isolation" ON "salary_advance_policies" USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "payroll_advance_deductions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payroll_advance_deductions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "payroll_advance_deductions_org_isolation" ON "payroll_advance_deductions" USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

GRANT SELECT, INSERT ON "salary_advances", "salary_advance_policies", "payroll_advance_deductions" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "voided_at", "voided_by", "void_reason", "void_entry_id") ON "salary_advances" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("max_per_advance", "max_owed", "allowed_weekdays", "updated_by", "updated_at") ON "salary_advance_policies" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("amount", "suggested", "set_by", "set_at") ON "payroll_advance_deductions" TO "shareat_app";
--> statement-breakpoint

-- B0311:begin
-- Cashier defaults (Ian, 4 Dec 2026). Insert-if-absent; the same shape as B0240. An organisation whose attribution person is not exactly one active super_admin (else exactly one admin) gets no rows
-- and the migration does not refuse.
SET LOCAL row_security = off;
--> statement-breakpoint
WITH org_attribution AS (
	SELECT
		o."id" AS org_id,
		COALESCE(
			(SELECT pr."person_id" FROM "person_roles" pr
			 WHERE pr."org_id" = o."id" AND pr."role" = 'super_admin' AND pr."revoked_at" IS NULL
			 AND (SELECT count(*) FROM "person_roles" x WHERE x."org_id" = o."id" AND x."role" = 'super_admin' AND x."revoked_at" IS NULL) = 1),
			(SELECT pr."person_id" FROM "person_roles" pr
			 WHERE pr."org_id" = o."id" AND pr."role" = 'admin' AND pr."revoked_at" IS NULL
			 AND (SELECT count(*) FROM "person_roles" x WHERE x."org_id" = o."id" AND x."role" = 'super_admin' AND x."revoked_at" IS NULL) = 0
			 AND (SELECT count(*) FROM "person_roles" x WHERE x."org_id" = o."id" AND x."role" = 'admin' AND x."revoked_at" IS NULL) = 1)
		) AS set_by
	FROM "organizations" o
)
, ins AS (
INSERT INTO "position_capability_defaults" ("org_id", "position_id", "store_id", "capability", "set_by")
SELECT s."org_id", p."id", s."id", d."capability", oa."set_by"
  FROM "stores" s
  JOIN "positions" p ON p."org_id" = s."org_id" AND p."store_id" IS NULL AND p."is_active" = true
  JOIN (VALUES
	('Cashier', 'record_salary_advance'), ('Cashier', 'create_expense'), ('Cashier', 'edit_own_expense'), ('Cashier', 'receive_delivery'), ('Cashier', 'confirm_receipt')
  ) AS d("position_name", "capability") ON d."position_name" = p."name"
  JOIN org_attribution oa ON oa."org_id" = s."org_id" AND oa."set_by" IS NOT NULL
ON CONFLICT ("position_id", "store_id", "capability") WHERE "revoked_at" IS NULL DO NOTHING
RETURNING "org_id", "store_id", "capability"
)
-- one system audit row per organisation that received rows; it lists EVERY (store, capability) pair it ticked, so an owner who had unticked one on purpose can see exactly what came back (M6; catalogue entry position_default.backfilled, scope org, actor system)
INSERT INTO "audit_log" ("org_id", "actor_person_id", "action", "entity", "entity_id", "before", "after", "source", "category", "sensitivity", "severity", "retention_class")
SELECT i."org_id", NULL, 'position_default.backfilled', 'position_capability_defaults', i."org_id", NULL,
	jsonb_build_object('task', 'T-678', 'position', 'Cashier', 'rowsAdded', count(*), 'pairs', jsonb_agg(jsonb_build_object('storeId', i."store_id", 'capability', i."capability") ORDER BY i."store_id", i."capability"), 'capabilities', jsonb_build_array('record_salary_advance', 'create_expense', 'edit_own_expense', 'receive_delivery', 'confirm_receipt')),
	'etl', 'settings', 'high', 4, 'r10y'
  FROM ins i GROUP BY i."org_id";
--> statement-breakpoint
INSERT INTO "person_grants" ("person_id", "grant_name", "granted_by", "grant_source", "source_ref", "store_id")
SELECT DISTINCT ON (e."person_id", d."capability", e."store_id")
	e."person_id", d."capability", d."set_by", 'position', d."id", e."store_id"
  FROM "employments" e
  JOIN "employment_positions" ep ON ep."employment_id" = e."id"
  JOIN "positions" p ON p."id" = ep."position_id" AND p."is_active" = true
  JOIN "position_capability_defaults" d ON d."position_id" = p."id" AND d."store_id" = e."store_id" AND d."revoked_at" IS NULL
 WHERE e."ended_on" IS NULL AND p."name" = 'Cashier' AND p."store_id" IS NULL
   AND d."capability" IN ('record_salary_advance', 'create_expense', 'edit_own_expense', 'receive_delivery', 'confirm_receipt')
 ORDER BY e."person_id", d."capability", e."store_id", d."set_at"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0311:end
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-678 adds record_salary_advance. Body identical to 0296 otherwise (grants survive CREATE OR REPLACE).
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
		'record_salary_advance'])) THEN
		RAISE EXCEPTION 'That is not a known capability, so no approval was logged.' USING ERRCODE = '22023';
	END IF;
	SELECT p."display_name" INTO v_name FROM "persons" p WHERE p."id" = p_person AND p."org_id" = v_org;
	SELECT s."id" INTO v_store FROM "stores" s WHERE s."id" = p_store AND s."org_id" = v_org;
	INSERT INTO "franchise_access_log" ("org_id", "franchisor_org_id", "agreement_id", "what", "franchisee_person_id", "person_name", "store_id", "capability")
	VALUES (v_org, v_franchisor, v_agreement, 'break_glass_approval', p_person, v_name, v_store, p_capability);
	RETURN true;
END;
$$;
