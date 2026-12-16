-- 0336 - T-735 S1: the nightly "what changed in v1" check for replayed days. Spec: docs/tasks/735-v1-nightly-drift-check.md. Hand-authored per ADR-012 s5.
-- Journal idx 336; `when` = 0334's (1814931107084) + 2 x 86400000 = 1815103907084. 0335 is held for loyalty; the orchestrator renumbers at merge.
--
-- WHAT IT ADDS
--   v1_drift   one row per finding the nightly check makes: a v1 record (kind + v1 path) that was ADDED since the last check, EDITED since the replay copied it, or DELETED after
--              it was copied. The check only reads v1 and the replay links and writes these rows; it lands, voids and posts nothing. A finding clears itself (cleared_at, no
--              cleared_by) when a later check finds v1 and the link agree again; a person may dismiss a DELETED finding with a reason (cleared_by + clear_reason). A person never
--              dismisses an added or edited one (CHECK below): those clear only by re-running the replay.
--   scheduler_runs_job_check  restates the WHOLE list of 0320 and ADDS 'replay_drift_check' (the nightly job; migration + schema/scheduler.ts list + SCHEDULER_JOBS together).
--   Two starting rows in business_rule_values per organisation: replay.drift_window_days = 42 and replay.drift_check_enabled = 0 (OFF; Ian or an admin turns it on after S0).
-- GRANTS: shareat_app SELECT, INSERT, and UPDATE of the status columns only; no DELETE. RLS same-org, FORCED. Composite same-org FKs from birth (store, dismissing person).
-- LOCK BUDGET: lock_timeout 5s first; one new, empty table; the scheduler_runs CHECK is re-added NOT VALID then VALIDATEd (a scan of a small table); two INSERT ... SELECT over organizations.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "v1_drift" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"v1_path" text NOT NULL,
	"business_date" date NOT NULL,
	"change" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone,
	"cleared_by" uuid,
	"clear_reason" text,
	CONSTRAINT "v1_drift_change_check" CHECK ("change" IN ('added', 'edited', 'deleted')),
	CONSTRAINT "v1_drift_v1_path_not_blank_check" CHECK (btrim("v1_path") <> ''),
	CONSTRAINT "v1_drift_cleared_shape_check" CHECK (
		("cleared_at" IS NULL AND "cleared_by" IS NULL AND "clear_reason" IS NULL)
		OR ("cleared_at" IS NOT NULL AND "clear_reason" IS NOT NULL AND btrim("clear_reason") <> '')),
	CONSTRAINT "v1_drift_dismiss_deleted_only_check" CHECK ("cleared_by" IS NULL OR "change" = 'deleted'),
	CONSTRAINT "v1_drift_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_drift_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_drift_cleared_by_persons_id_fk" FOREIGN KEY ("cleared_by") REFERENCES "persons" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_drift_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "v1_drift_cleared_by_same_org_fk" FOREIGN KEY ("org_id", "cleared_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "v1_drift_open_org_kind_path_key" ON "v1_drift" ("org_id", "kind", "v1_path") WHERE "cleared_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "v1_drift_org_store_date_idx" ON "v1_drift" ("org_id", "store_id", "business_date");
--> statement-breakpoint
ALTER TABLE "v1_drift" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "v1_drift" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "v1_drift_org_isolation" ON "v1_drift" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "v1_drift" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("business_date", "change", "last_seen_at", "cleared_at", "cleared_by", "clear_reason") ON "v1_drift" TO "shareat_app";
--> statement-breakpoint
ALTER TABLE "scheduler_runs" DROP CONSTRAINT "scheduler_runs_job_check";
--> statement-breakpoint
ALTER TABLE "scheduler_runs" ADD CONSTRAINT "scheduler_runs_job_check"
	CHECK ("job" IN ('depreciation', 'amortisation', 'attendance_sweep', 'mirror_publish', 'inbox_relay',
	                 'order_wastage_backstop', 'finding_observation', 'budget_reissue', 'recurring_expenses',
	                 'orphan_file_sweep', 'fiscal_period_seed', 'usage_auto_post', 'pos_day_import', 'pos_receipt_bridge', 'inter_entity_reconcile',
	                 'sold_out_day_start', 'daily_review', 'replay_drift_check')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "scheduler_runs" VALIDATE CONSTRAINT "scheduler_runs_job_check";
--> statement-breakpoint
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'replay.drift_window_days', 42::numeric, DATE '2000-01-01', NULL, 'Starting value'
FROM "organizations" o;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'replay.drift_check_enabled', 0::numeric, DATE '2000-01-01', NULL, 'Starting value'
FROM "organizations" o;
--> statement-breakpoint
SET LOCAL row_security = on;
--> statement-breakpoint
RESET lock_timeout;
