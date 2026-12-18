-- 0351 - DEF-1033: drop pos_terminals.receipt_paper_mm and its CHECK. Hand-authored per ADR-012 s5.
-- Journal idx 351 (0350 is reserved by another open branch); `when` = 0349's (1816227107084) + 2 * 86400000 = 1816399907084.
--
-- WHY. Ian ruled on 14 Dec (docs/plans/wiring-audit-2026-12-14.md, finding 5): one source per printer, and the tablet's own printer setting wins.
-- Nothing has read this column since W-05. Dropping the column also drops its column-level UPDATE grant (0246).
-- LOCK BUDGET: lock_timeout 5s first; a catalog-only change on pos_terminals (a handful of rows).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_terminals" DROP CONSTRAINT IF EXISTS "pos_terminals_receipt_paper_mm_check";
--> statement-breakpoint
ALTER TABLE "pos_terminals" DROP COLUMN IF EXISTS "receipt_paper_mm";
--> statement-breakpoint
RESET lock_timeout;
