-- 0306 - T-670 S1: a refill item can be marked a SIDE (rice, cheese, ...). Spec: T-670 (C:\shareat\670-spec.md); hand-authored per ADR-012 s5.
-- Journal idx 306, `when` 1812598307084 (0303-0305 belong to other lanes).
--
-- WHY. Ian, 1 Dec 2026: "see how v1 sends refill refills are always 1 per order take out the qty" and "Meats 1, sides keep a quantity".
-- A meat refill is always qty 1; a side (v1 "other refills") keeps a quantity. v2 had no way to tell the two apart on an item.
--
-- WHAT IT DOES. menu_items + refill_is_side boolean NOT NULL DEFAULT false (every existing item stays a meat / not a side). Only meaningful for
-- item_type = 'refill'; the CHECK refuses the flag on any other type so a package or a la carte item can never carry it.
-- LOCK BUDGET: lock_timeout 5s; ADD COLUMN with a constant default is metadata-only on PG 11+; the CHECK validates a table of a few hundred rows.
-- No new table: RLS registry and cutover classification unchanged. menu_items already has a table-level UPDATE grant.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "menu_items" ADD COLUMN "refill_is_side" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_refill_side_check" CHECK ("item_type" = 'refill' OR NOT "refill_is_side");
