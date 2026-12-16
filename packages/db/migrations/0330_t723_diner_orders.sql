-- 0330 - T-723 (diner app slice C3): a diner asks for add-ons and refills from the phone; a server or cashier confirms it on the POS. Spec: docs/tasks/723-diner-orders.md. Hand-authored per ADR-012 s5.
-- Journal idx 330 (0328 is T-722, 0329 is T-726); `when` = 0328's (1814412707084) + 2 x 86400000 = 1814585507084.
--
-- WHAT IT ADDS
--   diner_order_requests   the staging table (ruling 2). A diner NEVER writes a bill line: a phone writes ONE row here (kind addon|refill, the lines it asks for), staff confirm it on the POS and
--                          the confirm calls the existing addLines / requestRefill. id = the phone's clientRequestId (the same id with the same content is a no-op, with different content is refused).
--                          status pending|confirmed|declined|expired. expires_at is set at insert from the business rule customer.request_expiry_minutes; a pending row past it, or whose table is no longer open, is EXPIRED
--                          by the next read (domain), so no job is needed.
--   diner_session_pacing   a VIEW of the package and refill lines of an open table (what the staff refill pacing reads), so the diner role can judge the HARD refill gates (ruling 4) without ever reading table_session_lines.
--   diner_order_requests_bump_state   a trigger function (SECURITY DEFINER, pinned search_path) that adds 1 to the store's pos_stores.state_version when a phone inserts a request, so the POS polls pick it up.
-- GRANTS
--   shareat_diner   diner_order_requests: SELECT (id, org_id, store_id, session_id, participant_id, kind, status, lines, created_at, expires_at, decided_at, decline_reason) and INSERT (id, org_id, store_id, session_id, participant_id, kind, lines, expires_at).
--                   Never decided_by, never confirmed_line_ids, never UPDATE or DELETE. Two RESTRICTIVE policies pin the role to its OWN participant (set per transaction by the domain: app.diner_participant): it can read and insert only that phone's rows, and only as pending.
--                   diner_session_pacing SELECT; pos_stores SELECT (refill_cooldown_seconds, refill_kitchen_minutes, refill_first_serving_minutes) added to T-721's (id, org_id, store_id, mode).
--                   business_rule_values: the restrictive policy brv_diner_customer_only is widened by ONE more key, pos.refill_side_max (the side limit a diner is held to). The new customer.* rules are inside the existing customer.% filter.
--   shareat_app     diner_order_requests: SELECT, INSERT, and UPDATE (status, decided_by, decided_at, decline_reason, confirmed_line_ids) for the confirm, decline and expiry.
-- RLS: org_id = app_current_org(), ENABLE + FORCE. Composite same-org FKs from birth (store, session by store, person).
-- LOCK BUDGET: lock_timeout 5s first; one new empty table, one view, a policy swap, GRANTs. No existing table is rewritten or scanned.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "diner_order_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"lines" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decline_reason" text,
	"confirmed_line_ids" uuid[],
	CONSTRAINT "diner_order_requests_kind_check" CHECK ("kind" IN ('addon', 'refill')),
	CONSTRAINT "diner_order_requests_status_check" CHECK ("status" IN ('pending', 'confirmed', 'declined', 'expired')),
	CONSTRAINT "diner_order_requests_lines_check" CHECK (jsonb_typeof("lines") = 'array' AND jsonb_array_length("lines") BETWEEN 1 AND 100),
	CONSTRAINT "diner_order_requests_expiry_check" CHECK ("expires_at" > "created_at"),
	CONSTRAINT "diner_order_requests_decision_shape_check" CHECK (
		("status" = 'pending' AND "decided_at" IS NULL AND "decided_by" IS NULL AND "decline_reason" IS NULL AND "confirmed_line_ids" IS NULL)
		OR ("status" = 'confirmed' AND "decided_at" IS NOT NULL AND "decided_by" IS NOT NULL AND "decline_reason" IS NULL AND "confirmed_line_ids" IS NOT NULL)
		OR ("status" = 'declined' AND "decided_at" IS NOT NULL AND "decided_by" IS NOT NULL AND "decline_reason" IS NOT NULL AND "confirmed_line_ids" IS NULL)
		OR ("status" = 'expired' AND "decided_at" IS NOT NULL AND "decided_by" IS NULL AND "decline_reason" IS NULL AND "confirmed_line_ids" IS NULL)
	)
);
--> statement-breakpoint
ALTER TABLE "diner_order_requests" ADD CONSTRAINT "diner_order_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_order_requests" ADD CONSTRAINT "diner_order_requests_participant_id_diner_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "diner_participants" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_participants" ADD CONSTRAINT "diner_participants_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "diner_order_requests" ADD CONSTRAINT "diner_order_requests_participant_same_org_fk" FOREIGN KEY ("org_id", "participant_id") REFERENCES "diner_participants" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_order_requests" ADD CONSTRAINT "diner_order_requests_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_order_requests" ADD CONSTRAINT "diner_order_requests_session_same_store_fk" FOREIGN KEY ("store_id", "session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_order_requests" ADD CONSTRAINT "diner_order_requests_decided_by_same_org_fk" FOREIGN KEY ("org_id", "decided_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "diner_order_requests_session_idx" ON "diner_order_requests" ("session_id", "created_at");
--> statement-breakpoint
CREATE INDEX "diner_order_requests_store_pending_idx" ON "diner_order_requests" ("store_id", "created_at") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX "diner_order_requests_participant_idx" ON "diner_order_requests" ("participant_id", "created_at");
--> statement-breakpoint

ALTER TABLE "diner_order_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "diner_order_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "diner_order_requests_org_isolation" ON "diner_order_requests" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
-- The phone sees and writes ITS OWN rows only. The domain sets app.diner_participant (a transaction setting) before any diner call; an unset setting matches nothing.
CREATE POLICY "diner_order_requests_own_read" ON "diner_order_requests" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("participant_id"::text = current_setting('app.diner_participant', true));
--> statement-breakpoint
CREATE POLICY "diner_order_requests_own_insert" ON "diner_order_requests" AS RESTRICTIVE FOR INSERT TO "shareat_diner" WITH CHECK ("participant_id"::text = current_setting('app.diner_participant', true) AND "status" = 'pending');
--> statement-breakpoint
GRANT SELECT, INSERT ON "diner_order_requests" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "decided_by", "decided_at", "decline_reason", "confirmed_line_ids") ON "diner_order_requests" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "session_id", "participant_id", "kind", "status", "lines", "created_at", "expires_at", "decided_at", "decline_reason") ON "diner_order_requests" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("id", "org_id", "store_id", "session_id", "participant_id", "kind", "lines", "expires_at") ON "diner_order_requests" TO "shareat_diner";
--> statement-breakpoint

