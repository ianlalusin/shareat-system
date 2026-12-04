-- 0310 - T-676: several Cashier tablets per store, and a per-store limit on how many may be signed in at once. Spec: C:\shareat\676-spec.md ("BOSS rulings, 4 Dec"); hand-authored per ADR-012 s5.
-- Journal idx 310, `when` = 0309's (1812771107084) + 86400000 = 1812857507084 (the grid).
--
-- WHY. Ian, 4 Dec 2026: "multiple tablet to be set up (tablet 1 2 and 3 all cashier) but signing in them all at once is blocked; a new sign-in logs out the other sign-ins"
-- and "or add a switch to tablet settings how many concurrent sessions is allowed, default 1".
--
-- 1. pos_tablet_pairings_live_store_unique (0212, ONE live pairing per store) is dropped and replaced by one that keeps NAMES unique per store: (store_id, lower(label)) WHERE revoked_at IS NULL.
--    Two live tablets of a store cannot both be called "Tablet 1" (the page retypes the name to un-pair or replace, so a duplicate would be ambiguous); a revoked row frees its name.
--    The label is stored trimmed and with single spaces (pairPosTablet / renameStoreTablet), so lower() is the whole fold the database needs.
-- 2. pos_stores.max_cashier_sessions integer NOT NULL DEFAULT 1 CHECK 1..10: how many cashier tablets of the store may be signed in at once. Default 1 = today's behaviour for every store.
--    pos_stores has a COLUMN-level UPDATE (0238, 0304): it gains this one column.
-- 3. pos_terminal_links_active_store_unique (0202) is NOT touched: it belongs to the OLD tablet-link flow (T-424) and is written only by packages/domain/src/pos/terminal-link.ts, which is
--    not the cashier-tablet set-up path (that writes pos_terminals.pairing_id). See the T-676 report.
-- No new table: the RLS registry and the cutover classification are untouched.
-- LOCK BUDGET. lock_timeout 5s first; the pairing table holds a handful of rows per store; the new index builds in milliseconds. The old index is dropped first, so there is never a moment with no name rule guarding a non-empty set of live rows beyond this one transaction.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DROP INDEX "pos_tablet_pairings_live_store_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX "pos_tablet_pairings_live_store_label_unique" ON "pos_tablet_pairings" ("store_id", lower("label")) WHERE "revoked_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD COLUMN "max_cashier_sessions" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD CONSTRAINT "pos_stores_max_cashier_sessions_check" CHECK ("max_cashier_sessions" BETWEEN 1 AND 10);
--> statement-breakpoint
GRANT UPDATE ("max_cashier_sessions") ON "pos_stores" TO "shareat_app";
