-- 0332 - T-733 (diner app slice C4): order status, the running bill, "Call staff" and "Add griller" on the diner's phone. Spec: docs/tasks/733-diner-status-bill-requests.md. Hand-authored per ADR-012 s5.
-- Journal idx 332; `when` = 0331's (1814671907084) + 86400000 = 1814758307084. Renumber at merge if another migration lands first.
--
-- WHAT IT ADDS
--   diner_service_requests   what a table asks of STAFF that is not an order: kind call_staff (reason water|utensils|bill_out|other, optional) or griller (one extra griller; staff confirm it through the POS GrillerConfirm,
--                            which adds the griller charge, or decline it with a reason). status open|acknowledged|confirmed|declined: a call is open -> acknowledged; a griller is open -> confirmed|declined.
--                            A table holds at most ONE open call (partial unique index). id = the phone's clientRequestId (same id + same content is a no-op).
--   diner_service_requests_bump_state   trigger function (SECURITY DEFINER, pinned search_path, no EXECUTE) adding 1 to the store's pos_stores.state_version when a phone inserts one, so the POS polls pick it up.
--   diner_bill_lines / diner_bill_discounts / diner_bill_charges / diner_bill_context   VIEWS of the diner's OWN table's bill inputs (lines, active discounts, active charges, the org's tax type and the store's last Z date).
--                            They hand the diner role exactly what the POS bill arithmetic (priceSession) reads, so the phone shows the till's figure through the same function and the role never gets a grant on a bill table.
--   diner_request_progress   a VIEW of how far the diner's OWN confirmed order requests are served (units asked / served; a revoked phone sees none), so the phone can say Confirmed -> Served without a grant on table_session_lines.
--   diner_griller_offer      a VIEW of the active griller charge switched on at the diner's store (preset, name, amount), so the Add griller button shows the configured price.
--   Every view filters by the transaction's org AND by the diner's own participant (app.diner_participant, set by the domain) and that participant must not be revoked: another table's bill is not reachable even by a bugged route.
-- GRANTS
--   shareat_diner   diner_service_requests: SELECT (id, org_id, store_id, session_id, participant_id, kind, reason, status, created_at, handled_at, decline_reason) and INSERT (id, org_id, store_id, session_id, participant_id, kind, reason).
--                   Never handled_by, never charge_id, never UPDATE or DELETE. A RESTRICTIVE read policy limits it to ITS OWN table's rows; a RESTRICTIVE insert policy to its own live participant, status open, AND that participant's own session and store (a phone cannot file a request against another table).
--                   SELECT on the six views. business_rule_values: the restrictive policy brv_diner_customer_only is widened by exactly two more keys, tax.vat_percent and pos.senior_pwd_discount_percent (the two rates the bill reads).
--   shareat_app     diner_service_requests: SELECT and UPDATE (status, handled_by, handled_at, decline_reason, charge_id).
-- RLS: org_id = app_current_org(), ENABLE + FORCE. Composite same-org FKs from birth.
-- LOCK BUDGET: lock_timeout 5s first; one new empty table, views, a policy swap, GRANTs. No existing table is rewritten or scanned.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "diner_service_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"decline_reason" text,
	"charge_id" uuid,
	CONSTRAINT "diner_service_requests_kind_check" CHECK ("kind" IN ('call_staff', 'griller')),
	CONSTRAINT "diner_service_requests_status_check" CHECK ("status" IN ('open', 'acknowledged', 'confirmed', 'declined')),
	CONSTRAINT "diner_service_requests_reason_check" CHECK ("reason" IS NULL OR ("kind" = 'call_staff' AND "reason" IN ('water', 'utensils', 'bill_out', 'other'))),
	CONSTRAINT "diner_service_requests_kind_status_check" CHECK (("kind" = 'call_staff' AND "status" IN ('open', 'acknowledged')) OR ("kind" = 'griller' AND "status" IN ('open', 'confirmed', 'declined'))),
	CONSTRAINT "diner_service_requests_decision_shape_check" CHECK (
		("status" = 'open' AND "handled_at" IS NULL AND "handled_by" IS NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL)
		OR ("status" = 'acknowledged' AND "handled_at" IS NOT NULL AND "handled_by" IS NOT NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL)
		OR ("status" = 'confirmed' AND "handled_at" IS NOT NULL AND "handled_by" IS NOT NULL AND "decline_reason" IS NULL AND "charge_id" IS NOT NULL)
		OR ("status" = 'declined' AND "handled_at" IS NOT NULL AND "handled_by" IS NOT NULL AND "decline_reason" IS NOT NULL AND "charge_id" IS NULL)
	)
);
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_participant_id_diner_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "diner_participants" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_participant_same_org_fk" FOREIGN KEY ("org_id", "participant_id") REFERENCES "diner_participants" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_session_same_store_fk" FOREIGN KEY ("store_id", "session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_handled_by_same_org_fk" FOREIGN KEY ("org_id", "handled_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_charge_same_org_fk" FOREIGN KEY ("org_id", "charge_id") REFERENCES "table_session_charges" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "diner_service_requests_one_open_call_key" ON "diner_service_requests" ("session_id") WHERE "kind" = 'call_staff' AND "status" = 'open';
--> statement-breakpoint
CREATE INDEX "diner_service_requests_session_idx" ON "diner_service_requests" ("session_id", "created_at");
--> statement-breakpoint
CREATE INDEX "diner_service_requests_store_open_idx" ON "diner_service_requests" ("store_id", "created_at") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX "diner_service_requests_participant_idx" ON "diner_service_requests" ("participant_id", "created_at");
--> statement-breakpoint

ALTER TABLE "diner_service_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "diner_service_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "diner_service_requests_org_isolation" ON "diner_service_requests" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
-- The phone reads the requests of ITS OWN TABLE (a second phone at the table sees "Staff has been called") and writes only its own participant's, as open.
CREATE POLICY "diner_service_requests_own_table_read" ON "diner_service_requests" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("session_id" IN (SELECT dp."session_id" FROM "diner_participants" dp WHERE dp."id"::text = current_setting('app.diner_participant', true) AND dp."revoked_at" IS NULL));
--> statement-breakpoint
CREATE POLICY "diner_service_requests_own_insert" ON "diner_service_requests" AS RESTRICTIVE FOR INSERT TO "shareat_diner" WITH CHECK ("participant_id"::text = current_setting('app.diner_participant', true) AND "status" = 'open'
	AND ("session_id", "store_id") IN (SELECT dp."session_id", dp."store_id" FROM "diner_participants" dp WHERE dp."id"::text = current_setting('app.diner_participant', true) AND dp."revoked_at" IS NULL));
--> statement-breakpoint
GRANT SELECT ON "diner_service_requests" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "handled_by", "handled_at", "decline_reason", "charge_id") ON "diner_service_requests" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "session_id", "participant_id", "kind", "reason", "status", "created_at", "handled_at", "decline_reason") ON "diner_service_requests" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("id", "org_id", "store_id", "session_id", "participant_id", "kind", "reason") ON "diner_service_requests" TO "shareat_diner";
--> statement-breakpoint

