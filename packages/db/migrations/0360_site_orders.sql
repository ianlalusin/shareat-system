-- 0360 - T-778 WO-1: online shop orders (`site_orders`), append-only status history (`site_order_events`),
-- `table_sessions.price_channel`, view `site_unpaid_order_counts`, and narrow public role `shareat_site`.
-- Spec: docs/tasks/778-online-orders.md §5-6; docs/tasks/778-wo-1.md. Hand-authored per ADR-012 §5.
-- Journal idx 360 (0359 is T-776); `when` = 0359's (1817091107084) + 86400000 = 1817177507084.
--
-- WHAT IT ADDS
--   site_orders                  web shop orders with numeric(14,2) money (finite CHECKs), single-use checkout_jti per org,
--                                hashed lookup token, optional take-out session_id (set at Accept), delivery-requires-address
--                                CHECK, text length bounds, and retention blanking (personal_cleared_at nulls all personal
--                                fields and may also null wallet_reference and cancel_reason while keeping totals). PURGE.
--   site_order_events            append-only status history per order (no UPDATE/DELETE grant + ENABLE ALWAYS trigger). PURGE.
--                                `note` must never carry personal data (retention does not edit append-only events).
--   table_sessions.price_channel text NOT NULL DEFAULT 'store' CHECK ('store'|'online'); 'online' allowed only with
--                                mode = 'take_out'; frozen from insert in table_sessions_forward_only.
--   site_unpaid_order_counts     security_barrier owner view exposing only (store_id, unpaid_count) for the bound org + app.site_store.
--   shareat_site                 NOLOGIN role (0225/0323 pattern, member of nothing, granted to shareat_app INHERIT FALSE, SET TRUE):
--                                - site_orders: INSERT customer+order columns (RESTRICTIVE: bound app.site_store, wallet => awaiting_payment,
--                                  cod => placed), SELECT order-page columns only (no confirm, tender, session or person columns;
--                                  RESTRICTIVE policy matching app.site_token_hash or app.site_phone, both unset = 0 rows). No UPDATE/DELETE.
--                                - site_order_events: INSERT (id, org_id, store_id, order_id, kind) only; RESTRICTIVE policy requiring
--                                  bound app.site_store, kind = 'placed', and order_id IN (SELECT id FROM site_orders).
--                                - site_unpaid_order_counts: SELECT.
--                                - Same menu, sold-out, photo, stores, pos_stores (+ live_from) and pos_day_closes grants as
--                                  shareat_diner (0323/0328/0333), with one-store RESTRICTIVE policies on app.site_store.
--                                - business_rule_values: SELECT named columns with RESTRICTIVE policy on keys `online.%` and
--                                  `pos.business_day_start_hour`.
--
-- RLS: site_orders and site_order_events have ENABLE + FORCE RLS and standard org isolation (org_id = app_current_org()).
--      shareat_diner and anonymous principals receive no grants on either table.
-- TRIGGERS: site_order_events_append_only (BEFORE UPDATE OR DELETE, ENABLE ALWAYS, registered in triggers/registry.ts).
-- LOCK BUDGET: lock_timeout 5s first; two new empty tables, one ADD COLUMN with constant default (metadata-only),
--              the two new table_sessions CHECK constraints scan table_sessions under ACCESS EXCLUSIVE lock,
--              one function replace, one security_barrier view, one role, GRANTs, and CREATE POLICY briefly locks the
--              8 existing tables (menu_offers, menu_option_offers, menu_daypart_versions, kitchen_stations,
--              kitchen_routes, menu_sold_out, pos_day_closes, business_rule_values).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "site_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"status" text NOT NULL,
	"contact_name" text,
	"contact_phone" text,
	"contact_email" text,
	"fulfilment" text NOT NULL,
	"address" text,
	"address_notes" text,
	"geo_lat" numeric(9,6),
	"geo_lng" numeric(9,6),
	"notes" text,
	"pay_method" text NOT NULL,
	"lines" jsonb NOT NULL,
	"subtotal" numeric(14,2) NOT NULL,
	"delivery_fee" numeric(14,2) DEFAULT 0 NOT NULL,
	"total" numeric(14,2) NOT NULL,
	"token_hash" text NOT NULL,
	"checkout_jti" text NOT NULL,
	"session_id" uuid,
	"payment_confirmed_at" timestamp with time zone,
	"payment_confirmed_by" uuid,
	-- Nullable; retention may also blank wallet_reference and cancel_reason when personal_cleared_at is set.
	"wallet_reference" text,
	"tender_id" uuid,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"personal_cleared_at" timestamp with time zone,
	CONSTRAINT "site_orders_org_id_id_unique" UNIQUE ("org_id","id"),
	CONSTRAINT "site_orders_store_id_id_unique" UNIQUE ("store_id","id"),
	CONSTRAINT "site_orders_org_checkout_jti_unique" UNIQUE ("org_id","checkout_jti"),
	CONSTRAINT "site_orders_token_hash_unique" UNIQUE ("token_hash"),
	CONSTRAINT "site_orders_status_check" CHECK ("status" IN ('placed','awaiting_payment','accepted','ready','out_for_delivery','completed','cancelled','rejected','expired')),
	CONSTRAINT "site_orders_fulfilment_check" CHECK ("fulfilment" IN ('pickup','delivery')),
	CONSTRAINT "site_orders_pay_method_check" CHECK ("pay_method" IN ('wallet','cod')),
	CONSTRAINT "site_orders_personal_shape_check" CHECK (
		("personal_cleared_at" IS NULL AND "contact_name" IS NOT NULL AND length(btrim("contact_name")) BETWEEN 1 AND 120 AND "contact_phone" IS NOT NULL AND length(btrim("contact_phone")) BETWEEN 3 AND 30)
		OR ("personal_cleared_at" IS NOT NULL AND "contact_name" IS NULL AND "contact_phone" IS NULL AND "contact_email" IS NULL AND "address" IS NULL AND "address_notes" IS NULL AND "geo_lat" IS NULL AND "geo_lng" IS NULL AND "notes" IS NULL)
	),
	CONSTRAINT "site_orders_delivery_address_check" CHECK ("fulfilment" <> 'delivery' OR "personal_cleared_at" IS NOT NULL OR ("address" IS NOT NULL AND length(btrim("address")) BETWEEN 1 AND 300)),
	CONSTRAINT "site_orders_contact_email_check" CHECK ("contact_email" IS NULL OR char_length("contact_email") <= 254),
	CONSTRAINT "site_orders_address_check" CHECK ("address" IS NULL OR char_length("address") <= 300),
	CONSTRAINT "site_orders_address_notes_check" CHECK ("address_notes" IS NULL OR char_length("address_notes") <= 300),
	CONSTRAINT "site_orders_notes_check" CHECK ("notes" IS NULL OR char_length("notes") <= 500),
	CONSTRAINT "site_orders_geo_lat_finite_check" CHECK ("geo_lat" > '-Infinity'::numeric AND "geo_lat" < 'Infinity'::numeric),
	CONSTRAINT "site_orders_geo_lng_finite_check" CHECK ("geo_lng" > '-Infinity'::numeric AND "geo_lng" < 'Infinity'::numeric),
	CONSTRAINT "site_orders_geo_lat_check" CHECK ("geo_lat" IS NULL OR "geo_lat" BETWEEN -90 AND 90),
	CONSTRAINT "site_orders_geo_lng_check" CHECK ("geo_lng" IS NULL OR "geo_lng" BETWEEN -180 AND 180),
	CONSTRAINT "site_orders_lines_check" CHECK (jsonb_typeof("lines") = 'array' AND jsonb_array_length("lines") BETWEEN 1 AND 100),
	CONSTRAINT "site_orders_subtotal_finite_check" CHECK ("subtotal" > '-Infinity'::numeric AND "subtotal" < 'Infinity'::numeric AND "subtotal" >= 0),
	CONSTRAINT "site_orders_delivery_fee_finite_check" CHECK ("delivery_fee" > '-Infinity'::numeric AND "delivery_fee" < 'Infinity'::numeric AND "delivery_fee" >= 0),
	CONSTRAINT "site_orders_total_finite_check" CHECK ("total" > '-Infinity'::numeric AND "total" < 'Infinity'::numeric AND "total" >= 0 AND "total" = "subtotal" + "delivery_fee"),
	CONSTRAINT "site_orders_token_hash_check" CHECK (length(btrim("token_hash")) >= 32),
	CONSTRAINT "site_orders_checkout_jti_check" CHECK (length(btrim("checkout_jti")) BETWEEN 1 AND 200),
	CONSTRAINT "site_orders_payment_confirm_pair_check" CHECK (("payment_confirmed_at" IS NULL) = ("payment_confirmed_by" IS NULL))
);
--> statement-breakpoint

