-- 0309 - T-673 S2: sold out BY ITSELF at zero stock. spec C:\shareat\673-spec.md (rules 5-7); hand-authored per ADR-012 s5.
-- Ian, 3 Dec 2026: "the inventory must link so it automatically becomes unavailable when no inventory".
--
-- WHAT IT ADDS
--   menu_sold_out.reason   'manual' (a person pressed "Sold out", every row so far) | 'auto_stock' (the system marked it because stock reached zero). NOT NULL DEFAULT 'manual', so every
--                          existing row and every existing writer stays manual with no change. The system clears ONLY 'auto_stock' rows; a manual row is never cleared by it.
--                          No column is needed for the system actor (the org's existing "usage system" person is set_by / cleared_by) or for rule 7's override time (a person's
--                          cleared_at on the auto row IS the override time).
--   scheduler_runs_job_check restates the WHOLE list of 0218 and ADDS 'sold_out_day_start' (the once-per-business-day-start sweep; migration + schema/scheduler.ts list + SCHEDULER_JOBS together).
-- Nothing else changes: no new table, no new grant (the UPDATE grant on cleared_* stands; reason is written at INSERT).
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with a constant default is metadata-only on PG 11+; the CHECKs are added NOT VALID then VALIDATEd (a scan of a tiny table).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD COLUMN "reason" text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_reason_check" CHECK ("reason" IN ('manual', 'auto_stock')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" VALIDATE CONSTRAINT "menu_sold_out_reason_check";
--> statement-breakpoint
ALTER TABLE "scheduler_runs" DROP CONSTRAINT "scheduler_runs_job_check";
--> statement-breakpoint
ALTER TABLE "scheduler_runs" ADD CONSTRAINT "scheduler_runs_job_check"
	CHECK ("job" IN ('depreciation', 'amortisation', 'attendance_sweep', 'mirror_publish', 'inbox_relay',
	                 'order_wastage_backstop', 'finding_observation', 'budget_reissue', 'recurring_expenses',
	                 'orphan_file_sweep', 'fiscal_period_seed', 'usage_auto_post', 'pos_day_import', 'pos_receipt_bridge', 'inter_entity_reconcile',
	                 'sold_out_day_start')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "scheduler_runs" VALIDATE CONSTRAINT "scheduler_runs_job_check";
