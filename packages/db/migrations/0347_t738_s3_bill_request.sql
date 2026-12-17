-- 0347 - T-738 slice S3: "Request bill" becomes its own kind of request. Spec: docs/tasks/738-customer-v2-look.md rule 14. Hand-authored per ADR-012 s5.
-- Journal idx 347; `when` = 0346's (1815967907084) + 86400000 = 1816054307084. Renumber at merge if another migration lands first.
--
-- WHAT IT CHANGES (table diner_service_requests, T-733)
--   kind          + 'bill_request': the table asks for its bill. status open -> cancelled (the diner took it back) | paid (the sale completed) | closed (staff closed it by hand, or the table was voided).
--   status        + 'cancelled', 'paid', 'closed'.
--   closed_reason NEW text: why staff closed a request by hand ('table voided' when the void closed it). Only a closed request has one.
--   reason        'bill_out' is no longer a Call-staff reason. An OPEN call that asked for it becomes an open bill request (the table is still waiting for its bill); any other row that holds it just loses the reason.
--   One open bill request per table (partial unique index diner_service_requests_one_open_bill_key).
-- THE DINER MAY CANCEL its own table's open bill request, and nothing else: UPDATE (status, handled_at) by column, and a RESTRICTIVE UPDATE policy that lets only a bill_request of its own table go
--   from open to cancelled. It never writes kind, closed_reason or handled_by. Staff (shareat_app) also gets UPDATE (closed_reason).
-- STATE VERSION: a cancel bumps the store's pos_stores.state_version through the existing SECURITY DEFINER function (a new AFTER UPDATE trigger), so the Settling tag goes away on the POS at once.
-- AUDIT: the diner role may append the two new diner_bill_request.* audit rows (requested, cancelled) and read back the one it just wrote, as it already does for loyalty.* (the two policies are replaced, same names).
-- LOCK BUDGET: lock_timeout 5s first; the table is small (one row per phone request); five CHECKs are dropped and re-added (a full scan of a small table), one column added (nullable, no rewrite), one partial index.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "diner_service_requests" DROP CONSTRAINT "diner_service_requests_decision_shape_check";
--> statement-breakpoint
ALTER TABLE "diner_service_requests" DROP CONSTRAINT "diner_service_requests_kind_status_check";
--> statement-breakpoint
ALTER TABLE "diner_service_requests" DROP CONSTRAINT "diner_service_requests_reason_check";
--> statement-breakpoint
ALTER TABLE "diner_service_requests" DROP CONSTRAINT "diner_service_requests_status_check";
--> statement-breakpoint
ALTER TABLE "diner_service_requests" DROP CONSTRAINT "diner_service_requests_kind_check";
--> statement-breakpoint

ALTER TABLE "diner_service_requests" ADD COLUMN "closed_reason" text;
--> statement-breakpoint