-- A new request must show on the POS screens, which poll pos_stores.state_version. The diner role cannot write pos_stores, so the bump is a trigger function that runs as its owner and does exactly one thing.
CREATE FUNCTION "diner_service_requests_bump_state"() RETURNS trigger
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
REVOKE ALL ON FUNCTION "diner_service_requests_bump_state"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "diner_service_requests_bump_state_trg" AFTER INSERT ON "diner_service_requests" FOR EACH ROW EXECUTE FUNCTION "diner_service_requests_bump_state"();
--> statement-breakpoint

-- The bill inputs of the diner's OWN table. Plain (owner) views, each filtered by the transaction's org and by the live participant named by app.diner_participant: no setting, a revoked phone or another table matches nothing.
CREATE VIEW "diner_bill_lines" AS
	SELECT l."org_id", l."store_id", l."session_id", l."id", l."kind", l."name", l."qty", l."cancelled_qty", l."served_qty", l."unit_price", l."bundle_heads", l."added_at_device", l."added_at"
	  FROM "table_session_lines" l
	  JOIN "diner_participants" p ON p."store_id" = l."store_id" AND p."session_id" = l."session_id"
	 WHERE l."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
CREATE VIEW "diner_bill_discounts" AS
	SELECT d."org_id", d."store_id", l."session_id", d."id", d."session_line_id", d."kind", d."value_type", d."value", d."qty", d."status"
	  FROM "table_session_line_discounts" d
	  JOIN "table_session_lines" l ON l."store_id" = d."store_id" AND l."id" = d."session_line_id"
	  JOIN "diner_participants" p ON p."store_id" = l."store_id" AND p."session_id" = l."session_id"
	 WHERE d."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
