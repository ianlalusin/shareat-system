-- 0316 - T-693: a LICENSEE company (ShareAt Davao): a separate company that uses our system and pays a percentage of its GROSS sales. Spec: C:\shareat\693-spec.md (Ian, 10 Dec 2026).
-- Hand-authored per ADR-012 s5. Journal idx 316; `when` = 0312's (1813030307084) + 4 x 86400000 = 1813375907084. 0313 (T-688), 0314 and 0315 (T-659 S4) are on main. This file touches nothing they
-- touch EXCEPT the log_break_glass_approval capability list (re-copied from 0311 plus 'manage_licensee_agreements'): if another migration re-creates that function, merge the two lists in ONE file.
--
-- WHAT IT ADDS
--   licence_agreements    one row per licensee: org_id = the licensor (Ian), licensee_org_id (UNIQUE, may READ only), customer_id (composite to the licensor's customers), billing_day 1-28,
--                         sales_visible_from, ended_on. Written by the owner path (the setup screen); the app role may only move billing_day and ended_on. RLS dual_org_counterparty.
--   licence_rates         the percentage, one row per change, effective from the FIRST of a month. The app role has SELECT + INSERT only: history is never rewritten.
--   licence_fee_invoices  the monthly fee as a DRAFT (gross of verified days x rate, no VAT). NO ledger line: posting a licence fee has no pattern in POSTING-PATTERNS.md yet, so it is not built.
--   SECURITY DEFINER readers (the licensor reads the licensee's sales through these and nothing else; no cost, staff, stock or payment detail):
--     licence_agreement_check(p_licensee_org, p_grant, p_admin_ok)   PRIVATE guard, granted to nobody
--     licence_sales_daily(p_licensee_org, p_from, p_to)  one row per store-day: status, gross, discounts, comps, refunds, net. Needs super_admin or the view_franchise_sales grant
--     licence_fee_days(p_licensee_org, p_from, p_to)     VERIFIED days only, one row per store-day with gross. Needs the super_admin or admin role, or the manage_licensee_agreements grant
--     licence_unverified_days(p_licensee_org, p_from, p_to)  a COUNT of the non-voided store-days not yet verified (no money). Same guard as licence_fee_days; the fee refuses while it is above 0
--   The capability manage_licensee_agreements (the rate screen, "Prepare this month's fee"): super_admin and admin by role (Ian is role admin plus grants on production); matrix-held, so no backfill.
--   log_break_glass_approval is re-created with the new capability in its list (T-398 S6 pin: the list must equal CAPABILITIES). Grants survive CREATE OR REPLACE.
--
-- WHY NOT a kind on franchise_agreements: that table is tied to the franchisor break-glass person (UNIQUE franchisor_person_id NOT NULL), is hand-guarded in 0220 and has no rate. A licensee has
-- nobody of ours inside it (Ian, 10 Dec: "sales view only, no break-glass").
-- LOCK BUDGET: lock_timeout 5s first; three new, empty tables (their FKs take SHARE ROW EXCLUSIVE on organizations, customers and persons for the length of the transaction). Do not deploy 05:30-07:00 Manila.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "licence_agreements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"licensee_org_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"billing_day" smallint DEFAULT 5 NOT NULL,
	"sales_visible_from" date NOT NULL,
	"ended_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licence_agreements_licensee_org_id_key" UNIQUE ("licensee_org_id"),
	CONSTRAINT "licence_agreements_org_id_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "licence_agreements_differs_check" CHECK ("licensee_org_id" <> "org_id"),
	CONSTRAINT "licence_agreements_billing_day_check" CHECK ("billing_day" BETWEEN 1 AND 28),
	CONSTRAINT "licence_agreements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "licence_agreements_licensee_org_id_organizations_id_fk" FOREIGN KEY ("licensee_org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "licence_agreements_customer_same_org_fk" FOREIGN KEY ("org_id", "customer_id") REFERENCES "customers" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE "licence_rates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"agreement_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"rate_percent" numeric(5,2) NOT NULL,
	"set_by" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licence_rates_percent_check" CHECK ("rate_percent" >= 0 AND "rate_percent" <= 100),
	CONSTRAINT "licence_rates_rate_percent_finite_check" CHECK ("rate_percent" > '-Infinity'::numeric AND "rate_percent" < 'Infinity'::numeric),
	CONSTRAINT "licence_rates_first_of_month_check" CHECK (extract(day from "effective_from") = 1),
	CONSTRAINT "licence_rates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "licence_rates_agreement_same_org_fk" FOREIGN KEY ("org_id", "agreement_id") REFERENCES "licence_agreements" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "licence_rates_set_by_same_org_fk" FOREIGN KEY ("org_id", "set_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "licence_rates_agreement_from_key" ON "licence_rates" ("agreement_id", "effective_from");
--> statement-breakpoint
CREATE TABLE "licence_fee_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"agreement_id" uuid NOT NULL,
	"period_month" date NOT NULL,
	"days_counted" integer NOT NULL,
	"gross_sales" numeric(14,2) NOT NULL,
	"rate_percent" numeric(5,2) NOT NULL,
	"fee_amount" numeric(14,2) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_by" uuid,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	CONSTRAINT "licence_fee_invoices_status_check" CHECK ("status" IN ('draft', 'voided')),
	CONSTRAINT "licence_fee_invoices_month_check" CHECK (extract(day from "period_month") = 1),
	CONSTRAINT "licence_fee_invoices_gross_sales_finite_check" CHECK ("gross_sales" > '-Infinity'::numeric AND "gross_sales" < 'Infinity'::numeric),
	CONSTRAINT "licence_fee_invoices_rate_percent_finite_check" CHECK ("rate_percent" > '-Infinity'::numeric AND "rate_percent" < 'Infinity'::numeric),
	CONSTRAINT "licence_fee_invoices_fee_amount_finite_check" CHECK ("fee_amount" > '-Infinity'::numeric AND "fee_amount" < 'Infinity'::numeric),
	CONSTRAINT "licence_fee_invoices_amounts_check" CHECK ("gross_sales" >= 0 AND "fee_amount" >= 0 AND "days_counted" >= 0),
	CONSTRAINT "licence_fee_invoices_void_check" CHECK (("status" = 'voided') = ("voided_at" IS NOT NULL) AND ("status" = 'voided') = ("voided_by" IS NOT NULL) AND ("status" = 'voided') = ("void_reason" IS NOT NULL)),
	CONSTRAINT "licence_fee_invoices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "licence_fee_invoices_agreement_same_org_fk" FOREIGN KEY ("org_id", "agreement_id") REFERENCES "licence_agreements" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "licence_fee_invoices_prepared_by_same_org_fk" FOREIGN KEY ("org_id", "prepared_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "licence_fee_invoices_voided_by_same_org_fk" FOREIGN KEY ("org_id", "voided_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "licence_fee_invoices_live_month_key" ON "licence_fee_invoices" ("agreement_id", "period_month") WHERE "status" <> 'voided';
--> statement-breakpoint
CREATE INDEX "licence_fee_invoices_org_month_idx" ON "licence_fee_invoices" ("org_id", "period_month");
--> statement-breakpoint
ALTER TABLE "licence_agreements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "licence_agreements" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "licence_agreements_select" ON "licence_agreements" FOR SELECT
	USING ("org_id" = app_current_org() OR "licensee_org_id" = app_current_org());
--> statement-breakpoint
CREATE POLICY "licence_agreements_insert" ON "licence_agreements" FOR INSERT
	WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
CREATE POLICY "licence_agreements_update" ON "licence_agreements" FOR UPDATE
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "licence_rates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "licence_rates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "licence_rates_org_isolation" ON "licence_rates" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "licence_fee_invoices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "licence_fee_invoices" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "licence_fee_invoices_org_isolation" ON "licence_fee_invoices" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
REVOKE ALL ON "licence_agreements", "licence_rates", "licence_fee_invoices" FROM "shareat_app";
--> statement-breakpoint
GRANT SELECT ON "licence_agreements", "licence_rates", "licence_fee_invoices" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("billing_day", "ended_on") ON "licence_agreements" TO "shareat_app";
--> statement-breakpoint
GRANT INSERT ON "licence_rates", "licence_fee_invoices" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "voided_by", "voided_at", "void_reason") ON "licence_fee_invoices" TO "shareat_app";
--> statement-breakpoint
CREATE FUNCTION "licence_agreement_check"("p_licensee_org" uuid, "p_grant" text, "p_admin_ok" boolean) RETURNS "licence_agreements"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_org uuid := app_current_org();
	v_person uuid;
	a "licence_agreements"%ROWTYPE;
BEGIN
	IF v_org IS NULL THEN
		RAISE EXCEPTION 'Looking at a licensee needs a signed-in organisation.' USING ERRCODE = '42501';
	END IF;
	v_person := nullif(current_setting('app.person_id', true), '')::uuid;
	IF v_person IS NULL THEN
		RAISE EXCEPTION 'Looking at a licensee needs a signed-in person.' USING ERRCODE = '42501';
	END IF;
	IF NOT EXISTS (SELECT 1 FROM "persons" p WHERE p."id" = v_person AND p."org_id" = v_org AND p."is_active") THEN
		RAISE EXCEPTION 'The signed-in person is not an active person of this organisation.' USING ERRCODE = '42501';
	END IF;
	IF NOT EXISTS (SELECT 1 FROM "person_roles" r WHERE r."person_id" = v_person AND r."org_id" = v_org AND (r."role" = 'super_admin' OR (p_admin_ok AND r."role" = 'admin')) AND r."revoked_at" IS NULL)
		AND NOT EXISTS (SELECT 1 FROM "person_grants" g WHERE g."person_id" = v_person AND g."grant_name" = p_grant AND g."revoked_at" IS NULL AND g."store_id" IS NULL) THEN
		RAISE EXCEPTION 'This person does not hold the right to do this for a licensee.' USING ERRCODE = '42501';
	END IF;
	SELECT l.* INTO a FROM "licence_agreements" l WHERE l."licensee_org_id" = p_licensee_org AND l."org_id" = v_org;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'Your organisation has no licence agreement with that organisation.' USING ERRCODE = '42501';
	END IF;
	IF a."ended_on" IS NOT NULL AND a."ended_on" <= (now() AT TIME ZONE 'Asia/Manila')::date THEN
		RAISE EXCEPTION 'The licence agreement with that organisation ended on %.', a."ended_on" USING ERRCODE = '42501';
	END IF;
	RETURN a;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "licence_agreement_check"(uuid, text, boolean) FROM PUBLIC, "shareat_app";
--> statement-breakpoint
CREATE FUNCTION "licence_sales_daily"("p_licensee_org" uuid, "p_from" date, "p_to" date)
RETURNS TABLE (
	"store_id" uuid, "store_name" text, "business_date" date, "day_status" text,
	"gross_sales" numeric, "discounts" numeric, "comps" numeric, "refunds" numeric, "net_sales" numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
	v_visible_from date;
BEGIN
	SELECT g."sales_visible_from" INTO v_visible_from FROM licence_agreement_check(p_licensee_org, 'view_franchise_sales', false) g;
	IF p_from IS NULL OR p_to IS NULL THEN
		RAISE EXCEPTION 'Both a start date and an end date are needed.' USING ERRCODE = '22023';
	END IF;
	IF p_to < p_from THEN
		RAISE EXCEPTION 'The end date % comes before the start date %.', p_to, p_from USING ERRCODE = '22023';
	END IF;
	IF p_from < v_visible_from THEN
		RAISE EXCEPTION 'Sales of this licensee are visible from %; the range you asked for starts on %.', v_visible_from, p_from USING ERRCODE = '22023';
	END IF;
	IF p_to - p_from + 1 > 366 THEN
		RAISE EXCEPTION 'A range may cover at most 366 days; you asked for % days.', p_to - p_from + 1 USING ERRCODE = '22023';
	END IF;
	-- Gross is composed exactly as franchise_sales_daily (0220, K3): total_sales plus the platform amount on a v1 feed day.
	RETURN QUERY
	SELECT d."store_id", st."name", d."business_date", d."status",
		(d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)::numeric(14,2),
		(d."senior_discount" + d."pwd_discount" + d."other_discount")::numeric(14,2),
		d."comps"::numeric(14,2), d."refunds"::numeric(14,2),
		((d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)
			- (d."senior_discount" + d."pwd_discount" + d."other_discount") - d."comps" - d."refunds")::numeric(14,2)
	FROM "sales_days" d
	JOIN "stores" st ON st."id" = d."store_id" AND st."org_id" = d."org_id"
	LEFT JOIN LATERAL (
		SELECT sum(c."amount") AS amount
		FROM "sales_day_channels" c
		JOIN "sales_channels" ch ON ch."id" = c."channel_id" AND ch."org_id" = d."org_id"
		WHERE c."sales_day_id" = d."id" AND NOT ch."is_remitted_daily" AND NOT c."no_sales"
	) plat ON true
	WHERE d."org_id" = p_licensee_org AND d."business_date" BETWEEN p_from AND p_to AND d."status" <> 'voided'
	ORDER BY d."business_date", st."name";
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "licence_sales_daily"(uuid, date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "licence_sales_daily"(uuid, date, date) TO "shareat_app";
--> statement-breakpoint
CREATE FUNCTION "licence_fee_days"("p_licensee_org" uuid, "p_from" date, "p_to" date)
RETURNS TABLE ("store_id" uuid, "business_date" date, "gross_sales" numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
	v_visible_from date;
BEGIN
	SELECT g."sales_visible_from" INTO v_visible_from FROM licence_agreement_check(p_licensee_org, 'manage_licensee_agreements', true) g;
	IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
		RAISE EXCEPTION 'The fee period is not a valid range of at most 366 days.' USING ERRCODE = '22023';
	END IF;
	-- Only days the licensee has VERIFIED count toward the fee; a day still open or submitted is not billed until it is.
	RETURN QUERY
	SELECT d."store_id", d."business_date",
		(d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)::numeric(14,2)
	FROM "sales_days" d
	LEFT JOIN LATERAL (
		SELECT sum(c."amount") AS amount
		FROM "sales_day_channels" c
		JOIN "sales_channels" ch ON ch."id" = c."channel_id" AND ch."org_id" = d."org_id"
		WHERE c."sales_day_id" = d."id" AND NOT ch."is_remitted_daily" AND NOT c."no_sales"
	) plat ON true
	WHERE d."org_id" = p_licensee_org AND d."business_date" BETWEEN greatest(p_from, v_visible_from) AND p_to AND d."status" = 'verified'
	ORDER BY d."business_date", d."store_id";
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "licence_fee_days"(uuid, date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "licence_fee_days"(uuid, date, date) TO "shareat_app";
--> statement-breakpoint

CREATE FUNCTION "licence_unverified_days"("p_licensee_org" uuid, "p_from" date, "p_to" date) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
	v_visible_from date;
	v_count integer;
BEGIN
	SELECT g."sales_visible_from" INTO v_visible_from FROM licence_agreement_check(p_licensee_org, 'manage_licensee_agreements', true) g;
	IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
		RAISE EXCEPTION 'The fee period is not a valid range of at most 366 days.' USING ERRCODE = '22023';
	END IF;
	-- A day that is not verified and not voided is a day the fee cannot yet count: the fee waits for it. Only a number leaves here, no money.
	SELECT count(*)::integer INTO v_count FROM "sales_days" d
	WHERE d."org_id" = p_licensee_org AND d."business_date" BETWEEN greatest(p_from, v_visible_from) AND p_to AND d."status" <> 'verified' AND d."status" <> 'voided';
	RETURN v_count;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "licence_unverified_days"(uuid, date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "licence_unverified_days"(uuid, date, date) TO "shareat_app";
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-693 adds manage_licensee_agreements. Body identical to 0311 otherwise (grants survive CREATE OR REPLACE).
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
		'manage_licensee_agreements'])) THEN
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
