-- 0321 - T-724 (DEF-1031 / audit W-N4): "Last day on v1" per store. Hand-authored per ADR-012 s5.
-- Journal idx 321; `when` = 0320's (1813721507084) + 86400000 = 1813807907084.
--
-- WHAT IT ADDS
--   pos_v1_store_links.v1_last_day   date, nullable: the last business day this store's sales still live in the old POS / old ERP.
--                                    NULL = the store is still on v1, no end. A day AFTER it is neither copied from the old POS (the day-feed import)
--                                    nor sent to it (the v2 POS -> v1 bridge).
-- WHY: two constants fixed both ends at 2026-12-31 for every store. Ian (14 Dec 2026): Lipa moves ERP + POS + Customer to v2 in February 2027 (January is
--   replayed from v1), Malvar stays on v1 after that - so one global date is wrong. Existing rows: NULL (no end), the same as a store with no date set.
-- No FK, no new table, no RLS or classification change (an added column on a table that already has both). Existing GRANT UPDATE on the table covers it.
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN (nullable, no default) is metadata only.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "pos_v1_store_links" ADD COLUMN "v1_last_day" date;