-- A new request must show up on the POS screens, which poll pos_stores.state_version. The diner role cannot write pos_stores, so the bump is a trigger whose function runs as its owner and does exactly one thing:
-- add 1 to the state_version of the request's own store. SECURITY DEFINER with a pinned search_path; it is a trigger function only (no EXECUTE for anyone, so it cannot be called directly).
CREATE FUNCTION "diner_order_requests_bump_state"() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
	UPDATE "pos_stores" SET "state_version" = "state_version" + 1 WHERE "org_id" = NEW."org_id" AND "store_id" = NEW."store_id";
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "diner_order_requests_bump_state"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "diner_order_requests_bump_state_trg" AFTER INSERT ON "diner_order_requests" FOR EACH ROW EXECUTE FUNCTION "diner_order_requests_bump_state"();
--> statement-breakpoint

-- The package and refill lines of an OPEN dine-in table, exactly what the staff pacing reads (posV2Repo.refillPacingFacts). A plain (owner) view filtered by the transaction's own org AND by the one table the bound participant (app.diner_participant) sits at: a phone cannot read another table's pacing.
CREATE VIEW "diner_session_pacing" AS
	SELECT l."org_id", l."store_id", l."session_id", l."kind", l."menu_item_id", l."qty", l."served_qty", l."cancelled_qty", l."added_at_device", l."served_at_device"
	  FROM "table_session_lines" l
	  JOIN "table_sessions" s ON s."store_id" = l."store_id" AND s."id" = l."session_id"
	 WHERE s."status" = 'open' AND s."mode" = 'dine_in' AND l."kind" IN ('package', 'refill') AND l."cancelled_qty" < l."qty" AND l."org_id" = app_current_org()
		   AND l."session_id" = (SELECT p."session_id" FROM "diner_participants" p WHERE p."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true));
--> statement-breakpoint
GRANT SELECT ON "diner_session_pacing" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("refill_cooldown_seconds", "refill_kitchen_minutes", "refill_first_serving_minutes") ON "pos_stores" TO "shareat_diner";
--> statement-breakpoint

-- T-721 limited the role to customer.* rows, T-722 added the business-day start hour. A diner's side-refill quantity is held to the same limit staff are (pos.refill_side_max); nothing else is added.
DROP POLICY brv_diner_customer_only ON business_rule_values;
--> statement-breakpoint
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%' OR key IN ('pos.business_day_start_hour', 'pos.refill_side_max'));
