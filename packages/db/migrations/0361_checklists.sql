-- 0361 - T-779 / WO-15: shift checklists (`checklist_templates`, `checklist_template_items`,
-- `checklist_reports`, `checklist_report_items`), file purpose `checklist_photo`, rights
-- (`submit_checklist`, `review_checklist`, `manage_checklists`) with 0356-style position backfill,
-- and `log_break_glass_approval` capability list update.
-- Hand-authored per ADR-012 §5. Journal idx 361; `when` = 0360's (1817177507084) + 86400000 = 1817263907084.
--
-- WHAT IT ADDS
--   checklist_templates       per-store shift duties template (opening|mid|closing, optional position). KEEP. Retired via is_active, never deleted.
--   checklist_template_items  template items (text <= 200, needs_photo, sort_order, is_active). KEEP. Composite (store_id, template_id) FK only.
--   checklist_reports         one report per (template_id, business_date) in Manila calendar date (submitted|sent_back|accepted). PURGE.
--                             Accepted report is immutable (ENABLE ALWAYS trigger locks status, who, when, note; DELETE always refused).
--   checklist_report_items    items copied from template at submit (text, needs_photo, sort_order frozen by trigger; photo required when done=true & needs_photo=true). PURGE.
--                             Immutable once parent report is accepted (ENABLE ALWAYS trigger; DELETE always refused).
--   stored_files_purpose_check widened with 'checklist_photo' (14 values; NOT VALID then VALIDATE).
--   B0361 backfill            submit_checklist default ON for every active store position (INSERT-IF-ABSENT) + person_grants + audit_log.
--   log_break_glass_approval  updated capability array with submit_checklist, review_checklist, manage_checklists.
--
-- RLS: all four tables have ENABLE + FORCE RLS and standard org isolation (org_id = app_current_org()).
--      shareat_app receives SELECT, INSERT, and column-level UPDATE only (no DELETE on any of the four tables).
-- TRIGGERS: checklist_reports_guard, checklist_report_items_guard (ENABLE ALWAYS, registered in triggers/registry.ts).
-- LOCK BUDGET: lock_timeout 5s first; four new empty tables (SHARE ROW EXCLUSIVE on referenced parent tables
--              organizations/stores/positions/persons/stored_files when adding FKs), brief ACCESS EXCLUSIVE on
--              stored_files for DROP/ADD CONSTRAINT NOT VALID plus SHARE UPDATE EXCLUSIVE for VALIDATE CONSTRAINT,
--              row-level inserts into position_capability_defaults/person_grants/audit_log, and one CREATE OR REPLACE
--              FUNCTION on log_break_glass_approval.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "checklist_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"shift" text NOT NULL,
	"position_id" uuid,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"retired_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklist_templates_org_id_id_unique" UNIQUE ("org_id","id"),
	CONSTRAINT "checklist_templates_store_id_id_unique" UNIQUE ("store_id","id"),
	CONSTRAINT "checklist_templates_shift_check" CHECK ("shift" IN ('opening','mid','closing')),
	CONSTRAINT "checklist_templates_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "checklist_templates_retired_at_check" CHECK ("is_active" = ("retired_at" IS NULL)),
	CONSTRAINT "checklist_templates_sort_order_check" CHECK ("sort_order" >= 0)
);
--> statement-breakpoint

CREATE TABLE "checklist_template_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"text" text NOT NULL,
	"needs_photo" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklist_template_items_store_id_id_unique" UNIQUE ("store_id","id"),
	CONSTRAINT "checklist_template_items_text_check" CHECK (length(btrim("text")) BETWEEN 1 AND 200),
	CONSTRAINT "checklist_template_items_sort_order_check" CHECK ("sort_order" >= 0)
);
--> statement-breakpoint

