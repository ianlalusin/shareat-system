-- 0352 - T-742 (W-01 S2): pos_approval_requests, a cashier's request that a manager approve a post-sale refund or a deposit refund/keep REMOTELY from the ERP. Spec: docs/tasks/742-pos-remote-approval.md; hand-authored per ADR-012 s5.
-- Journal idx 352; `when` = 0349's (1816227107084) + 3 x 86400000 = 1816486307084. 0350 (T-741 S2) and 0351 (DEF-1033) are on other open branches; renumber to the next free one at merge time if needed.
--
-- WHY. A manager used to approve a refund only by typing a PIN at the till. Ian (18 Dec 2026, "A, remote approval"): the cashier starts the refund on the POS, a manager approves it in the ERP from any device
-- (capability-gated, audited), and the cashier then pays it out at the till. The row is the hand-off: pending -> approved | declined -> used (consumed once by the refund or the deposit close).
--
-- WHAT IT ADDS: one table. `payload_hash` is sha256 of the canonical refund / deposit input, computed by the domain (never taken from a device); consuming the approval re-computes it, so a changed refund cannot ride an old approval.
-- `summary` is what the approver sees (amount, receipt no or the reservation's time and party size, line count, tender names, reason): no person names, no card numbers (bible row 353).
-- GRANTS (ADR-012 s5 4a): shareat_app SELECT, INSERT, and UPDATE on status, decided_by, decided_at, decline_reason, used_at only. No DELETE.
-- RLS: ENABLE + FORCE, policy pos_approval_requests_org_isolation through app_current_org() with a WITH CHECK.
-- LOCK BUDGET: lock_timeout 5s first; one new empty table, no backfill.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "pos_approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"request_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"payload_hash" text NOT NULL,
	"summary" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decline_reason" text,
	"used_at" timestamp with time zone,
	CONSTRAINT "pos_approval_requests_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "pos_approval_requests_request_unique" UNIQUE ("org_id", "kind", "request_id"),
	CONSTRAINT "pos_approval_requests_kind_check" CHECK ("kind" IN ('refund', 'deposit_refund', 'deposit_keep')),
	CONSTRAINT "pos_approval_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'declined', 'used')),
	CONSTRAINT "pos_approval_requests_pending_shape_check" CHECK ("status" <> 'pending' OR ("decided_by" IS NULL AND "decided_at" IS NULL AND "decline_reason" IS NULL AND "used_at" IS NULL)),
	CONSTRAINT "pos_approval_requests_approved_shape_check" CHECK ("status" NOT IN ('approved', 'used') OR ("decided_by" IS NOT NULL AND "decided_at" IS NOT NULL AND "decline_reason" IS NULL)),
	CONSTRAINT "pos_approval_requests_declined_shape_check" CHECK ("status" <> 'declined' OR ("decided_by" IS NOT NULL AND "decided_at" IS NOT NULL AND "decline_reason" IS NOT NULL)),
	CONSTRAINT "pos_approval_requests_used_shape_check" CHECK (("status" = 'used') = ("used_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_requested_by_persons_id_fk" FOREIGN KEY ("requested_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_decided_by_persons_id_fk" FOREIGN KEY ("decided_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_requested_by_same_org_fk" FOREIGN KEY ("org_id", "requested_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" ADD CONSTRAINT "pos_approval_requests_decided_by_same_org_fk" FOREIGN KEY ("org_id", "decided_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "pos_approval_requests_store_pending_idx" ON "pos_approval_requests" ("store_id", "requested_at") WHERE "status" = 'pending';
--> statement-breakpoint

ALTER TABLE "pos_approval_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pos_approval_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "pos_approval_requests_org_isolation" ON "pos_approval_requests" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

REVOKE ALL ON "pos_approval_requests" FROM "shareat_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON "pos_approval_requests" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "decided_by", "decided_at", "decline_reason", "used_at") ON "pos_approval_requests" TO "shareat_app";
--> statement-breakpoint
RESET lock_timeout;
