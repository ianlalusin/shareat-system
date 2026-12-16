-- 0339 - T-737 S1: trigram indexes for the menu duplicate check and the /items code search.
-- Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 3, 5). Hand-authored per ADR-012 s5.
-- Journal idx 339; `when` = 0338's 1815276707084 + 1 day = 1815363107084 (0337 and 0338 are taken by other lanes).
--
-- WHY. menu.similarMenuItems and the /items search filtered on similarity(...) / lower(...) expressions no index served. They now use the
-- pg_trgm `%` operator (default threshold 0.3, rechecked against the real floor) and lower(col) LIKE '%word%'. items_name_trgm_idx (0050)
-- already serves the items name and the items duplicate checks; the two below do not exist yet.
--
-- WHAT IT ADDS (no table, no data change). Each serves one query:
--   X1 menu_items_name_trgm_idx   GIN (lower(name) gin_trgm_ops)   menu.similarMenuItems:  lower(name) % lower($name)
--   X2 items_code_trgm_idx        GIN (lower(code) gin_trgm_ops)   /items search:          lower(code) LIKE '%word%'
-- X2 is needed because the items search is one OR of name / code / barcode: a single unindexed branch turns the whole OR into a scan.
-- The barcode branch needs no new index: the planner serves it from the partial unique index items_org_barcode_key (0325), which holds only
-- the items that have a barcode.
--
-- ⚠️ READ THIS BEFORE RELYING ON THEM. Under row-level security the planner refuses an index condition built from a function that is not
-- LEAKPROOF (lower, textlike, similarity_op are not), so the app role (shareat_app) reads the org's slice via the org_id index and filters,
-- and these GIN indexes serve superuser / owner reads only. Marking those three functions LEAKPROOF makes the app role use them
-- (packages/db/tests/integration/t737-s1-list-search.test.ts proves both halves). That is a security decision, not made here.
--
-- NO new table, so no classification or RLS registry entry (0272 is the precedent).
--
-- LOCK BUDGET. The migrator applies every pending migration in ONE transaction, so CREATE INDEX CONCURRENTLY cannot run (same choice as 0272).
-- A plain CREATE INDEX takes a SHARE lock: reads go on, writes wait until commit. items and menu_items are catalogue tables (thousands
-- of rows, built in well under a second). SET LOCAL lock_timeout first so a busy table fails the deploy instead of queueing every
-- writer behind it; a failed deploy is re-run, never edited.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX "menu_items_name_trgm_idx" ON "menu_items" USING gin (lower("name") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "items_code_trgm_idx" ON "items" USING gin (lower("code") gin_trgm_ops);