CREATE VIEW "diner_bill_charges" AS
	SELECT c."org_id", c."store_id", c."session_id", c."id", c."name", c."unit_amount", c."qty", c."status", c."added_at_device"
	  FROM "table_session_charges" c
	  JOIN "diner_participants" p ON p."store_id" = c."store_id" AND p."session_id" = c."session_id"
	 WHERE c."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
CREATE VIEW "diner_bill_context" AS
	SELECT p."org_id", p."store_id", p."session_id", s."mode", s."status", o."tax_type",
	       (SELECT max(z."business_date")::text FROM "pos_day_closes" z WHERE z."org_id" = p."org_id" AND z."store_id" = p."store_id") AS last_z_business_date
	  FROM "diner_participants" p
	  JOIN "table_sessions" s ON s."store_id" = p."store_id" AND s."id" = p."session_id"
	  JOIN "organizations" o ON o."id" = p."org_id"
	 WHERE p."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
-- How far each of the diner's OWN confirmed requests has been served: the units its confirmed lines asked for (qty - cancelled) and the units served. A request with no confirmed lines has no row.
CREATE VIEW "diner_request_progress" AS
	SELECT r."org_id", r."id" AS request_id, r."participant_id",
	       coalesce(sum(l."qty" - l."cancelled_qty"), 0)::int AS units_total,
	       coalesce(sum(l."served_qty"), 0)::int AS units_served
	  FROM "diner_order_requests" r
	  JOIN "table_session_lines" l ON l."store_id" = r."store_id" AND l."id" = ANY (r."confirmed_line_ids")
	 WHERE r."org_id" = app_current_org() AND r."status" = 'confirmed' AND r."participant_id"::text = current_setting('app.diner_participant', true)
	   AND EXISTS (SELECT 1 FROM "diner_participants" dp WHERE dp."id" = r."participant_id" AND dp."revoked_at" IS NULL)
	 GROUP BY r."org_id", r."id", r."participant_id";
--> statement-breakpoint
-- The griller charge as the diner's store sells it: the org's ACTIVE griller charge switched on (active preset) at the store. Absent = the store has none, the phone shows no Add griller button.
CREATE VIEW "diner_griller_offer" AS
	SELECT p."org_id", p."store_id", cp."id" AS preset_id, cp."name", cp."amount"
	  FROM "diner_participants" p
	  JOIN "pos_charge_presets" cp ON cp."store_id" = p."store_id" AND cp."org_id" = p."org_id" AND cp."status" = 'active'
	  JOIN "charge_options" co ON co."id" = cp."charge_option_id" AND co."is_griller" AND co."status" = 'active'
	 WHERE p."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
GRANT SELECT ON "diner_bill_lines", "diner_bill_discounts", "diner_bill_charges", "diner_bill_context", "diner_request_progress", "diner_griller_offer" TO "shareat_diner";
--> statement-breakpoint

-- The phone shows the till's figure, so the diner role reads the two rates the bill arithmetic reads (and, from T-722, the business-day start hour). Nothing else is added.
DROP POLICY brv_diner_customer_only ON business_rule_values;
--> statement-breakpoint
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%' OR key IN ('pos.business_day_start_hour', 'pos.refill_side_max', 'tax.vat_percent', 'pos.senior_pwd_discount_percent'));
