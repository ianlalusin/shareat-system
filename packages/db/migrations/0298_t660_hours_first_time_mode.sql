-- 0298 - T-660: store_attendance_config.time_mode gains a third value (+ the 30 Nov amendment below: short-day threshold, decision and short minutes), 'hours_first'. Spec: T-660; hand-authored per ADR-012 s5.
-- Journal idx 298, `when` = 0295's (1811561507084) + 3 x 86400000 = 1811820707084 (one day per index on the grid; 0296 and 0297 belong to other lanes).
--
-- WHY. Ian, 29 Nov 2026: "instead of app expecting a fix time for sign in and out it will auto adjust ... the only settings needed is how
-- many hours to be half day and how many hours to be whole day". In hours_first the store's start-hour grid stops judging anyone and the
-- shift is read back from the clock-out. BOSS ruling: a NEW value; 'open' and 'fixed' keep their meaning and are NOT reused or redefined.
--
-- WHAT IT DOES. Drops and re-adds store_attendance_config_time_mode_check as time_mode in ('open','fixed','hours_first'). The column default
-- stays 'open', so nothing changes on deploy and no row is rewritten. Effective-dated like the rest of the config: a new config row carries
-- the mode, so days before its effective date are never re-judged.
-- No new table: the RLS registry and the cutover classification are untouched. No grant change.
-- LOCK BUDGET. lock_timeout 5s first; DROP + ADD CHECK on a table of a handful of rows (the validation scan is trivial).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "store_attendance_config" DROP CONSTRAINT "store_attendance_config_time_mode_check";
--> statement-breakpoint
ALTER TABLE "store_attendance_config" ADD CONSTRAINT "store_attendance_config_time_mode_check" CHECK ("time_mode" in ('open','fixed','hours_first'));
--> statement-breakpoint

-- ---- T-660 amendment (Ian, 30 Nov 2026): short whole-day pay -----------------------------------------------------------------------------------------------------
-- "sometimes we approve early out ... put a configurable threshold like if store set 30 mins as threshold short hour of 30 mins would need manual confirmation if to deduct or not".
-- short <= the store's threshold -> a manager decides 'deduct' or 'approved' (pay full). short > threshold -> deducted automatically. Only minutes not worked are ever deducted (Art. 88).
--   store_attendance_config  short_confirm_threshold_minutes (default 30, 0..240). Effective-dated with the rest of the row, so a change never re-judges an earlier day.
--   attendance_days          short_minutes (derived on every recompute: whole-day hours minus worked), short_decision (the manager's live decision, derived from the adjustment: null / 'deduct' / 'approved')
--   attendance_adjustments   a new kind `short_decision` and its payload column `short_decision`; superseding and audited like every other kind
-- Every new column is nullable or has a constant default; every new CHECK is true of a row whose new columns are null / zero. Nothing existing is read, moved or deleted.
ALTER TABLE "store_attendance_config" ADD COLUMN "short_confirm_threshold_minutes" integer NOT NULL DEFAULT 30;
--> statement-breakpoint
ALTER TABLE "store_attendance_config" ADD CONSTRAINT "store_attendance_config_short_confirm_threshold_check"
	CHECK ("short_confirm_threshold_minutes" >= 0 AND "short_confirm_threshold_minutes" <= 240);
--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "short_minutes" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "short_decision" text;
--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_short_check"
	CHECK ("short_minutes" >= 0 AND ("short_decision" IS NULL OR "short_decision" IN ('deduct','approved')));
--> statement-breakpoint
ALTER TABLE "attendance_adjustments" ADD COLUMN "short_decision" text;
--> statement-breakpoint
ALTER TABLE "attendance_adjustments" DROP CONSTRAINT "attendance_adjustments_kind_check";
--> statement-breakpoint
ALTER TABLE "attendance_adjustments" ADD CONSTRAINT "attendance_adjustments_kind_check"
	CHECK ("kind" in ('start_anchor', 'early_out_approved', 'half_day_override', 'verify', 'void', 'overtime_approved', 'worked_as', 'short_decision'));
--> statement-breakpoint
ALTER TABLE "attendance_adjustments" DROP CONSTRAINT "attendance_adjustments_payload_shape_check";
--> statement-breakpoint
ALTER TABLE "attendance_adjustments" ADD CONSTRAINT "attendance_adjustments_payload_shape_check" CHECK (
  ("kind" = 'start_anchor' AND "chosen_anchor_minute" IS NOT NULL
     AND "effective_out_minute" IS NULL AND "is_half_day" IS NULL AND "approved_ot_minutes" IS NULL AND "worked_as" IS NULL AND "short_decision" IS NULL)
  OR ("kind" = 'early_out_approved' AND "effective_out_minute" IS NOT NULL
     AND "chosen_anchor_minute" IS NULL AND "is_half_day" IS NULL AND "approved_ot_minutes" IS NULL AND "worked_as" IS NULL AND "short_decision" IS NULL)
  OR ("kind" = 'half_day_override' AND "is_half_day" IN ('true','false')
     AND "chosen_anchor_minute" IS NULL AND "effective_out_minute" IS NULL AND "approved_ot_minutes" IS NULL AND "worked_as" IS NULL AND "short_decision" IS NULL)
  OR ("kind" = 'overtime_approved' AND "approved_ot_minutes" IS NOT NULL AND "approved_ot_minutes" >= 0
     AND "chosen_anchor_minute" IS NULL AND "effective_out_minute" IS NULL AND "is_half_day" IS NULL AND "worked_as" IS NULL AND "short_decision" IS NULL)
  OR ("kind" = 'worked_as' AND "worked_as" IN ('regular','slicer')
     AND "chosen_anchor_minute" IS NULL AND "effective_out_minute" IS NULL AND "is_half_day" IS NULL AND "approved_ot_minutes" IS NULL AND "short_decision" IS NULL)
  OR ("kind" = 'short_decision' AND "short_decision" IN ('deduct','approved')
     AND "chosen_anchor_minute" IS NULL AND "effective_out_minute" IS NULL AND "is_half_day" IS NULL AND "approved_ot_minutes" IS NULL AND "worked_as" IS NULL)
  OR ("kind" IN ('verify','void') AND "chosen_anchor_minute" IS NULL
     AND "effective_out_minute" IS NULL AND "is_half_day" IS NULL AND "approved_ot_minutes" IS NULL AND "worked_as" IS NULL AND "short_decision" IS NULL)
);
