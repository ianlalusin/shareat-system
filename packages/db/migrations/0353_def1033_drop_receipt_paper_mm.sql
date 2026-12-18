-- 0353 - DEF-1033 step 2: drop pos_terminals.receipt_paper_mm and its CHECK. Hand-authored per ADR-012 s5.
-- Journal idx 353; `when` = 0352's (1816486307084) + 86400000 = 1816572707084.
--
-- WHY. Ian ruled on 14 Dec (docs/plans/wiring-audit-2026-12-14.md, finding 5): one source per printer, and the tablet's own printer setting wins.
-- Nothing has read this column since W-05. Expand/contract (AUDIT on #586): step 1 (#586) stopped declaring the column in the Drizzle schema; this is the contract step.
-- Dropping the column also drops its column-level UPDATE grant (0246).
-- LOCK BUDGET: lock_timeout 5s first; a catalog-only change on pos_terminals (a handful of rows).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_terminals" DROP CONSTRAINT IF EXISTS "pos_terminals_receipt_paper_mm_check";
--> statement-breakpoint
ALTER TABLE "pos_terminals" DROP COLUMN IF EXISTS "receipt_paper_mm";
--> statement-breakpoint
RESET lock_timeout;