CREATE TABLE "site_order_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_person_id" uuid,
	"kind" text NOT NULL,
	-- Never personal data: site_order_events is append-only and is not edited by personal-data retention.
	"note" text,
	CONSTRAINT "site_order_events_kind_check" CHECK (length(btrim("kind")) BETWEEN 1 AND 60),
	CONSTRAINT "site_order_events_note_check" CHECK ("note" IS NULL OR length(btrim("note")) BETWEEN 1 AND 500)
);
--> statement-breakpoint

ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_org_id_organizations_id_fk"
	FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_store_id_stores_id_fk"
	FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_store_id_same_org_fk"
	FOREIGN KEY ("org_id","store_id") REFERENCES "stores"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_session_same_store_fk"
	FOREIGN KEY ("store_id","session_id") REFERENCES "table_sessions"("store_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_payment_confirmed_by_persons_id_fk"
	FOREIGN KEY ("payment_confirmed_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_payment_confirmed_by_same_org_fk"
	FOREIGN KEY ("org_id","payment_confirmed_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_tender_id_tenders_id_fk"
	FOREIGN KEY ("tender_id") REFERENCES "tenders"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_tender_id_same_org_fk"
	FOREIGN KEY ("org_id","tender_id") REFERENCES "tenders"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_org_id_organizations_id_fk"
	FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_store_id_stores_id_fk"
	FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_store_id_same_org_fk"
	FOREIGN KEY ("org_id","store_id") REFERENCES "stores"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_order_id_site_orders_id_fk"
	FOREIGN KEY ("order_id") REFERENCES "site_orders"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_order_same_org_fk"
	FOREIGN KEY ("org_id","order_id") REFERENCES "site_orders"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_order_same_store_fk"
	FOREIGN KEY ("store_id","order_id") REFERENCES "site_orders"("store_id","id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_by_person_id_persons_id_fk"
	FOREIGN KEY ("by_person_id") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "site_order_events" ADD CONSTRAINT "site_order_events_by_person_same_org_fk"
	FOREIGN KEY ("org_id","by_person_id") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

CREATE UNIQUE INDEX "site_orders_session_key" ON "site_orders" ("session_id") WHERE "session_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "site_orders_store_status_idx" ON "site_orders" ("store_id", "status", "created_at");
--> statement-breakpoint
CREATE INDEX "site_orders_org_phone_idx" ON "site_orders" ("org_id", "contact_phone", "created_at") WHERE "contact_phone" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "site_order_events_order_at_idx" ON "site_order_events" ("order_id", "at");
--> statement-breakpoint

-- Append-only history guard on site_order_events (ENABLE ALWAYS, registered in triggers/registry.ts).
CREATE FUNCTION "site_order_events_append_only_fn"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
	RAISE EXCEPTION 'site_order_events is append-only; % on event % is refused.', TG_OP, OLD.id
		USING ERRCODE = 'restrict_violation';
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "site_order_events_append_only_fn"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "site_order_events_append_only"
	BEFORE UPDATE OR DELETE ON "site_order_events"
	FOR EACH ROW EXECUTE FUNCTION "site_order_events_append_only_fn"();
--> statement-breakpoint
ALTER TABLE "site_order_events" ENABLE ALWAYS TRIGGER "site_order_events_append_only";
--> statement-breakpoint

-- table_sessions.price_channel: existing rows default to 'store'; 'online' only on take_out; frozen on UPDATE.
ALTER TABLE "table_sessions" ADD COLUMN "price_channel" text DEFAULT 'store' NOT NULL;
--> statement-breakpoint
ALTER TABLE "table_sessions"
	ADD CONSTRAINT "table_sessions_price_channel_check" CHECK ("price_channel" IN ('store','online')),
	ADD CONSTRAINT "table_sessions_online_take_out_check" CHECK ("price_channel" = 'store' OR "mode" = 'take_out');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "table_sessions_forward_only"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'open' AND NEW.status IN ('paid','voided')) THEN
		RAISE EXCEPTION 'A table session only moves open -> paid or open -> voided; % -> % on session % is refused.', OLD.status, NEW.status, OLD.id
			USING ERRCODE = 'check_violation';
	END IF;
	IF (NEW.id, NEW.org_id, NEW.store_id, NEW.stand_id, NEW.mode, NEW.price_channel, NEW.opened_by, NEW.opened_at_device, NEW.opened_on_pairing_id, NEW.opened_at, NEW.seating_counts)
		IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.store_id, OLD.stand_id, OLD.mode, OLD.price_channel, OLD.opened_by, OLD.opened_at_device, OLD.opened_on_pairing_id, OLD.opened_at, OLD.seating_counts) THEN
		RAISE EXCEPTION 'How a table session was opened (id, org, store, stand, mode, price channel, who, when, which tablet, seating counts) never changes (session %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF OLD.status <> 'open' AND (NEW.heads_cashier, NEW.heads_server, NEW.voided_by, NEW.voided_at_device, NEW.void_reason, NEW.voided_offline, NEW.seating_note, NEW.customer_name, NEW.customer_tin, NEW.customer_address)
		IS DISTINCT FROM (OLD.heads_cashier, OLD.heads_server, OLD.voided_by, OLD.voided_at_device, OLD.void_reason, OLD.voided_offline, OLD.seating_note, OLD.customer_name, OLD.customer_tin, OLD.customer_address) THEN
		RAISE EXCEPTION 'A % table session is closed: its head counts, void record and seating details never change (session %).', OLD.status, OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

-- RLS: standard org isolation (ENABLE + FORCE) on both new tables.
ALTER TABLE "site_orders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_orders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "site_orders_org_isolation" ON "site_orders" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

ALTER TABLE "site_order_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "site_order_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "site_order_events_org_isolation" ON "site_order_events" FOR ALL
	USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

-- Staff grants (shareat_app): SELECT+INSERT on both; column-level UPDATE on site_orders for staff ops and retention blanking; no DELETE; no UPDATE on site_order_events.
GRANT SELECT, INSERT ON "site_orders", "site_order_events" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE (
	"status", "session_id", "payment_confirmed_at", "payment_confirmed_by",
	"wallet_reference", "tender_id", "cancel_reason", "updated_at",
	"personal_cleared_at", "contact_name", "contact_phone", "contact_email",
	"address", "address_notes", "geo_lat", "geo_lng", "notes"
) ON "site_orders" TO "shareat_app";
--> statement-breakpoint

-- Unpaid order count view (style of diner_session_pacing, 0330): security_barrier owner view exposing only store_id and unpaid_count for the bound org + store.
CREATE VIEW "site_unpaid_order_counts" WITH (security_barrier) AS
	SELECT o."store_id", count(*)::integer AS "unpaid_count"
	  FROM "site_orders" o
	 WHERE o."org_id" = app_current_org()
	   AND o."store_id"::text = current_setting('app.site_store', true)
	   AND o."status" = 'awaiting_payment'
	 GROUP BY o."store_id";
--> statement-breakpoint

-- Narrow public website role shareat_site (0225 / 0323 pattern).
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shareat_site') THEN
		CREATE ROLE "shareat_site" NOLOGIN;
	END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO "shareat_site";
--> statement-breakpoint
GRANT "shareat_site" TO "shareat_app" WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint

-- 1a. site_orders & site_order_events grants + RESTRICTIVE policies for shareat_site.
GRANT INSERT (
	"id", "org_id", "store_id", "status",
	"contact_name", "contact_phone", "contact_email",
	"fulfilment", "address", "address_notes", "geo_lat", "geo_lng", "notes",
	"pay_method", "lines", "subtotal", "delivery_fee", "total",
	"token_hash", "checkout_jti"
) ON "site_orders" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT (
	"id", "org_id", "store_id", "status",
	"contact_name", "contact_phone", "contact_email",
	"fulfilment", "address", "address_notes", "geo_lat", "geo_lng", "notes",
	"pay_method", "lines", "subtotal", "delivery_fee", "total",
	"token_hash", "cancel_reason", "created_at", "updated_at"
) ON "site_orders" TO "shareat_site";
--> statement-breakpoint
CREATE POLICY "site_orders_site_read" ON "site_orders" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING (
		(nullif(current_setting('app.site_token_hash', true), '') IS NOT NULL AND "token_hash" = current_setting('app.site_token_hash', true))
		OR (nullif(current_setting('app.site_phone', true), '') IS NOT NULL AND "contact_phone" = current_setting('app.site_phone', true))
	);
--> statement-breakpoint
CREATE POLICY "site_orders_site_insert" ON "site_orders" AS RESTRICTIVE FOR INSERT TO "shareat_site"
	WITH CHECK (
		"store_id"::text = current_setting('app.site_store', true)
		AND (
			("pay_method" = 'wallet' AND "status" = 'awaiting_payment')
			OR ("pay_method" = 'cod' AND "status" = 'placed')
		)
	);
--> statement-breakpoint
GRANT INSERT ("id", "org_id", "store_id", "order_id", "kind") ON "site_order_events" TO "shareat_site";
--> statement-breakpoint
CREATE POLICY "site_order_events_site_insert" ON "site_order_events" AS RESTRICTIVE FOR INSERT TO "shareat_site"
	WITH CHECK (
		"store_id"::text = current_setting('app.site_store', true)
		AND "kind" = 'placed'
		AND "order_id" IN (SELECT "id" FROM "site_orders")
	);
--> statement-breakpoint

-- 1b. Unpaid-count view grant.
GRANT SELECT ON "site_unpaid_order_counts" TO "shareat_site";
--> statement-breakpoint

-- 1c. Menu, sold-out, photo, stores, pos_stores (+ live_from), pos_day_closes and business_rule_values grants (matching 0323/0328/0333).
GRANT SELECT ON "menu_offers", "menu_option_offers", "menu_daypart_versions" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "name", "parent_id", "sort_order", "status") ON "menu_categories" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "category_id", "name", "description", "item_type", "sold_a_la_carte", "sold_in_package_session", "diner_orderable", "sort_order", "status", "refill_is_side") ON "menu_items" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "menu_item_id", "label", "is_default", "sort_order", "status") ON "menu_item_variants" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "name", "selection_mode", "min_selections", "max_selections", "status") ON "menu_option_groups" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "option_group_id", "name", "sort_order", "status") ON "menu_option_values" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "option_group_id", "menu_item_id", "variant_id", "sort_order", "status", "min_selections", "max_selections") ON "menu_option_group_links" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("org_id", "link_id", "option_group_id", "option_value_id") ON "menu_option_link_values" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "package_variant_id", "refill_item_id", "status") ON "menu_package_refills" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "name", "sort_order", "sla_minutes", "print_on_outage", "status") ON "kitchen_stations" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "menu_item_id", "station_id") ON "kitchen_routes" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "menu_item_id", "variant_id", "business_date", "cleared_at") ON "menu_sold_out" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "item_id", "updated_at") ON "menu_item_photos" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "code", "name", "timezone") ON "stores" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "mode", "live_from") ON "pos_stores" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("org_id", "store_id", "business_date") ON "pos_day_closes" TO "shareat_site";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "key", "value", "effective_from", "created_at") ON "business_rule_values" TO "shareat_site";
--> statement-breakpoint

-- One-store RESTRICTIVE policies on the seven store-keyed menu/day-close tables (0333 pattern, reading app.site_store).
CREATE POLICY "menu_offers_site_own_store" ON "menu_offers" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint
CREATE POLICY "menu_option_offers_site_own_store" ON "menu_option_offers" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint
CREATE POLICY "menu_daypart_versions_site_own_store" ON "menu_daypart_versions" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint
CREATE POLICY "kitchen_stations_site_own_store" ON "kitchen_stations" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint
CREATE POLICY "kitchen_routes_site_own_store" ON "kitchen_routes" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint
CREATE POLICY "menu_sold_out_site_own_store" ON "menu_sold_out" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint
CREATE POLICY "pos_day_closes_site_own_store" ON "pos_day_closes" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("store_id"::text = current_setting('app.site_store', true));
--> statement-breakpoint

-- business_rule_values: shareat_site may read only online.* keys and pos.business_day_start_hour.
CREATE POLICY "brv_site_online_only" ON "business_rule_values" AS RESTRICTIVE FOR SELECT TO "shareat_site"
	USING ("key" LIKE 'online.%' OR "key" = 'pos.business_day_start_hour');
--> statement-breakpoint

RESET lock_timeout;
