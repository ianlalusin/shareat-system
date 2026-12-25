-- 0365 - T-785 S3 (WO-24, bible row 620): a linked tablet or phone can be a stockroom phone. Hand-authored per ADR-012 s5.
-- Journal idx 365, `when` = 0364's (1817523107084) + 86400000 = 1817609507084.
--
-- Off for every tablet linked today: nothing about POS or Clock changes. The table's existing grants and RLS cover the column.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "pos_tablet_pairings" ADD COLUMN "stockroom_enabled" boolean DEFAULT false NOT NULL;
