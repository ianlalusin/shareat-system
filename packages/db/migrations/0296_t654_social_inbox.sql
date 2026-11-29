-- 0296 - T-654 S1: the Messenger inbox. docs/tasks/654-social-inbox-and-sold-out.md; hand-authored per ADR-012 s5.
-- Journal idx 296: renumbered from 0293 (production already had 0295 applied; a lower `when` would be skipped). "when" = 0295's 1811561507084 + 86400000 = 1811647907084.
--
-- WHAT IT ADDS
--   social_channels      one row per Facebook page we answer for, and the store it answers for. The page token, app secret and webhook verify token are stored ENCRYPTED
--                        (v1.<iv>.<tag>.<ciphertext>, the same AES-256-GCM scheme as ai_provider_keys; the master key lives only in the server env). KEEP: configuration.
--   social_conversations one row per (channel, customer PSID); window_ends_at = last_inbound_at + 24 hours (CHECK). PURGE at cutover: pilot activity.
--   social_messages      what was said, never edited: an 'ai_draft' is what the AI proposed, a sent reply is a NEW 'out' row (direction/kind/sender pairs by CHECK).
--                        external_message_id is unique per org when present, so a webhook delivered twice stores one row. PURGE at cutover; the retention purge deletes old rows.
--   social_channel_directory()  SECURITY DEFINER, returns (channel_id, org_id, platform, external_page_id, status) and NO secret: the unauthenticated webhook finds its organisation
--                        with it, then reads the channel under that organisation's own row level security. EXECUTE to shareat_app only.
--   capabilities manage_social_channels (org, admin) and reply_social_messages (store, manager; staff grantable): log_break_glass_approval re-created with the list (T-398 S6 pin).
--
-- GRANTS (ADR-012 s5 4a): social_channels UPDATE (name, secrets, status, updated_*); social_conversations UPDATE (the live columns) + DELETE (the retention purge);
-- social_messages DELETE (the retention purge) and UPDATE on FOUR columns only (draft_state, send_status, external_message_id, sent_at): a message's text is never edited. RLS ENABLE + FORCE and one org_isolation policy through app_current_org() on every table.
-- LOCK BUDGET: lock_timeout 5s first; three new tables, one function, one CREATE OR REPLACE. Nothing existing is altered. No seed, no backfill (the new capabilities are held through
-- the matrix, not person grants).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "social_channels" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"external_page_id" text NOT NULL,
	"page_name" text NOT NULL,
	"page_token_enc" text NOT NULL,
	"app_secret_enc" text NOT NULL,
	"verify_token_enc" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone,
	CONSTRAINT "social_channels_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "social_channels_platform_page_unique" UNIQUE ("platform", "external_page_id"),
	CONSTRAINT "social_channels_platform_check" CHECK ("platform" IN ('facebook')),
	CONSTRAINT "social_channels_status_check" CHECK ("status" IN ('active', 'paused')),
	CONSTRAINT "social_channels_page_id_check" CHECK ("external_page_id" ~ '^[0-9]{5,30}$'),
	CONSTRAINT "social_channels_page_name_check" CHECK (char_length(btrim("page_name")) BETWEEN 1 AND 120),
	CONSTRAINT "social_channels_secrets_check" CHECK ("page_token_enc" LIKE 'v1.%' AND "app_secret_enc" LIKE 'v1.%' AND "verify_token_enc" LIKE 'v1.%' AND char_length("page_token_enc") BETWEEN 20 AND 4000 AND char_length("app_secret_enc") BETWEEN 20 AND 4000 AND char_length("verify_token_enc") BETWEEN 20 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "social_conversations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"external_user_id" text NOT NULL,
	"display_name" text,
	"last_inbound_at" timestamp with time zone NOT NULL,
	"window_ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assigned_person_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "social_conversations_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "social_conversations_channel_user_unique" UNIQUE ("channel_id", "external_user_id"),
	CONSTRAINT "social_conversations_status_check" CHECK ("status" IN ('open', 'done')),
	CONSTRAINT "social_conversations_window_check" CHECK ("window_ends_at" = "last_inbound_at" + interval '24 hours'),
	CONSTRAINT "social_conversations_user_check" CHECK (char_length("external_user_id") BETWEEN 1 AND 80),
	CONSTRAINT "social_conversations_name_check" CHECK ("display_name" IS NULL OR char_length("display_name") <= 120)
);
--> statement-breakpoint
CREATE TABLE "social_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"body" text NOT NULL,
	"external_message_id" text,
	"sent_by_person_id" uuid,
	"sent_at" timestamp with time zone,
	"draft_state" text,
	"send_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_messages_direction_check" CHECK ("direction" IN ('in', 'out')),
	CONSTRAINT "social_messages_kind_check" CHECK ("kind" IN ('message', 'ai_draft')),
	CONSTRAINT "social_messages_body_check" CHECK (char_length("body") BETWEEN 1 AND 2000),
	CONSTRAINT "social_messages_draft_state_check" CHECK ("draft_state" IS NULL OR ("direction" = 'in' AND "draft_state" IN ('drafting', 'drafted', 'failed', 'hourly_limit', 'daily_limit'))),
	CONSTRAINT "social_messages_send_status_check" CHECK ("send_status" IS NULL OR ("direction" = 'out' AND "kind" = 'message' AND "send_status" IN ('pending', 'sent', 'failed'))),
	CONSTRAINT "social_messages_shape_check" CHECK (("direction" = 'in' AND "kind" = 'message' AND "sent_by_person_id" IS NULL AND "sent_at" IS NULL)
		OR ("direction" = 'out' AND "kind" = 'ai_draft' AND "sent_by_person_id" IS NULL AND "sent_at" IS NULL)
		OR ("direction" = 'out' AND "kind" = 'message' AND "sent_by_person_id" IS NOT NULL AND (("send_status" IN ('pending', 'failed') AND "sent_at" IS NULL) OR ("send_status" IS DISTINCT FROM 'pending' AND "send_status" IS DISTINCT FROM 'failed' AND "sent_at" IS NOT NULL))))
);
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_created_by_persons_id_fk" FOREIGN KEY ("created_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_updated_by_persons_id_fk" FOREIGN KEY ("updated_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_channel_same_org_fk" FOREIGN KEY ("org_id", "channel_id") REFERENCES "social_channels" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_assigned_same_org_fk" FOREIGN KEY ("org_id", "assigned_person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_messages" ADD CONSTRAINT "social_messages_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_messages" ADD CONSTRAINT "social_messages_conversation_same_org_fk" FOREIGN KEY ("org_id", "conversation_id") REFERENCES "social_conversations" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "social_messages" ADD CONSTRAINT "social_messages_sent_by_same_org_fk" FOREIGN KEY ("org_id", "sent_by_person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "social_channels_org_store_idx" ON "social_channels" ("org_id", "store_id");
--> statement-breakpoint
CREATE INDEX "social_conversations_org_status_idx" ON "social_conversations" ("org_id", "status", "last_inbound_at");
--> statement-breakpoint
CREATE INDEX "social_messages_conversation_idx" ON "social_messages" ("org_id", "conversation_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "social_messages_one_pending_send_idx" ON "social_messages" ("org_id", "conversation_id") WHERE "send_status" = 'pending';
--> statement-breakpoint
CREATE UNIQUE INDEX "social_messages_external_unique" ON "social_messages" ("org_id", "external_message_id") WHERE "external_message_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "social_channels" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "social_channels" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "social_channels_org_isolation" ON "social_channels" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "social_conversations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "social_conversations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "social_conversations_org_isolation" ON "social_conversations" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "social_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "social_messages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "social_messages_org_isolation" ON "social_messages" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT UPDATE ("page_name", "page_token_enc", "app_secret_enc", "verify_token_enc", "status", "updated_by", "updated_at") ON "social_channels" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("display_name", "last_inbound_at", "window_ends_at", "status", "assigned_person_id", "updated_at") ON "social_conversations" TO "shareat_app";
--> statement-breakpoint
GRANT DELETE ON "social_conversations" TO "shareat_app";
--> statement-breakpoint
GRANT DELETE ON "social_messages" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("draft_state", "send_status", "external_message_id", "sent_at") ON "social_messages" TO "shareat_app";
--> statement-breakpoint
-- The webhook is unauthenticated: it knows only a page id (POST) or a verify token (GET), so it cannot name an organisation. This function lists the channels with NO secret in the
-- result; the caller then opens the organisation's own transaction and reads the encrypted secrets under row level security. row_security = off makes any owner that RLS could filter
-- fail loudly instead of returning nothing (the 0162 pattern; the migrating role is a superuser locally and has BYPASSRLS in production).
CREATE OR REPLACE FUNCTION "social_channel_directory"() RETURNS TABLE ("channel_id" uuid, "org_id" uuid, "platform" text, "external_page_id" text, "status" text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
	SELECT c."id", c."org_id", c."platform", c."external_page_id", c."status" FROM "social_channels" c;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "social_channel_directory"() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "social_channel_directory"() TO "shareat_app";
--> statement-breakpoint
-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES. This slice adds manage_social_channels and reply_social_messages. Body identical to 0286 otherwise
-- (grants survive CREATE OR REPLACE). Whichever migration that re-creates this function merges LAST must list EVERY capability: re-copy the list, do not just keep this file's.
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
		'manage_social_channels', 'reply_social_messages'])) THEN
		RAISE EXCEPTION 'That is not a known capability, so no approval was logged.' USING ERRCODE = '22023';
	END IF;
	SELECT p."display_name" INTO v_name FROM "persons" p WHERE p."id" = p_person AND p."org_id" = v_org;
	SELECT s."id" INTO v_store FROM "stores" s WHERE s."id" = p_store AND s."org_id" = v_org;
	INSERT INTO "franchise_access_log" ("org_id", "franchisor_org_id", "agreement_id", "what", "franchisee_person_id", "person_name", "store_id", "capability")
	VALUES (v_org, v_franchisor, v_agreement, 'break_glass_approval', p_person, v_name, v_store, p_capability);
	RETURN true;
END;
$$;
