-- 0364 - T-785 S2 (WO-23, bible rows 620 and 621): goods wait in Receiving until a second person counts them into a room. Hand-authored per ADR-012 s5.
-- Journal idx 364, `when` = 0363's (1817436707084) + 86400000 = 1817523107084.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- Row 621: Receiving is never the default room. A store that has it is named; this file does not pick another room.
DO $$
DECLARE
	v_stores text;
BEGIN
	SELECT string_agg(DISTINCT s."name", ', ') INTO v_stores
	  FROM "stock_locations" l JOIN "stores" s ON s."id" = l."store_id"
	 WHERE l."purpose" = 'receiving' AND l."is_default";
	IF v_stores IS NOT NULL THEN
		RAISE EXCEPTION 'The Receiving room is the default room at: %. Make another room the default under Inventory > Rooms, then run this update again.', v_stores;
	END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_receiving_not_default_check" CHECK ("purpose" <> 'receiving' OR NOT "is_default");
--> statement-breakpoint

-- How long goods may wait before a manager is told, per store (Settings > Waiting goods).
ALTER TABLE "stores" ADD COLUMN "receiving_alert_hours" smallint DEFAULT 2 NOT NULL;
--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_receiving_alert_hours_check" CHECK ("receiving_alert_hours" BETWEEN 1 AND 72);
--> statement-breakpoint
-- Every try at counting waiting goods into a room. Add-only except the manager's decision (column grant below).
CREATE TABLE "stock_putaway_counts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"counted" numeric(14,3) NOT NULL,
	"waiting" numeric(14,3) NOT NULL,
	"unit" text NOT NULL,
	"unit_factor" numeric(14,6) NOT NULL,
	"try_no" integer NOT NULL,
	"result" text NOT NULL,
	"transfer_id" uuid,
	"delivery_id" uuid,
	"counted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decision" text,
	"decision_note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "stock_putaway_counts_org_id_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "stock_putaway_counts_counted_positive_check" CHECK ("counted" > 0),
	CONSTRAINT "stock_putaway_counts_counted_finite_check" CHECK ("counted" > '-Infinity'::numeric AND "counted" < 'Infinity'::numeric),
	CONSTRAINT "stock_putaway_counts_waiting_check" CHECK ("waiting" >= 0),
	CONSTRAINT "stock_putaway_counts_waiting_finite_check" CHECK ("waiting" > '-Infinity'::numeric AND "waiting" < 'Infinity'::numeric),
	CONSTRAINT "stock_putaway_counts_unit_factor_check" CHECK ("unit_factor" > 0),
	CONSTRAINT "stock_putaway_counts_unit_factor_finite_check" CHECK ("unit_factor" > '-Infinity'::numeric AND "unit_factor" < 'Infinity'::numeric),
	CONSTRAINT "stock_putaway_counts_try_no_check" CHECK ("try_no" >= 1),
	CONSTRAINT "stock_putaway_counts_result_check" CHECK ("result" IN ('moved','fewer','more','short_moved','more_to_come','extra_moved','not_waiting')),
	CONSTRAINT "stock_putaway_counts_decision_check" CHECK ("decision" IS NULL OR "decision" IN ('supplier_owes','missing','wrong_entry','extra_entered','ignored')),
	CONSTRAINT "stock_putaway_counts_decision_stamps_check" CHECK (("decision" IS NULL) = ("decided_by" IS NULL) AND ("decision" IS NULL) = ("decided_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "public"."stores"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_person_id_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_room_id_same_org_fk" FOREIGN KEY ("org_id", "room_id") REFERENCES "public"."stock_locations"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_item_id_same_org_fk" FOREIGN KEY ("org_id", "item_id") REFERENCES "public"."items"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_transfer_id_same_org_fk" FOREIGN KEY ("org_id", "transfer_id") REFERENCES "public"."stock_transfers"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_delivery_id_same_org_fk" FOREIGN KEY ("org_id", "delivery_id") REFERENCES "public"."deliveries"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ADD CONSTRAINT "stock_putaway_counts_decided_by_same_org_fk" FOREIGN KEY ("org_id", "decided_by") REFERENCES "public"."persons"("org_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_putaway_counts_request_item_key" ON "stock_putaway_counts" ("org_id", "request_id", "item_id");
--> statement-breakpoint
CREATE INDEX "stock_putaway_counts_store_item_idx" ON "stock_putaway_counts" ("org_id", "store_id", "item_id", "counted_at");
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stock_putaway_counts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "stock_putaway_counts_org_isolation" ON "stock_putaway_counts" USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_putaway_counts" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("decision", "decision_note", "decided_by", "decided_at") ON "stock_putaway_counts" TO "shareat_app";
--> statement-breakpoint

-- B0364:begin
-- Inventory Staff defaults (WO-23: put goods in a room). Insert-if-absent; the same shape as B0240 and B0311. An organisation whose attribution person is not exactly one active super_admin (else exactly one admin) gets no rows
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
	('Inventory Staff', 'put_away_stock')
  ) AS d("position_name", "capability") ON d."position_name" = p."name"
  JOIN org_attribution oa ON oa."org_id" = s."org_id" AND oa."set_by" IS NOT NULL
ON CONFLICT ("position_id", "store_id", "capability") WHERE "revoked_at" IS NULL DO NOTHING
RETURNING "org_id", "store_id", "capability"
)
-- one system audit row per organisation that received rows; it lists EVERY (store, capability) pair it ticked, so an owner who had unticked one on purpose can see exactly what came back (M6; catalogue entry position_default.backfilled, scope org, actor system)
INSERT INTO "audit_log" ("org_id", "actor_person_id", "action", "entity", "entity_id", "before", "after", "source", "category", "sensitivity", "severity", "retention_class")
SELECT i."org_id", NULL, 'position_default.backfilled', 'position_capability_defaults', i."org_id", NULL,
	jsonb_build_object('task', 'T-785', 'position', 'Inventory Staff', 'rowsAdded', count(*), 'pairs', jsonb_agg(jsonb_build_object('storeId', i."store_id", 'capability', i."capability") ORDER BY i."store_id", i."capability"), 'capabilities', jsonb_build_array('put_away_stock')),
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
 WHERE e."ended_on" IS NULL AND p."name" = 'Inventory Staff' AND p."store_id" IS NULL
   AND d."capability" = 'put_away_stock'
 ORDER BY e."person_id", d."capability", e."store_id", d."set_at"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0364:end
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-785 adds put_away_stock. Body identical to 0361 otherwise.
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
		'manage_diner_feedback',
		'manage_loyalty', 'view_loyalty_members', 'adjust_loyalty_points',
		'create_supplier', 'create_customer',
		'submit_checklist', 'review_checklist', 'manage_checklists',
		'put_away_stock'])) THEN
		RAISE EXCEPTION 'That is not a known capability, so no approval was logged.' USING ERRCODE = '22023';
	END IF;
	SELECT p."display_name" INTO v_name FROM "persons" p WHERE p."id" = p_person AND p."org_id" = v_org;
	SELECT s."id" INTO v_store FROM "stores" s WHERE s."id" = p_store AND s."org_id" = v_org;
	INSERT INTO "franchise_access_log" ("org_id", "franchisor_org_id", "agreement_id", "what", "franchisee_person_id", "person_name", "store_id", "capability")
	VALUES (v_org, v_franchisor, v_agreement, 'break_glass_approval', p_person, v_name, v_store, p_capability);
	RETURN true;
END;
$$;
