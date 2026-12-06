-- 0312 - T-681 S3+S4: pos_change_requests, a server's request to change a table's guest count or package, decided by the cashier (v1's ApprovalQueue). Spec: C:\shareat\681-spec.md (R5-R7, section 6); hand-authored per ADR-012 s5.
-- Journal idx 312: 0310's 1812857507084 + 2 x 86400000 = 1813030307084 (0311 is T-678's, reserved and unmerged; BOSS renumbers at merge time if main moved).
--
-- WHY. Ian, 5 Dec 2026: "redesign the refill page to be like the server page in the v1 ... ask for change for the table like change in number of guests and change in package". v1 kept "pending" on the session document;
-- v2 sessions have no such field, so the request is a row. ONE pending request per kind per table is held by the DATABASE (partial unique index = v1's "already pending" refusal).
--
-- WHAT IT ADDS: one table, pos_change_requests.
--   kind            'heads' (requested_heads 1..200) | 'package' (requested_variant_id); the CHECK ties each kind to its own value and no other.
--   reason_key      v1's five fixed reasons (guest_request, guest_left, additional_guest, item_unavailable, other); 'other' needs a non-blank note (<= 200).
--   heads_at_request the billed heads when asked; an approval is refused when the table moved since (audit M3).
--   status          pending | approved | rejected | closed (closed = the table was paid or voided while it waited, audit L6); decided_by + decided_at exist together and only once decided.
-- GRANTS (ADR-012 s5 4a): SELECT + INSERT (default) and UPDATE (status, decided_by, decided_at): the cashier decides once, nothing else is rewritten. No DELETE (a request is history).
-- RLS ENABLE + FORCE and one org_isolation policy through app_current_org(). Same-org FKs from birth: stores, persons, menu_item_variants by (org_id, x); the session by the store-scoped (store_id, id) composite.
-- NO new capability: asking = request_pos_refill, deciding = record_sale (R6). LOCK BUDGET: lock_timeout 5s first; a new, empty table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "pos_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"requested_heads" integer,
	"requested_variant_id" uuid,
	"reason_key" text NOT NULL,
	"reason_note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid NOT NULL,
	"heads_at_request" integer NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "pos_change_requests_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "pos_change_requests_kind_check" CHECK ("kind" IN ('heads', 'package')),
	CONSTRAINT "pos_change_requests_kind_value_check" CHECK (("kind" = 'heads' AND "requested_heads" BETWEEN 1 AND 200 AND "requested_variant_id" IS NULL) OR ("kind" = 'package' AND "requested_variant_id" IS NOT NULL AND "requested_heads" IS NULL)),
	CONSTRAINT "pos_change_requests_reason_key_check" CHECK ("reason_key" IN ('guest_request', 'guest_left', 'additional_guest', 'item_unavailable', 'other')),
	CONSTRAINT "pos_change_requests_reason_note_check" CHECK (("reason_note" IS NULL OR length("reason_note") <= 200) AND ("reason_key" <> 'other' OR length(btrim(coalesce("reason_note", ''))) > 0)),
	CONSTRAINT "pos_change_requests_heads_at_request_check" CHECK ("heads_at_request" BETWEEN 0 AND 200),
	CONSTRAINT "pos_change_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected', 'closed')),
	CONSTRAINT "pos_change_requests_decided_shape_check" CHECK (("status" = 'pending' AND "decided_by" IS NULL AND "decided_at" IS NULL) OR ("status" <> 'pending' AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_requested_variant_id_fk" FOREIGN KEY ("requested_variant_id") REFERENCES "menu_item_variants" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_requested_by_persons_id_fk" FOREIGN KEY ("requested_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_decided_by_persons_id_fk" FOREIGN KEY ("decided_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_session_same_store_fk" FOREIGN KEY ("store_id", "session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_requested_variant_id_same_org_fk" FOREIGN KEY ("org_id", "requested_variant_id") REFERENCES "menu_item_variants" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_requested_by_same_org_fk" FOREIGN KEY ("org_id", "requested_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ADD CONSTRAINT "pos_change_requests_decided_by_same_org_fk" FOREIGN KEY ("org_id", "decided_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint

CREATE UNIQUE INDEX "pos_change_requests_one_pending_unique" ON "pos_change_requests" ("session_id", "kind") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX "pos_change_requests_store_pending_idx" ON "pos_change_requests" ("store_id", "requested_at") WHERE "status" = 'pending';
--> statement-breakpoint

ALTER TABLE "pos_change_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pos_change_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "pos_change_requests_org_isolation" ON "pos_change_requests" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT UPDATE ("status", "decided_by", "decided_at") ON "pos_change_requests" TO "shareat_app";

--> statement-breakpoint

-- Audit L7: a request is decided ONCE. pending -> approved | rejected | closed, nothing else; a decided row never changes again. Decides only from OLD/NEW: a history guard, ENABLE ALWAYS (triggers/registry.ts).
CREATE FUNCTION "pos_change_requests_status_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	IF OLD.status <> 'pending' THEN
		RAISE EXCEPTION 'A change request that was already % cannot change again (%).', OLD.status, OLD.id USING ERRCODE = 'restrict_violation';
	END IF;
	IF NEW.status NOT IN ('approved', 'rejected', 'closed') THEN
		RAISE EXCEPTION 'A pending change request can only be approved, rejected or closed (%).', OLD.id USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "pos_change_requests_status_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "pos_change_requests_status_guard" BEFORE UPDATE ON "pos_change_requests" FOR EACH ROW EXECUTE FUNCTION "pos_change_requests_status_guard"();
--> statement-breakpoint
ALTER TABLE "pos_change_requests" ENABLE ALWAYS TRIGGER "pos_change_requests_status_guard";
