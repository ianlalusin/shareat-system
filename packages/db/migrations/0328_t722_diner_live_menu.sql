-- 0328 - T-722 (diner app slice C2): the live menu on a diner's phone, with photos. Spec: docs/tasks/722-diner-live-menu.md. Hand-authored per ADR-012 s5.
-- Journal idx 328 (0326 is the entry before it); `when` = 0326's (1814239907084) + 2 x 86400000 = 1814412707084.
--
-- WHAT IT ADDS
--   menu_item_photos         one optional photo per menu item (a pointer to a stored file; the bytes stay in the file broker). The diner role reads item_id and updated_at only.
--   stored_files purpose     'menu_item_photo' (the 0299 pattern: DROP, ADD NOT VALID, VALIDATE). The diner role gets NOTHING on stored_files (it holds staff face photos, T-659).
--   diner_session_package    a VIEW of the package variant a table was sold (org, store, session, variant), so the diner role decides a table's refills without ever reading table_session_lines.
-- GRANTS to shareat_diner (pinned exactly by packages/db/tests/integration/t721-diner-role.test.ts and t722-diner-menu-grants.test.ts; SELECT only, no write of any kind):
--   the menu catalogue the store-menu projection reads (the one source POS uses, ruling 1): menu_categories, menu_items, menu_item_variants, menu_option_groups, menu_option_values,
--     menu_option_group_links, menu_option_link_values, menu_package_refills, menu_offers, menu_option_offers, menu_daypart_versions, kitchen_stations, kitchen_routes   (table level: the
--     shared loader selects whole rows; these tables hold the menu, its prices and its kitchen stations, nothing about a person except the uuid of who created a row)
--   menu_sold_out            SELECT (id, org_id, store_id, menu_item_id, variant_id, business_date, cleared_at)     -- not who marked it, not why
--   menu_item_photos         SELECT (id, org_id, item_id, updated_at)                                              -- not the file, not who uploaded it
--   stores                   SELECT (timezone) added to T-721's (id, org_id, code, name)                             -- a daypart window is wall clock in the store's zone
--   pos_day_closes           SELECT (org_id, store_id, business_date)                                               -- "sold out today" is judged by the SAME business day the POS uses (businessDateOf)
--   diner_session_package    SELECT
--   business_rule_values     the restrictive policy brv_diner_customer_only is widened by ONE key, pos.business_day_start_hour (the other half of the business day). Every other row stays unreadable.
-- Nothing else: no stored_files, no table_session_lines, no persons, no audit log, no write, no function grant (the two in-force functions are SECURITY INVOKER and executable by PUBLIC already).
-- GRANTS to shareat_app on menu_item_photos: SELECT, INSERT, DELETE and UPDATE (stored_file_id, updated_by, updated_at) (removing a photo is a real removal; the audit row keeps the history).
-- RLS: menu_item_photos org_id = app_current_org(), ENABLE + FORCE. Composite same-org FKs from birth (item, file, person).
-- LOCK BUDGET: lock_timeout 5s first; one new empty table, a CHECK swapped with the NOT VALID / VALIDATE pattern on stored_files (the validate scans stored_files, a small table, under a SHARE UPDATE EXCLUSIVE lock), one view, a policy swap, GRANTs.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "menu_item_photos" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"stored_file_id" uuid NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_item_photos_item_key" UNIQUE ("item_id"),
	CONSTRAINT "menu_item_photos_file_key" UNIQUE ("stored_file_id")
);
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_item_id_menu_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "menu_items" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_stored_file_id_stored_files_id_fk" FOREIGN KEY ("stored_file_id") REFERENCES "stored_files" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_updated_by_persons_id_fk" FOREIGN KEY ("updated_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_item_same_org_fk" FOREIGN KEY ("org_id", "item_id") REFERENCES "menu_items" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_file_same_org_fk" FOREIGN KEY ("org_id", "stored_file_id") REFERENCES "stored_files" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" ADD CONSTRAINT "menu_item_photos_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE "menu_item_photos" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "menu_item_photos" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "menu_item_photos_org_isolation" ON "menu_item_photos" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "menu_item_photos" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("stored_file_id", "updated_by", "updated_at") ON "menu_item_photos" TO "shareat_app";
--> statement-breakpoint

-- the photo's file purpose (13 current values: 0299's 11 + 'diner_banner' from 0324 + 'menu_item_photo')
ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_purpose_check" CHECK ("purpose" IN ('receipt_photo', 'ar_collection_proof', 'memo_document', 'wastage_dispute', 'onboarding_document', 'staff_photo', 'staff_signature', 'leave_document', 'channel_settlement_file', 'staff_deduction_agreement', 'punch_photo', 'diner_banner', 'menu_item_photo')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "stored_files" VALIDATE CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint

-- Which package a table was sold, and nothing else about its lines. A plain (owner) view: it filters by the transaction's own org, exactly as the lines' own policy does.
CREATE VIEW "diner_session_package" AS
	SELECT DISTINCT l."org_id", l."store_id", l."session_id", l."menu_item_variant_id" AS "variant_id"
	  FROM "table_session_lines" l
	 WHERE l."kind" = 'package' AND l."kitchen_status" <> 'cancelled' AND l."menu_item_variant_id" IS NOT NULL AND l."org_id" = app_current_org();
--> statement-breakpoint

GRANT SELECT ON "menu_categories", "menu_items", "menu_item_variants", "menu_option_groups", "menu_option_values", "menu_option_group_links", "menu_option_link_values", "menu_package_refills", "menu_offers", "menu_option_offers", "menu_daypart_versions", "kitchen_stations", "kitchen_routes" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "menu_item_id", "variant_id", "business_date", "cleared_at") ON "menu_sold_out" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "item_id", "updated_at") ON "menu_item_photos" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("timezone") ON "stores" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("org_id", "store_id", "business_date") ON "pos_day_closes" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ON "diner_session_package" TO "shareat_diner";
--> statement-breakpoint

-- T-721 limited the role to customer.* rows. The diner menu also needs the business-day start hour (the day a "sold out today" mark belongs to); nothing else is added.
DROP POLICY brv_diner_customer_only ON business_rule_values;
--> statement-breakpoint
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%' OR key = 'pos.business_day_start_hour');
