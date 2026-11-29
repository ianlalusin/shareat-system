-- 0297 - T-654 S2: "Sold out today" on the POS. docs/tasks/654-social-inbox-and-sold-out.md; hand-authored per ADR-012 s5.
-- Journal idx 297: renumbered from 0294 (production already had 0295 applied; a lower `when` would be skipped). "when" = 0296's 1811647907084 + 86400000 = 1811734307084. 0296 is T-654 S1's (the Messenger inbox).
--
-- WHAT IT ADDS
--   menu_sold_out   one row = at this store, this menu item (variant NULL) or one size of it is sold out for ONE business day (`business_date`). It never needs clearing at day end:
--                   tomorrow is a new business date with no row. `cleared_at` / `cleared_by_person_id` (set together, by CHECK) record "Available again" pressed during the day.
--                   PARTIAL UNIQUE INDEX: one ACTIVE (cleared_at IS NULL) row per (store, item, size-or-whole, business_date), the whole item being variant NULL (COALESCE to the nil uuid).
--                   PURGE at cutover: pilot activity (a day's sold-out marks).
--
-- GRANTS (ADR-012 s5 4a): UPDATE (cleared_by_person_id, cleared_at) only; NO DELETE (a mark is a fact about a day). RLS ENABLE + FORCE and one org_isolation policy through app_current_org().
-- NO new capability: marking and clearing need `record_sale` at the store (the cashier word that already takes orders; managers hold it by role).
-- LOCK BUDGET: lock_timeout 5s first; one new table. Nothing existing is altered. No seed, no backfill.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "menu_sold_out" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"variant_id" uuid,
	"business_date" date NOT NULL,
	"set_by_person_id" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_by_person_id" uuid,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "menu_sold_out_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "menu_sold_out_cleared_pair_check" CHECK (("cleared_at" IS NULL) = ("cleared_by_person_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_variant_id_menu_item_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "menu_item_variants" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_set_by_person_id_persons_id_fk" FOREIGN KEY ("set_by_person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_cleared_by_person_id_persons_id_fk" FOREIGN KEY ("cleared_by_person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_item_same_org_fk" FOREIGN KEY ("org_id", "menu_item_id") REFERENCES "menu_items" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_variant_same_org_fk" FOREIGN KEY ("org_id", "variant_id") REFERENCES "menu_item_variants" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_set_by_same_org_fk" FOREIGN KEY ("org_id", "set_by_person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ADD CONSTRAINT "menu_sold_out_cleared_by_same_org_fk" FOREIGN KEY ("org_id", "cleared_by_person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "menu_sold_out_store_date_idx" ON "menu_sold_out" ("store_id", "business_date");
--> statement-breakpoint
CREATE UNIQUE INDEX "menu_sold_out_active_unique" ON "menu_sold_out" ("store_id", "menu_item_id", COALESCE("variant_id", '00000000-0000-0000-0000-000000000000'::uuid), "business_date") WHERE "cleared_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "menu_sold_out" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "menu_sold_out_org_isolation" ON "menu_sold_out" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT UPDATE ("cleared_by_person_id", "cleared_at") ON "menu_sold_out" TO "shareat_app";
