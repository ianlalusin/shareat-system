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
-- 3. sessions.superseded_by_session_id (nullable uuid, no FK, declared in NO_FK_REFERENCES (kind snapshot): sessions has no org_id, so a self-FK would be derived->derived and need a same-org trigger plus census pins; the new session is issued first, then the evicted ones end naming it, all in one transaction): set ONLY when a cashier sign-in on another tablet evicts this session over the store's limit
--    (CHECK: only with ended_reason 'superseded'). The "Signed in on Tablet X instead" line shows ONLY when this link exists, so a PIN reissue (endAllForPerson 'superseded') never shows it.
--    Smaller than a new ended_reason value: sessions_ended_reason_check is untouched. Both CHECKs are added NOT VALID then VALIDATEd (the 0309 convention).
-- 4. pos_terminal_links_active_store_unique (0202) is NOT touched: it belongs to the OLD tablet-link flow (T-424) and is written only by packages/domain/src/pos/terminal-link.ts, which is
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
ALTER TABLE "pos_stores" ADD CONSTRAINT "pos_stores_max_cashier_sessions_check" CHECK ("max_cashier_sessions" BETWEEN 1 AND 10) NOT VALID;
--> statement-breakpoint
ALTER TABLE "pos_stores" VALIDATE CONSTRAINT "pos_stores_max_cashier_sessions_check";
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "superseded_by_session_id" uuid;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_superseded_by_reason_check" CHECK ("superseded_by_session_id" IS NULL OR "ended_reason" = 'superseded') NOT VALID;
--> statement-breakpoint
ALTER TABLE "sessions" VALIDATE CONSTRAINT "sessions_superseded_by_reason_check";
--> statement-breakpoint
GRANT UPDATE ("max_cashier_sessions") ON "pos_stores" TO "shareat_app";
