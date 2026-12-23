-- 0362 - T-778 WO-3: per-store online ordering settings (`site_store_settings`) and live store view (`site_live_stores`).
-- Hand-authored per ADR-012 s5. Journal idx 362 (after 0361_checklists), `when` = 0361's (1817263907084) + 86400000 = 1817350307084.
-- WHAT IT ADDS
--   1. `site_store_settings`: one row per store (PK (org_id, store_id), UNIQUE (store_id)), carrying open_mode, opens_at/closes_at (closing may pass midnight; 24:00 refused),
--      pickup_on, delivery_on, delivery_fee, delivery_radius_km (null = no limit), min_order (null = no limit), prep_minutes, lat/lng, wallet_name/number,
--      contact_phone, service_note, updated_by/at. CHECKs: delivery_on needs a fee; a radius needs lat and lng; finite CHECKs on every numeric column.
--   2. ENABLE + FORCE RLS (`org_id = app_current_org()`); `shareat_app` SELECT/INSERT/column-UPDATE (no DELETE);
--      `shareat_site` SELECT without `updated_by`, bound by RESTRICTIVE one-store policy (`app.site_store`).
--   3. `site_live_stores` security_barrier view: active POS-live stores of `app_current_org()` with open/pickup/delivery facts and never wallet_name/number or updated_by.
-- LOCK BUDGET: lock_timeout 5s first; new table and view only.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "site_store_settings" (
	"org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
	"store_id" uuid NOT NULL REFERENCES "stores"("id") ON DELETE RESTRICT,
	"open_mode" text NOT NULL DEFAULT 'auto',
	"opens_at" time,
	"closes_at" time,
	"pickup_on" boolean NOT NULL DEFAULT true,
	"delivery_on" boolean NOT NULL DEFAULT false,
	"delivery_fee" numeric(14, 2),
	"delivery_radius_km" numeric(6, 2),
	"min_order" numeric(14, 2),
	"prep_minutes" integer NOT NULL DEFAULT 30,
	"lat" numeric(9, 6),
	"lng" numeric(9, 6),
	"wallet_name" text,
	"wallet_number" text,
	"contact_phone" text,
	"service_note" text,
	"updated_by" uuid REFERENCES "persons"("id") ON DELETE RESTRICT,
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	CONSTRAINT "site_store_settings_pkey" PRIMARY KEY ("org_id", "store_id"),
	CONSTRAINT "site_store_settings_store_id_unique" UNIQUE ("store_id"),
	CONSTRAINT "site_store_settings_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores"("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "site_store_settings_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons"("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "site_store_settings_open_mode_check" CHECK ("open_mode" IN ('auto', 'open', 'closed')),
	CONSTRAINT "site_store_settings_hours_pair_check" CHECK (("opens_at" IS NULL) = ("closes_at" IS NULL) AND ("opens_at" IS NULL OR "opens_at" <> "closes_at")),
	CONSTRAINT "site_store_settings_hours_range_check" CHECK ("opens_at" < '24:00'::time AND "closes_at" < '24:00'::time),
	CONSTRAINT "site_store_settings_delivery_fee_finite_check" CHECK ("delivery_fee" > '-Infinity'::numeric AND "delivery_fee" < 'Infinity'::numeric),
	CONSTRAINT "site_store_settings_delivery_fee_nonneg_check" CHECK ("delivery_fee" IS NULL OR "delivery_fee" >= 0),
	CONSTRAINT "site_store_settings_delivery_requires_fee_check" CHECK (NOT "delivery_on" OR "delivery_fee" IS NOT NULL),
	CONSTRAINT "site_store_settings_delivery_radius_km_finite_check" CHECK ("delivery_radius_km" > '-Infinity'::numeric AND "delivery_radius_km" < 'Infinity'::numeric),
	CONSTRAINT "site_store_settings_delivery_radius_km_pos_check" CHECK ("delivery_radius_km" IS NULL OR "delivery_radius_km" > 0),
	CONSTRAINT "site_store_settings_min_order_finite_check" CHECK ("min_order" > '-Infinity'::numeric AND "min_order" < 'Infinity'::numeric),
	CONSTRAINT "site_store_settings_min_order_pos_check" CHECK ("min_order" IS NULL OR "min_order" > 0),
	CONSTRAINT "site_store_settings_prep_minutes_check" CHECK ("prep_minutes" BETWEEN 5 AND 240),
	CONSTRAINT "site_store_settings_lat_finite_check" CHECK ("lat" > '-Infinity'::numeric AND "lat" < 'Infinity'::numeric),
	CONSTRAINT "site_store_settings_lng_finite_check" CHECK ("lng" > '-Infinity'::numeric AND "lng" < 'Infinity'::numeric),
	CONSTRAINT "site_store_settings_lat_range_check" CHECK ("lat" IS NULL OR "lat" BETWEEN -90 AND 90),
	CONSTRAINT "site_store_settings_lng_range_check" CHECK ("lng" IS NULL OR "lng" BETWEEN -180 AND 180),
	CONSTRAINT "site_store_settings_coords_pair_check" CHECK (("lat" IS NULL) = ("lng" IS NULL)),
	CONSTRAINT "site_store_settings_radius_requires_coords_check" CHECK ("delivery_radius_km" IS NULL OR ("lat" IS NOT NULL AND "lng" IS NOT NULL)),
	CONSTRAINT "site_store_settings_wallet_name_len_check" CHECK ("wallet_name" IS NULL OR length("wallet_name") <= 120),
	CONSTRAINT "site_store_settings_wallet_number_len_check" CHECK ("wallet_number" IS NULL OR length("wallet_number") <= 60),
	CONSTRAINT "site_store_settings_contact_phone_len_check" CHECK ("contact_phone" IS NULL OR length("contact_phone") <= 40),
	CONSTRAINT "site_store_settings_service_note_len_check" CHECK ("service_note" IS NULL OR length("service_note") <= 500)
);
--> statement-breakpoint

ALTER TABLE "site_store_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_store_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "site_store_settings_org_isolation" ON "site_store_settings" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

-- Staff grants (shareat_app): SELECT, INSERT, column-level UPDATE; no DELETE.
GRANT SELECT, INSERT ON "site_store_settings" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE (
	"open_mode", "opens_at", "closes_at", "pickup_on", "delivery_on",
	"delivery_fee", "delivery_radius_km", "min_order", "prep_minutes",
	"lat", "lng", "wallet_name", "wallet_number", "contact_phone",
	"service_note", "updated_by", "updated_at"
) ON "site_store_settings" TO "shareat_app";
--> statement-breakpoint

-- Public website role (shareat_site): SELECT without updated_by, bound to app.site_store.
GRANT SELECT (
	"org_id", "store_id", "open_mode", "opens_at", "closes_at",
	"pickup_on", "delivery_on", "delivery_fee", "delivery_radius_km",
	"min_order", "prep_minutes", "lat", "lng",
	"wallet_name", "wallet_number", "contact_phone", "service_note", "updated_at"
) ON "site_store_settings" TO "shareat_site";
--> statement-breakpoint
CREATE POLICY "site_store_settings_site_own_store" ON "site_store_settings" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint

-- Security-barrier view for public store listing: active POS-live stores of the bound org only,
-- exposing open/pickup/delivery facts and never wallet_name, wallet_number, or updated_by.
CREATE VIEW "site_live_stores" WITH (security_barrier) AS
	SELECT
		s."id" AS "store_id",
		s."code",
		s."name",
		s."timezone",
		ps."live_from",
		ss."open_mode",
		ss."opens_at",
		ss."closes_at",
		COALESCE(ss."pickup_on", false) AS "pickup_on",
		COALESCE(ss."delivery_on", false) AS "delivery_on",
		ss."delivery_fee",
		ss."delivery_radius_km",
		ss."min_order",
		COALESCE(ss."prep_minutes", 30) AS "prep_minutes",
		ss."lat",
		ss."lng",
		ss."contact_phone",
		ss."service_note",
		(ss."store_id" IS NOT NULL) AS "has_settings"
	  FROM "stores" s
	  JOIN "pos_stores" ps ON ps."org_id" = s."org_id" AND ps."store_id" = s."id"
	  LEFT JOIN "site_store_settings" ss ON ss."org_id" = s."org_id" AND ss."store_id" = s."id"
	 WHERE s."org_id" = app_current_org()
	   AND s."is_active" = true
	   AND ps."mode" = 'live'
	   AND ps."live_from" IS NOT NULL;
--> statement-breakpoint

GRANT SELECT ON "site_live_stores" TO "shareat_site", "shareat_app";
--> statement-breakpoint

RESET lock_timeout;
