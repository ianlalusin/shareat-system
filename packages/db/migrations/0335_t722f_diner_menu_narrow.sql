-- 0335 - T-722 follow-up (LOW audit finding of PR #521): narrow what the diner role reads of the menu. Hand-authored per ADR-012 s5. Does NOT edit 0328.
-- Journal idx 335 (0330 is the entry before it; 0331-0334 are other lanes' blocks); `when` = 0330's (1814585507084) + 5 x 86400000 = 1815017507084 (the journal guard needs one day per index skipped).
--
-- WHAT IT CHANGES
--   1. COLUMN-LEVEL SELECT. 0328 gave shareat_diner whole-table SELECT on ten menu tables. Eight of them are now column-level, naming only what the diner menu reads (the projection's MenuSnapshot):
--        menu_categories, menu_items, menu_item_variants, menu_option_groups, menu_option_values, menu_option_group_links, menu_option_link_values, menu_package_refills, kitchen_stations, kitchen_routes.
--      Withheld: created_by (the uuid of the staff person who made the row), created_at, updated_at, menu_option_groups.role, kitchen_routes.station_status. (This schema holds no cost or supplier column on
--      any of these tables; cost and suppliers live in the inventory tables, which the role has never had.) The shared loader reads them through menuRepo.catalogOfOrgForDiner and
--      kitchenRepo.listStationsForMenu / listRoutesForMenu, which name those columns.
--      Kept at table level, on purpose: menu_offers and menu_option_offers (the in-force functions menu_offer_in_force / menu_option_offer_in_force are SECURITY INVOKER and RETURN SETOF the table, so
--      the caller must read the whole row; the row holds prices and the creator's uuid, nothing else) and menu_daypart_versions (no person column at all).
--   2. RESTRICTIVE RLS, ONE STORE. Every store-keyed menu table the role reads gets a RESTRICTIVE SELECT policy for shareat_diner: store_id = the store bound for this transaction
--      (set_config('app.diner_store'), done by dinerJoinRepo.bindStore inside checkDinerParticipant, from the verified table's own store). Unbound = no row (fail closed). Tables: menu_offers,
--      menu_option_offers, menu_daypart_versions, kitchen_stations, kitchen_routes, menu_sold_out, pos_day_closes. The catalogue tables above carry no store (the menu is one per organisation; a
--      store offers an item by an OFFER row), so they stay org-scoped by their existing policy.
--   3. The package view diner_session_package now also filters by the bound store (same columns; CREATE OR REPLACE).
-- GRANTS to shareat_diner after this migration: pinned by packages/db/tests/integration/t722-diner-menu-grants.test.ts and t722f-diner-menu-narrow.test.ts. Nothing is added; ten table-level grants become column-level.
-- LOCK BUDGET: lock_timeout 5s first; REVOKE / GRANT / CREATE POLICY are catalogue updates, one view replaced. Nothing is rewritten or scanned.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

REVOKE SELECT ON "menu_categories", "menu_items", "menu_item_variants", "menu_option_groups", "menu_option_values", "menu_option_group_links", "menu_option_link_values", "menu_package_refills", "kitchen_stations", "kitchen_routes" FROM "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "name", "parent_id", "sort_order", "status") ON "menu_categories" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "category_id", "name", "description", "item_type", "sold_a_la_carte", "sold_in_package_session", "diner_orderable", "sort_order", "status", "refill_is_side") ON "menu_items" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "menu_item_id", "label", "is_default", "sort_order", "status") ON "menu_item_variants" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "name", "selection_mode", "min_selections", "max_selections", "status") ON "menu_option_groups" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "option_group_id", "name", "sort_order", "status") ON "menu_option_values" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "option_group_id", "menu_item_id", "variant_id", "sort_order", "status", "min_selections", "max_selections") ON "menu_option_group_links" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("org_id", "link_id", "option_group_id", "option_value_id") ON "menu_option_link_values" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "package_variant_id", "refill_item_id", "status") ON "menu_package_refills" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "name", "sort_order", "sla_minutes", "print_on_outage", "status") ON "kitchen_stations" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "menu_item_id", "station_id") ON "kitchen_routes" TO "shareat_diner";
--> statement-breakpoint

CREATE POLICY "menu_offers_diner_own_store" ON "menu_offers" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint
CREATE POLICY "menu_option_offers_diner_own_store" ON "menu_option_offers" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint
CREATE POLICY "menu_daypart_versions_diner_own_store" ON "menu_daypart_versions" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint
CREATE POLICY "kitchen_stations_diner_own_store" ON "kitchen_stations" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint
CREATE POLICY "kitchen_routes_diner_own_store" ON "kitchen_routes" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint
CREATE POLICY "menu_sold_out_diner_own_store" ON "menu_sold_out" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint
CREATE POLICY "pos_day_closes_diner_own_store" ON "pos_day_closes" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("store_id"::text = current_setting('app.diner_store', true));
--> statement-breakpoint

CREATE OR REPLACE VIEW "diner_session_package" AS
	SELECT DISTINCT l."org_id", l."store_id", l."session_id", l."menu_item_variant_id" AS "variant_id"
	  FROM "table_session_lines" l
	 WHERE l."kind" = 'package' AND l."kitchen_status" <> 'cancelled' AND l."menu_item_variant_id" IS NOT NULL AND l."org_id" = app_current_org() AND l."store_id"::text = current_setting('app.diner_store', true);
