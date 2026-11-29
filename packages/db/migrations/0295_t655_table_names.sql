-- 0295 - T-655: a table (pos_stands) gets an optional NAME ("Garden 1"). Spec: T-655 (C:\shareat\specs\655-table-names.md); hand-authored per ADR-012 s5.
-- Journal idx 295, `when` = 0292's (T-653, 1811302307084) + 3 x 86400000 = 1811561507084 (one day per index on the grid; 0293 and 0294 are reserved for T-654).
--
-- WHY. Ian, 28 Nov 2026: "where to set table numbers and name" -> a table has a number only (1-999). "yes spec table names".
--
-- WHAT IT ADDS.
--   pos_stands.name text NULL  CHECK (name IS NULL OR length(btrim(name)) BETWEEN 1 AND 20). NULL = no name, the tablet shows "Stand {number}" (today's behaviour), so nothing changes on deploy. No backfill.
--   A partial UNIQUE index on (store_id, lower(btrim(name))) WHERE name IS NOT NULL AND status = 'active': two ACTIVE tables at one store cannot share a name (any case, any padding);
--       a retired table's name is free again; the same name at another store is fine.
-- GRANTS (ADR-012 s5 4a). pos_stands had a COLUMN-level UPDATE ("status", "updated_at") (0238). It gains UPDATE ("name") and nothing else: number and store never change.
-- No new table: the RLS registry and the cutover classification are untouched (pos_stands is already in both).
-- LOCK BUDGET. lock_timeout 5s first; one nullable ADD COLUMN (metadata only), one CHECK and one unique index on a table of a few hundred rows (every NULL name is outside the index).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_stands" ADD COLUMN "name" text;
--> statement-breakpoint
ALTER TABLE "pos_stands" ADD CONSTRAINT "pos_stands_name_check" CHECK ("name" IS NULL OR length(btrim("name")) BETWEEN 1 AND 20);
--> statement-breakpoint
CREATE UNIQUE INDEX "pos_stands_store_active_name_key" ON "pos_stands" ("store_id", lower(btrim("name"))) WHERE "name" IS NOT NULL AND "status" = 'active';
--> statement-breakpoint
GRANT UPDATE ("name") ON "pos_stands" TO "shareat_app";
