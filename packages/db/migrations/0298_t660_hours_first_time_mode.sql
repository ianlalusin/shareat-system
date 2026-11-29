-- 0298 - T-660: store_attendance_config.time_mode gains a third value, 'hours_first'. Spec: T-660; hand-authored per ADR-012 s5.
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
