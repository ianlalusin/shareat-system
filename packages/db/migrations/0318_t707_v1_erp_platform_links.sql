-- 0318 - T-707: pull the v1 ERP's typed Grab/Foodpanda daily totals with the POS day import. Hand-authored per ADR-012 s5.
-- Journal idx 318; `when` = 0317's (1813462307084) + 86400000 = 1813548707084.
--
-- WHAT IT ADDS
--   pos_v1_store_links.v1_erp_store_id   nullable: the v1 ERP's own store id (a different id from the POS store id), copied by an admin.
--   v1_erp_channel_links                 one row per "v1 ERP channel C of this store is this v2 store channel": the pull reads v1's
--                                        salesChannelBreakdown[C] and writes it as the v2 platform row of sales_channel_id.
-- WHY: Ian (13 Dec 2026): "grab and foodpanda sales goes to erpv1 how can that be copied too by same button?" - ruling: option A, the live ERP
--   reads the v1 ERP's Firestore read-only. Both are configuration: no money column, nothing posted.
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN (nullable, no default) on pos_v1_store_links is metadata only; one new, empty table; the partial unique index is built on a
--   column that is all NULL at that moment.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "pos_v1_store_links" ADD COLUMN "v1_erp_store_id" text;
--> statement-breakpoint
ALTER TABLE "pos_v1_store_links" ADD CONSTRAINT "pos_v1_store_links_v1_erp_store_id_not_blank_check" CHECK ("v1_erp_store_id" IS NULL OR btrim("v1_erp_store_id") <> '');
--> statement-breakpoint
CREATE UNIQUE INDEX "pos_v1_store_links_v1_erp_store_id_unique" ON "pos_v1_store_links" ("v1_erp_store_id") WHERE "v1_erp_store_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "v1_erp_channel_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"v1_channel_id" text NOT NULL,
	"sales_channel_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "v1_erp_channel_links_v1_channel_id_not_blank_check" CHECK (btrim("v1_channel_id") <> ''),
	CONSTRAINT "v1_erp_channel_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "v1_erp_channel_links_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "v1_erp_channel_links_sales_channel_id_same_org_fk" FOREIGN KEY ("org_id", "sales_channel_id") REFERENCES "sales_channels" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "v1_erp_channel_links_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "v1_erp_channel_links_store_v1_channel_unique" ON "v1_erp_channel_links" ("store_id", "v1_channel_id");
--> statement-breakpoint
CREATE INDEX "v1_erp_channel_links_org_idx" ON "v1_erp_channel_links" ("org_id");
--> statement-breakpoint
ALTER TABLE "v1_erp_channel_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "v1_erp_channel_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "v1_erp_channel_links_org_isolation" ON "v1_erp_channel_links" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "v1_erp_channel_links" TO "shareat_app";