CREATE TABLE "checklist_reports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"submitted_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"manager_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklist_reports_store_id_id_unique" UNIQUE ("store_id","id"),
	CONSTRAINT "checklist_reports_template_date_unique" UNIQUE ("template_id","business_date"),
	CONSTRAINT "checklist_reports_status_check" CHECK ("status" IN ('submitted','sent_back','accepted')),
	CONSTRAINT "checklist_reports_manager_note_check" CHECK ("manager_note" IS NULL OR length(btrim("manager_note")) BETWEEN 1 AND 500),
	CONSTRAINT "checklist_reports_decision_pair_check" CHECK (("decided_by" IS NULL) = ("decided_at" IS NULL)),
	CONSTRAINT "checklist_reports_status_shape_check" CHECK (
		"status" = 'submitted'
		OR ("status" = 'sent_back' AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL AND "manager_note" IS NOT NULL AND length(btrim("manager_note")) >= 1)
		OR ("status" = 'accepted' AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL AND "decided_by" <> "submitted_by")
	)
);
--> statement-breakpoint

CREATE TABLE "checklist_report_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"template_item_id" uuid,
	"text" text NOT NULL,
	"needs_photo" boolean NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"done" boolean NOT NULL,
	"file_id" uuid,
	"sent_back" boolean DEFAULT false NOT NULL,
	"answered_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklist_report_items_text_check" CHECK (length(btrim("text")) BETWEEN 1 AND 200),
	CONSTRAINT "checklist_report_items_sort_order_check" CHECK ("sort_order" >= 0),
	CONSTRAINT "checklist_report_items_photo_required_check" CHECK (NOT "done" OR NOT "needs_photo" OR "file_id" IS NOT NULL)
);
--> statement-breakpoint

ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_org_id_organizations_id_fk"
	FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_store_id_stores_id_fk"
	FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_store_id_same_org_fk"
	FOREIGN KEY ("org_id","store_id") REFERENCES "stores"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_position_id_positions_id_fk"
	FOREIGN KEY ("position_id") REFERENCES "positions"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_position_id_same_org_fk"
	FOREIGN KEY ("org_id","position_id") REFERENCES "positions"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_created_by_persons_id_fk"
	FOREIGN KEY ("created_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_created_by_same_org_fk"
	FOREIGN KEY ("org_id","created_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_updated_by_persons_id_fk"
	FOREIGN KEY ("updated_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_updated_by_same_org_fk"
	FOREIGN KEY ("org_id","updated_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE "checklist_template_items" ADD CONSTRAINT "checklist_template_items_org_id_organizations_id_fk"
	FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_template_items" ADD CONSTRAINT "checklist_template_items_store_id_stores_id_fk"
	FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_template_items" ADD CONSTRAINT "checklist_template_items_store_id_same_org_fk"
	FOREIGN KEY ("org_id","store_id") REFERENCES "stores"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_template_items" ADD CONSTRAINT "checklist_template_items_template_same_store_fk"
	FOREIGN KEY ("store_id","template_id") REFERENCES "checklist_templates"("store_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_org_id_organizations_id_fk"
	FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_store_id_stores_id_fk"
	FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_store_id_same_org_fk"
	FOREIGN KEY ("org_id","store_id") REFERENCES "stores"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_template_same_store_fk"
	FOREIGN KEY ("store_id","template_id") REFERENCES "checklist_templates"("store_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_submitted_by_persons_id_fk"
	FOREIGN KEY ("submitted_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_submitted_by_same_org_fk"
	FOREIGN KEY ("org_id","submitted_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_decided_by_persons_id_fk"
	FOREIGN KEY ("decided_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_reports" ADD CONSTRAINT "checklist_reports_decided_by_same_org_fk"
	FOREIGN KEY ("org_id","decided_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_org_id_organizations_id_fk"
	FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_store_id_stores_id_fk"
	FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_store_id_same_org_fk"
	FOREIGN KEY ("org_id","store_id") REFERENCES "stores"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_report_same_store_fk"
	FOREIGN KEY ("store_id","report_id") REFERENCES "checklist_reports"("store_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_template_item_same_store_fk"
	FOREIGN KEY ("store_id","template_item_id") REFERENCES "checklist_template_items"("store_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_file_id_stored_files_id_fk"
	FOREIGN KEY ("file_id") REFERENCES "stored_files"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_file_id_same_org_fk"
	FOREIGN KEY ("org_id","file_id") REFERENCES "stored_files"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_answered_by_persons_id_fk"
	FOREIGN KEY ("answered_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ADD CONSTRAINT "checklist_report_items_answered_by_same_org_fk"
	FOREIGN KEY ("org_id","answered_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

CREATE INDEX "checklist_templates_store_active_idx" ON "checklist_templates" ("store_id", "is_active", "shift", "sort_order");
--> statement-breakpoint
CREATE INDEX "checklist_template_items_template_idx" ON "checklist_template_items" ("template_id", "is_active", "sort_order");
--> statement-breakpoint
CREATE INDEX "checklist_reports_store_date_status_idx" ON "checklist_reports" ("store_id", "business_date", "status");
--> statement-breakpoint
CREATE INDEX "checklist_report_items_report_order_idx" ON "checklist_report_items" ("report_id", "done", "sort_order");
--> statement-breakpoint
CREATE INDEX "checklist_report_items_file_idx" ON "checklist_report_items" ("file_id") WHERE "file_id" IS NOT NULL;
--> statement-breakpoint

-- Immutability and own-work guards (ENABLE ALWAYS, registered in triggers/registry.ts).
CREATE FUNCTION "checklist_reports_guard_fn"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'checklist_reports cannot be deleted (report %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF TG_OP = 'INSERT' THEN
		IF NEW.status = 'accepted' THEN
			RAISE EXCEPTION 'A checklist report cannot be inserted already accepted (report %).', NEW.id
				USING ERRCODE = 'restrict_violation';
		END IF;
		RETURN NEW;
	END IF;
	IF OLD.status = 'accepted' THEN
		RAISE EXCEPTION 'An accepted checklist report never changes (report %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF (NEW.id, NEW.org_id, NEW.store_id, NEW.template_id, NEW.business_date, NEW.submitted_by, NEW.created_at)
		IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.store_id, OLD.template_id, OLD.business_date, OLD.submitted_by, OLD.created_at) THEN
		RAISE EXCEPTION 'A checklist report''s identity, date and submitter never change (report %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF NEW.status = 'accepted' AND EXISTS (
		SELECT 1 FROM "checklist_report_items" i
		 WHERE i."store_id" = NEW."store_id"
		   AND i."report_id" = NEW."id"
		   AND i."answered_by" = NEW."decided_by"
	) THEN
		RAISE EXCEPTION 'A person who answered any item on a checklist report cannot accept it (report %).', NEW.id
			USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "checklist_reports_guard_fn"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "checklist_reports_guard"
	BEFORE INSERT OR UPDATE OR DELETE ON "checklist_reports"
	FOR EACH ROW EXECUTE FUNCTION "checklist_reports_guard_fn"();
--> statement-breakpoint
ALTER TABLE "checklist_reports" ENABLE ALWAYS TRIGGER "checklist_reports_guard";
--> statement-breakpoint

CREATE FUNCTION "checklist_report_items_guard_fn"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
	v_status text;
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'checklist_report_items cannot be deleted (item %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	SELECT r."status" INTO v_status
	  FROM "checklist_reports" r
	 WHERE r."id" = NEW.report_id AND r."store_id" = NEW.store_id;
	IF v_status = 'accepted' THEN
		RAISE EXCEPTION 'Items on an accepted checklist report never change (report %).', NEW.report_id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF TG_OP = 'UPDATE' AND (NEW.id, NEW.org_id, NEW.store_id, NEW.report_id, NEW.template_item_id, NEW.text, NEW.needs_photo, NEW.sort_order, NEW.created_at)
		IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.store_id, OLD.report_id, OLD.template_item_id, OLD.text, OLD.needs_photo, OLD.sort_order, OLD.created_at) THEN
		RAISE EXCEPTION 'Copied checklist item wording and photo requirement never change (item %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "checklist_report_items_guard_fn"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "checklist_report_items_guard"
	BEFORE INSERT OR UPDATE OR DELETE ON "checklist_report_items"
	FOR EACH ROW EXECUTE FUNCTION "checklist_report_items_guard_fn"();
--> statement-breakpoint
ALTER TABLE "checklist_report_items" ENABLE ALWAYS TRIGGER "checklist_report_items_guard";
--> statement-breakpoint

-- RLS: ENABLE + FORCE + standard org isolation on all four tables.
ALTER TABLE "checklist_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "checklist_templates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "checklist_templates_org_isolation" ON "checklist_templates" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

ALTER TABLE "checklist_template_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "checklist_template_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "checklist_template_items_org_isolation" ON "checklist_template_items" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

ALTER TABLE "checklist_reports" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "checklist_reports" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "checklist_reports_org_isolation" ON "checklist_reports" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

ALTER TABLE "checklist_report_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "checklist_report_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "checklist_report_items_org_isolation" ON "checklist_report_items" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

-- Grants to shareat_app: SELECT, INSERT, and column-level UPDATE only (no DELETE on any of the four tables).
GRANT SELECT, INSERT ON "checklist_templates", "checklist_template_items", "checklist_reports", "checklist_report_items" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("shift", "position_id", "name", "is_active", "retired_at", "sort_order", "updated_by", "updated_at") ON "checklist_templates" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("sort_order", "is_active", "updated_at") ON "checklist_template_items" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "submitted_at", "decided_by", "decided_at", "manager_note", "updated_at") ON "checklist_reports" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("done", "file_id", "sent_back", "answered_by", "updated_at") ON "checklist_report_items" TO "shareat_app";
--> statement-breakpoint

-- Widen stored_files_purpose_check with 'checklist_photo' (14 values).
ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_purpose_check" CHECK ("purpose" IN (
	'receipt_photo', 'ar_collection_proof', 'memo_document', 'wastage_dispute', 'onboarding_document',
	'staff_photo', 'staff_signature', 'leave_document', 'channel_settlement_file', 'staff_deduction_agreement',
	'punch_photo', 'diner_banner', 'menu_item_photo', 'checklist_photo'
)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "stored_files" VALIDATE CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint

-- B0361:begin
-- Give submit_checklist to all active store positions by default (0356 pattern; insert-if-absent).
SET LOCAL row_security = off;
--> statement-breakpoint
WITH org_attribution AS (
	SELECT
		o."id" AS org_id,
		COALESCE(
			(SELECT pr."person_id" FROM "person_roles" pr
			 WHERE pr."org_id" = o."id" AND pr."role" = 'super_admin' AND pr."revoked_at" IS NULL
			 ORDER BY pr."granted_at" ASC, pr."person_id" ASC
			 LIMIT 1),
			(SELECT pr."person_id" FROM "person_roles" pr
			 WHERE pr."org_id" = o."id" AND pr."role" = 'admin' AND pr."revoked_at" IS NULL
			 ORDER BY pr."granted_at" ASC, pr."person_id" ASC
			 LIMIT 1)
		) AS set_by
	FROM "organizations" o
)
, ins AS (
INSERT INTO "position_capability_defaults" ("org_id", "position_id", "store_id", "capability", "set_by")
SELECT s."org_id", p."id", s."id", 'submit_checklist', oa."set_by"
  FROM "stores" s
  JOIN "positions" p ON p."org_id" = s."org_id" AND p."is_active" = true AND (p."store_id" IS NULL OR p."store_id" = s."id")
  JOIN org_attribution oa ON oa."org_id" = s."org_id" AND oa."set_by" IS NOT NULL
ON CONFLICT ("position_id", "store_id", "capability") WHERE "revoked_at" IS NULL DO NOTHING
RETURNING "org_id", "store_id", "capability"
)
INSERT INTO "audit_log" ("org_id", "actor_person_id", "action", "entity", "entity_id", "before", "after", "source", "category", "sensitivity", "severity", "retention_class")
SELECT i."org_id", NULL, 'position_default.backfilled', 'position_capability_defaults', i."org_id", NULL,
	jsonb_build_object('task', 't779-checklists', 'position', 'all-store-positions', 'rowsAdded', count(*), 'pairs', jsonb_agg(jsonb_build_object('storeId', i."store_id", 'capability', i."capability") ORDER BY i."store_id", i."capability"), 'capabilities', jsonb_build_array('submit_checklist')),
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
 WHERE e."ended_on" IS NULL
   AND d."capability" = 'submit_checklist'
 ORDER BY e."person_id", d."capability", e."store_id", d."set_at"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0361:end
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; this adds submit_checklist, review_checklist, manage_checklists.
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
		'submit_checklist', 'review_checklist', 'manage_checklists'])) THEN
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