-- The call that asked for the bill is still a table waiting for it: it becomes the table's open bill request. At most one call per table is open, so the new unique index cannot clash.
UPDATE "diner_service_requests" SET "kind" = 'bill_request', "reason" = NULL WHERE "kind" = 'call_staff' AND "reason" = 'bill_out' AND "status" = 'open';
--> statement-breakpoint
UPDATE "diner_service_requests" SET "reason" = NULL WHERE "reason" = 'bill_out';
--> statement-breakpoint

ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_kind_check" CHECK ("kind" IN ('call_staff', 'griller', 'bill_request'));
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_status_check" CHECK ("status" IN ('open', 'acknowledged', 'confirmed', 'declined', 'cancelled', 'paid', 'closed'));
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_reason_check" CHECK ("reason" IS NULL OR ("kind" = 'call_staff' AND "reason" IN ('water', 'utensils', 'other')));
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_kind_status_check" CHECK (
	("kind" = 'call_staff' AND "status" IN ('open', 'acknowledged'))
	OR ("kind" = 'griller' AND "status" IN ('open', 'confirmed', 'declined'))
	OR ("kind" = 'bill_request' AND "status" IN ('open', 'cancelled', 'paid', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "diner_service_requests" ADD CONSTRAINT "diner_service_requests_decision_shape_check" CHECK (
	("status" = 'open' AND "handled_at" IS NULL AND "handled_by" IS NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL AND "closed_reason" IS NULL)
	OR ("status" = 'acknowledged' AND "handled_at" IS NOT NULL AND "handled_by" IS NOT NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL AND "closed_reason" IS NULL)
	OR ("status" = 'confirmed' AND "handled_at" IS NOT NULL AND "handled_by" IS NOT NULL AND "decline_reason" IS NULL AND "charge_id" IS NOT NULL AND "closed_reason" IS NULL)
	OR ("status" = 'declined' AND "handled_at" IS NOT NULL AND "handled_by" IS NOT NULL AND "decline_reason" IS NOT NULL AND "charge_id" IS NULL AND "closed_reason" IS NULL)
	OR ("status" = 'cancelled' AND "handled_at" IS NOT NULL AND "handled_by" IS NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL AND "closed_reason" IS NULL)
	OR ("status" = 'paid' AND "handled_at" IS NOT NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL AND "closed_reason" IS NULL)
	OR ("status" = 'closed' AND "handled_at" IS NOT NULL AND "decline_reason" IS NULL AND "charge_id" IS NULL AND "closed_reason" IS NOT NULL)
);
--> statement-breakpoint

CREATE UNIQUE INDEX "diner_service_requests_one_open_bill_key" ON "diner_service_requests" ("session_id") WHERE "kind" = 'bill_request' AND "status" = 'open';
--> statement-breakpoint

GRANT UPDATE ("closed_reason") ON "diner_service_requests" TO "shareat_app";
--> statement-breakpoint

-- The diner takes its own table's open bill request back. Columns: status and handled_at only. The policy: the row is a bill request, open, of the diner's own live table, and the new state is cancelled.
GRANT UPDATE ("status", "handled_at") ON "diner_service_requests" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "diner_service_requests_own_cancel" ON "diner_service_requests" AS RESTRICTIVE FOR UPDATE TO "shareat_diner"
	USING ("kind" = 'bill_request' AND "status" = 'open' AND "session_id" IN (SELECT dp."session_id" FROM "diner_participants" dp WHERE dp."id"::text = current_setting('app.diner_participant', true) AND dp."revoked_at" IS NULL))
	WITH CHECK ("kind" = 'bill_request' AND "status" = 'cancelled' AND "session_id" IN (SELECT dp."session_id" FROM "diner_participants" dp WHERE dp."id"::text = current_setting('app.diner_participant', true) AND dp."revoked_at" IS NULL));
--> statement-breakpoint

-- A cancel must reach the POS screens (they poll pos_stores.state_version): the same definer function the insert uses.
CREATE TRIGGER "diner_service_requests_bump_state_cancel_trg" AFTER UPDATE OF "status" ON "diner_service_requests" FOR EACH ROW WHEN (NEW."kind" = 'bill_request' AND NEW."status" = 'cancelled') EXECUTE FUNCTION "diner_service_requests_bump_state"();
--> statement-breakpoint

-- The audit trail: the diner role may append the two bill-request rows (same pinned shape as loyalty.*: source customer, this transaction's clock, category customer, normal, severity 5, r10y, no person) and read back its own.
DROP POLICY "audit_log_diner_insert" ON "audit_log";
--> statement-breakpoint
CREATE POLICY "audit_log_diner_insert" ON "audit_log" AS RESTRICTIVE FOR INSERT TO "shareat_diner" WITH CHECK (
	"source" = 'customer' AND "recorded_at" = now() AND "occurred_at" = now()
	AND "action" IN ('loyalty.member_signed_up', 'loyalty.member_password_changed', 'loyalty.card_linked', 'loyalty.code_created', 'loyalty.code_cancelled', 'diner_bill_request.requested', 'diner_bill_request.cancelled')
	AND "category" = CASE "action" WHEN 'loyalty.member_password_changed' THEN 'security' ELSE 'customer' END
	AND "sensitivity" = CASE "action" WHEN 'loyalty.card_linked' THEN 'low' ELSE 'normal' END
	AND "severity" = CASE "action" WHEN 'loyalty.card_linked' THEN 6 ELSE 5 END
	AND "retention_class" = 'r10y'
	AND ("actor_person_id" IS NULL OR "actor_person_id" = (SELECT m."person_id" FROM "loyalty_members" m WHERE m."id" = loyalty_diner_member()))
);
--> statement-breakpoint
DROP POLICY "audit_log_diner_own_tx" ON "audit_log";
--> statement-breakpoint
CREATE POLICY "audit_log_diner_own_tx" ON "audit_log" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("source" = 'customer' AND ("action" LIKE 'loyalty.%' OR "action" LIKE 'diner_bill_request.%') AND "recorded_at" = now());
