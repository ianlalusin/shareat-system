-- 0326 - T-730 S1: the Add-on switch is removed. Spec: docs/tasks/730-menu-category-quick-edit-and-no-addons.md (ruling 2). Hand-authored per ADR-012 s5.
-- Journal idx 326 (0325 is open PR #512); `when` = 0324's (1814067107084) + 2 x 86400000 = 1814239907084.
--
-- WHAT IT DOES
--   menu_items.sold_in_package_session is now DERIVED: true for an a la carte item (every active a la carte item can be ordered by an unli table, paid extra), false for a package or refill.
--   The column stays (POS, replay and reports read it); a later cleanup drops it once they read the type instead.
--   1. UPDATE sold_in_package_session = (item_type = 'a_la_carte') on every row (a handful of rows; the column is touched by no trigger - the guards fire on category_id, status, item_type only).
--   2. CHECK menu_items_unli_order_matches_type: the column equals (item_type = 'a_la_carte'), so a package or refill can never be true and an a la carte item can never be false.
--      Added NOT VALID then VALIDATEd (0299 pattern) so the lock is short.
-- GRANTS: none (no new table; shareat_app already UPDATEs menu_items). RLS: unchanged.
-- LOCK BUDGET: lock_timeout 5s first; one UPDATE of a few hundred rows, one CHECK add (metadata) and one validate scan (share-update-exclusive).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
UPDATE "menu_items" SET "sold_in_package_session" = ("item_type" = 'a_la_carte') WHERE "sold_in_package_session" IS DISTINCT FROM ("item_type" = 'a_la_carte');
--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_unli_order_matches_type" CHECK ("sold_in_package_session" = ("item_type" = 'a_la_carte')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "menu_items" VALIDATE CONSTRAINT "menu_items_unli_order_matches_type";
