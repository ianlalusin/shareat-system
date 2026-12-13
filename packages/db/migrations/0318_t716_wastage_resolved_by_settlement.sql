-- 0318 - T-716: a platform-paid wastage is resolved ONLY by the channel settlement. Hand-authored per ADR-012 s5.
-- Journal idx 318; `when` = 0317's (1813462307084) + 1 x 86400000 = 1813548707084.
--
-- WHY. Ian, 13 Dec 2026, after a manager marked a Foodpanda wastage "paid by platform" by hand: "manager must not be able to do it it must be
-- automatically marked as paid from channel settlement". `platform_paid` is now set by the approve of a settlement day whose payout file carries the
-- platform's compensation (domain wastage/settlement-resolve.ts), never by a person. A wastage `platform_paid` BEFORE this rule was set by a person and
-- may already carry a settlement_id (the old "Mark paid" button wrote it), so settlement_id cannot tell the two apart.
--
-- WHAT IT ADDS
--   order_wastages.resolved_by_settlement   true = the settlement approve resolved this row (and a void of that settlement reopens it); false = a person
--                                           (every row that exists today, platform_paid or not). NOT NULL DEFAULT false: no backfill, nothing rewritten.
-- GRANTS: none needed; order_wastages predates 0169 and holds the table-wide UPDATE the app already uses.
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with a constant default is metadata-only on PostgreSQL 11+.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "order_wastages" ADD COLUMN "resolved_by_settlement" boolean DEFAULT false NOT NULL;
