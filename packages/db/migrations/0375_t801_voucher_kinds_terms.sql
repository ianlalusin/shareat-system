-- 0375 - T-801: vouchers that give a percent off, pesos off or free items, with terms. Spec: docs/tasks/801-voucher-kinds-and-terms.md. Hand-authored per ADR-012 s5.
-- Journal idx 375; `when` = 0374's (1818387107084) + 86400000 = 1818473507084.
--
-- WHAT IT ADDS
--   voucher_batches.gives / value / max_off / min_bill / terms   what a batch gives (existing rows are 'items') and its terms. Only `terms` may be changed after issue.
--   voucher_batch_items        the free items of an 'items' batch (1 to 5 different a-la-carte items, qty 1 to 10). Existing batches get their one item. The a-la-carte trigger moves here.
--                              voucher_batches.menu_item_id is nullable now and no longer read or written (the previous release still writes it during a deploy).
--   vouchers                   a money voucher is 'used' with used_line_id NULL; one per bill (vouchers_used_money_session_key).
--   voucher_discount           on pos_sales_receipts, pos_day_closes and sales_days (contra-revenue 4920, which goes from reserved to active).
--   voucher_terms_templates    the organisation's reusable terms, with two starters.
--   diner_bill_voucher         what the diner's phone may read of the money voucher on its own table (never the code).
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with constant or no default (metadata only), CHECKs on small tables, two new small tables, three function replaces.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD COLUMN "gives" text DEFAULT 'items' NOT NULL;
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD COLUMN "value" numeric(14,2);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD COLUMN "max_off" numeric(14,2);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD COLUMN "min_bill" numeric(14,2);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD COLUMN "terms" text;
--> statement-breakpoint
ALTER TABLE "voucher_batches" ALTER COLUMN "menu_item_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_gives_check" CHECK ("gives" IN ('items', 'percent', 'fixed'));
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_gives_shape_check" CHECK (
	CASE "gives"
		WHEN 'items' THEN "value" IS NULL AND "max_off" IS NULL AND "min_bill" IS NULL
		WHEN 'percent' THEN "value" IS NOT NULL AND "value" > 0 AND "value" <= 100
		WHEN 'fixed' THEN "value" IS NOT NULL AND "value" > 0 AND "value" < 'Infinity'::numeric AND "max_off" IS NULL
		ELSE false
	END
	AND ("max_off" IS NULL OR ("max_off" > 0 AND "max_off" < 'Infinity'::numeric))
	AND ("min_bill" IS NULL OR ("min_bill" > 0 AND "min_bill" < 'Infinity'::numeric))
);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_value_finite_check" CHECK ("value" > '-Infinity'::numeric AND "value" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_max_off_finite_check" CHECK ("max_off" > '-Infinity'::numeric AND "max_off" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_min_bill_finite_check" CHECK ("min_bill" > '-Infinity'::numeric AND "min_bill" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_terms_check" CHECK ("terms" IS NULL OR length("terms") BETWEEN 1 AND 2000);
--> statement-breakpoint
GRANT UPDATE ("terms") ON "voucher_batches" TO "shareat_app";
--> statement-breakpoint
CREATE TABLE "voucher_batch_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	CONSTRAINT "voucher_batch_items_line_no_check" CHECK ("line_no" BETWEEN 1 AND 5),
	CONSTRAINT "voucher_batch_items_qty_check" CHECK ("qty" BETWEEN 1 AND 10),
	CONSTRAINT "voucher_batch_items_batch_line_key" UNIQUE ("batch_id", "line_no"),
	CONSTRAINT "voucher_batch_items_batch_item_key" UNIQUE ("batch_id", "menu_item_id")
);
--> statement-breakpoint
ALTER TABLE "voucher_batch_items" ADD CONSTRAINT "voucher_batch_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "voucher_batch_items" ADD CONSTRAINT "voucher_batch_items_batch_same_org_fk" FOREIGN KEY ("org_id", "batch_id") REFERENCES "voucher_batches" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "voucher_batch_items" ADD CONSTRAINT "voucher_batch_items_item_same_org_fk" FOREIGN KEY ("org_id", "menu_item_id") REFERENCES "menu_items" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
-- Every existing batch gives its one item, once. Test: packages/db/tests/integration/t801-voucher-migration.test.ts runs the block between the B0375 markers.
-- B0375:begin
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "voucher_batch_items" ("org_id", "batch_id", "line_no", "menu_item_id", "qty")
SELECT b."org_id", b."id", 1, b."menu_item_id", 1 FROM "voucher_batches" b
 WHERE b."menu_item_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "voucher_batch_items" i WHERE i."batch_id" = b."id");
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0375:end
--> statement-breakpoint
DROP TRIGGER "voucher_batches_item_check" ON "voucher_batches";
--> statement-breakpoint
DROP FUNCTION "voucher_batches_item_check"();
--> statement-breakpoint
CREATE FUNCTION "voucher_batch_items_item_check"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
	t text;
BEGIN
	SELECT m."item_type" INTO t FROM "menu_items" m WHERE m."org_id" = NEW."org_id" AND m."id" = NEW."menu_item_id";
	IF t IS DISTINCT FROM 'a_la_carte' THEN
		RAISE EXCEPTION 'A voucher gives away a-la-carte menu items; a package or a refill cannot be a voucher item.' USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE TRIGGER "voucher_batch_items_item_check" BEFORE INSERT ON "voucher_batch_items" FOR EACH ROW EXECUTE FUNCTION "voucher_batch_items_item_check"();
--> statement-breakpoint
ALTER TABLE "voucher_batch_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "voucher_batch_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "voucher_batch_items_org_isolation" ON "voucher_batch_items" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "voucher_batch_items" TO "shareat_app";
--> statement-breakpoint
ALTER TABLE "vouchers" DROP CONSTRAINT "vouchers_used_shape_check";
--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_used_shape_check" CHECK (
	("status" = 'used') = ("used_store_id" IS NOT NULL AND "used_session_id" IS NOT NULL AND "used_by" IS NOT NULL AND "used_at" IS NOT NULL)
	AND ("status" = 'used' OR ("used_store_id" IS NULL AND "used_session_id" IS NULL AND "used_line_id" IS NULL AND "used_by" IS NULL AND "used_at" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_used_money_session_key" ON "vouchers" ("used_session_id") WHERE "status" = 'used' AND "used_line_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD COLUMN "voucher_discount" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD CONSTRAINT "pos_sales_receipts_voucher_discount_check" CHECK ("voucher_discount" >= 0);
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD CONSTRAINT "pos_sales_receipts_voucher_discount_finite_check" CHECK ("voucher_discount" > '-Infinity'::numeric AND "voucher_discount" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "pos_day_closes" ADD COLUMN "voucher_discount" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_day_closes" ADD CONSTRAINT "pos_day_closes_voucher_discount_check" CHECK ("voucher_discount" >= 0);
--> statement-breakpoint
ALTER TABLE "pos_day_closes" ADD CONSTRAINT "pos_day_closes_voucher_discount_finite_check" CHECK ("voucher_discount" > '-Infinity'::numeric AND "voucher_discount" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD COLUMN "voucher_discount" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_voucher_discount_check" CHECK ("voucher_discount" >= 0);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_voucher_discount_finite_check" CHECK ("voucher_discount" > '-Infinity'::numeric AND "voucher_discount" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" DROP CONSTRAINT "pos_sales_receipts_total_identity_check";
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD CONSTRAINT "pos_sales_receipts_total_identity_check" CHECK ("total" = "subtotal" - "discount_total" - "voucher_discount" - "loyalty_discount");
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_voucher_only_on_pos_receipts_check" CHECK ("source" = 'pos_receipts' OR "voucher_discount" = 0);
--> statement-breakpoint
-- the sales-day figure lock: body = 0368's, plus the voucher_discount line.
CREATE OR REPLACE FUNCTION "sales_days_check_figure_lock"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	flag_on boolean := coalesce(nullif(current_setting('app.sales_day_derivation', true), ''), 'off') = 'on';
	live_date date;
BEGIN
	IF TG_OP = 'INSERT' THEN
		-- T-531: a day derived from the POS receipts (the Z). The flag is always required; the store must be live and the date on or after live_from.
		IF NEW.source = 'pos_receipts' THEN
			IF NOT flag_on OR NEW.pos_day_close_id IS NULL OR NOT EXISTS (
				SELECT 1 FROM "pos_stores" ps
				 WHERE ps.store_id = NEW.store_id AND ps.mode = 'live' AND ps.live_from IS NOT NULL AND NEW.business_date >= ps.live_from
			) THEN
				RAISE EXCEPTION 'Sales figures for this store come only from POS (T-531): a POS day is created only by the day close, for a live store, on or after its live date.'
					USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
			END IF;
			RETURN NEW;
		END IF;
		-- T-531, row 436: the new POS owns the days from live_from, so the v1 import must not also book them.
		IF NEW.source = 'pos_v1_day_feed' THEN
			SELECT ps.live_from INTO live_date FROM "pos_stores" ps WHERE ps.store_id = NEW.store_id AND ps.mode = 'live';
			IF FOUND AND live_date IS NOT NULL AND NEW.business_date >= live_date THEN
				RAISE EXCEPTION 'This store is on the new POS from %; its sales days come from POS receipts.', to_char(live_date, 'YYYY-MM-DD')
					USING ERRCODE = '23514', CONSTRAINT = 'sales_days_pos_live_feed_guard';
			END IF;
		END IF;
		IF "sales_day_store_is_linked"(NEW.store_id, 'sales_days_figures_locked') THEN
			IF NOT flag_on OR NEW.source <> 'pos_v1_day_feed' THEN
				RAISE EXCEPTION 'Sales figures for this store come only from POS (T-375, R6): a day is created only by the import.'
					USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
			END IF;
		ELSIF NEW.source = 'pos_v1_day_feed' THEN
			RAISE EXCEPTION 'A feed-sourced sales day needs its store linked to POS (T-375, R6).'
				USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
		END IF;
		RETURN NEW;
	END IF;

	-- UPDATE: only a change to a protected column is judged; status, sign-off and journal columns stay writable.
	IF NEW.store_id IS NOT DISTINCT FROM OLD.store_id
		AND NEW.business_date IS NOT DISTINCT FROM OLD.business_date
		AND NEW.source IS NOT DISTINCT FROM OLD.source
		AND NEW.pos_v1_day_feed_id IS NOT DISTINCT FROM OLD.pos_v1_day_feed_id
		AND NEW.pos_sourced IS NOT DISTINCT FROM OLD.pos_sourced
		AND NEW.pos_sourced_at IS NOT DISTINCT FROM OLD.pos_sourced_at
		AND NEW.total_sales IS NOT DISTINCT FROM OLD.total_sales
		AND NEW.unli_sales IS NOT DISTINCT FROM OLD.unli_sales
		AND NEW.ala_carte_sales IS NOT DISTINCT FROM OLD.ala_carte_sales
		AND NEW.senior_discount IS NOT DISTINCT FROM OLD.senior_discount
		AND NEW.pwd_discount IS NOT DISTINCT FROM OLD.pwd_discount
		AND NEW.other_discount IS NOT DISTINCT FROM OLD.other_discount
		AND NEW.comps IS NOT DISTINCT FROM OLD.comps
		AND NEW.service_charge IS NOT DISTINCT FROM OLD.service_charge
		AND NEW.other_charges IS NOT DISTINCT FROM OLD.other_charges
		AND NEW.cash_collected IS NOT DISTINCT FROM OLD.cash_collected
		AND NEW.online_collected IS NOT DISTINCT FROM OLD.online_collected
		AND NEW.credit_sales IS NOT DISTINCT FROM OLD.credit_sales
		AND NEW.refunds IS NOT DISTINCT FROM OLD.refunds
		AND NEW.deposits_applied IS NOT DISTINCT FROM OLD.deposits_applied
		AND NEW.loyalty_discount IS NOT DISTINCT FROM OLD.loyalty_discount
		AND NEW.service_charge_refunded IS NOT DISTINCT FROM OLD.service_charge_refunded
		AND NEW.voucher_discount IS NOT DISTINCT FROM OLD.voucher_discount
	THEN
		RETURN NEW;
	END IF;

	IF NEW.source IS DISTINCT FROM OLD.source THEN
		RAISE EXCEPTION 'The source of a sales day never changes (T-375, R6).'
			USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
	END IF;

	IF OLD.source = 'pos_v1_day_feed' THEN
		IF NOT flag_on OR OLD.status NOT IN ('open', 'submitted') OR NOT "sales_day_store_is_linked"(OLD.store_id, 'sales_days_figures_locked') THEN
			RAISE EXCEPTION 'Sales figures for this store come only from POS (T-375, R6): a feed day changes only inside the derivation, while open or submitted and its store is linked (T-382, R4).'
				USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
		END IF;
	ELSIF OLD.source = 'pos_receipts' THEN
		IF NOT flag_on OR OLD.status NOT IN ('open', 'submitted') THEN
			RAISE EXCEPTION 'Sales figures of a day from the POS change only inside the derivation, while open or submitted (T-531).'
				USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
		END IF;
	ELSIF "sales_day_store_is_linked"(OLD.store_id, 'sales_days_figures_locked')
		OR "sales_day_store_is_linked"(NEW.store_id, 'sales_days_figures_locked') THEN
		RAISE EXCEPTION 'Sales figures for this store come only from POS (T-375, R6): a typed day is writable only while its store is not linked.'
			USING ERRCODE = '23514', CONSTRAINT = 'sales_days_figures_locked';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
-- franchise / licence NET SALES subtract the voucher (4920) as they do the loyalty reward. Bodies = 0337's plus d."voucher_discount".
CREATE OR REPLACE FUNCTION "franchise_sales_daily"("p_franchisee_org" uuid, "p_from" date, "p_to" date, "p_reason" text DEFAULT NULL)
RETURNS TABLE (
	"row_kind" text, "store_id" uuid, "store_name" text, "business_date" date, "day_status" text,
	"gross_sales" numeric, "discounts" numeric, "comps" numeric, "refunds" numeric, "net_sales" numeric,
	"cash_collected" numeric, "online_collected" numeric, "credit_sales" numeric, "channel_name" text, "channel_amount" numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
	v_agreement uuid;
	v_franchisor uuid;
	v_visible_from date;
	v_person uuid;
	v_name text;
	v_reason text;
BEGIN
	SELECT g."id", g."franchisor_org_id", g."sales_visible_from" INTO v_agreement, v_franchisor, v_visible_from FROM franchise_reader_check(p_franchisee_org) g;
	IF p_from IS NULL OR p_to IS NULL THEN
		RAISE EXCEPTION 'Both a start date and an end date are needed.' USING ERRCODE = '22023';
	END IF;
	IF p_to < p_from THEN
		RAISE EXCEPTION 'The end date % comes before the start date %.', p_to, p_from USING ERRCODE = '22023';
	END IF;
	IF p_from < v_visible_from THEN
		RAISE EXCEPTION 'Sales of this franchise are visible from %; the range you asked for starts on %.', v_visible_from, p_from USING ERRCODE = '22023';
	END IF;
	IF p_to - p_from + 1 > 366 THEN
		RAISE EXCEPTION 'A range may cover at most 366 days; you asked for % days.', p_to - p_from + 1 USING ERRCODE = '22023';
	END IF;
	v_reason := nullif(btrim(p_reason), '');
	IF v_reason IS NOT NULL AND char_length(v_reason) > 500 THEN
		RAISE EXCEPTION 'The reason may be at most 500 characters.' USING ERRCODE = '22023';
	END IF;
	v_person := nullif(current_setting('app.person_id', true), '')::uuid;
	SELECT p."display_name" INTO v_name FROM "persons" p WHERE p."id" = v_person AND p."org_id" = app_current_org();
	-- ONE statement: the days are read once (one snapshot), the log row is written from that same read, and the rows come back. The log INSERT is a data-modifying CTE,
	-- so it runs whether or not the outer query reads it: no look without a row.
	RETURN QUERY
	WITH days AS MATERIALIZED (
		SELECT d."id" AS day_id, d."store_id" AS d_store_id, st."name" AS d_store_name, d."business_date" AS d_date, d."status" AS d_status,
			(d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)::numeric(14,2) AS gross,
			(d."senior_discount" + d."pwd_discount" + d."other_discount" + d."loyalty_discount" + d."voucher_discount")::numeric(14,2) AS disc,
			d."comps"::numeric(14,2) AS d_comps, d."refunds"::numeric(14,2) AS d_refunds,
			d."cash_collected"::numeric(14,2) AS d_cash, d."online_collected"::numeric(14,2) AS d_online, d."credit_sales"::numeric(14,2) AS d_credit
		FROM "sales_days" d
		JOIN "stores" st ON st."id" = d."store_id" AND st."org_id" = d."org_id"
		LEFT JOIN LATERAL (
			SELECT sum(c."amount") AS amount
			FROM "sales_day_channels" c
			JOIN "sales_channels" ch ON ch."id" = c."channel_id" AND ch."org_id" = d."org_id"
			WHERE c."sales_day_id" = d."id" AND NOT ch."is_remitted_daily" AND NOT c."no_sales"
		) plat ON true
		WHERE d."org_id" = p_franchisee_org AND d."business_date" BETWEEN p_from AND p_to AND d."status" <> 'voided'
	), logged AS (
		INSERT INTO "franchise_access_log" ("org_id", "franchisor_org_id", "agreement_id", "what", "reader_person_id", "person_name", "range_from", "range_to", "rows_returned", "reason")
		SELECT p_franchisee_org, v_franchisor, v_agreement, 'sales_daily', v_person, v_name, p_from, p_to, (SELECT count(*) FROM days)::int, v_reason
		RETURNING "id"
	)
	SELECT u.row_kind, u.store_id, u.store_name, u.business_date, u.day_status, u.gross_sales, u.discounts, u.comps, u.refunds, u.net_sales,
		u.cash_collected, u.online_collected, u.credit_sales, u.channel_name, u.channel_amount
	FROM (
		SELECT 'day'::text AS row_kind, y.d_store_id AS store_id, y.d_store_name AS store_name, y.d_date AS business_date, y.d_status AS day_status,
			y.gross AS gross_sales, y.disc AS discounts, y.d_comps AS comps, y.d_refunds AS refunds,
			(y.gross - y.disc - y.d_comps - y.d_refunds)::numeric(14,2) AS net_sales,
			y.d_cash AS cash_collected, y.d_online AS online_collected, y.d_credit AS credit_sales,
			NULL::text AS channel_name, NULL::numeric AS channel_amount, 0 AS ord
		FROM days y
		UNION ALL
		SELECT 'channel'::text, y.d_store_id, y.d_store_name, y.d_date, y.d_status,
			NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric,
			ch."name", c."amount"::numeric(14,2), 1
		FROM days y
		JOIN "sales_day_channels" c ON c."sales_day_id" = y.day_id
		JOIN "sales_channels" ch ON ch."id" = c."channel_id" AND ch."org_id" = p_franchisee_org
	) u
	ORDER BY u.business_date, u.store_name, u.ord, u.channel_name;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "licence_sales_daily"("p_licensee_org" uuid, "p_from" date, "p_to" date)
RETURNS TABLE (
	"store_id" uuid, "store_name" text, "business_date" date, "day_status" text,
	"gross_sales" numeric, "discounts" numeric, "comps" numeric, "refunds" numeric, "net_sales" numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
	v_visible_from date;
BEGIN
	SELECT g."sales_visible_from" INTO v_visible_from FROM licence_agreement_check(p_licensee_org, 'view_franchise_sales', false) g;
	IF p_from IS NULL OR p_to IS NULL THEN
		RAISE EXCEPTION 'Both a start date and an end date are needed.' USING ERRCODE = '22023';
	END IF;
	IF p_to < p_from THEN
		RAISE EXCEPTION 'The end date % comes before the start date %.', p_to, p_from USING ERRCODE = '22023';
	END IF;
	IF p_from < v_visible_from THEN
		RAISE EXCEPTION 'Sales of this licensee are visible from %; the range you asked for starts on %.', v_visible_from, p_from USING ERRCODE = '22023';
	END IF;
	IF p_to - p_from + 1 > 366 THEN
		RAISE EXCEPTION 'A range may cover at most 366 days; you asked for % days.', p_to - p_from + 1 USING ERRCODE = '22023';
	END IF;
	-- Gross is composed exactly as franchise_sales_daily (0220, K3): total_sales plus the platform amount on a v1 feed day.
	RETURN QUERY
	SELECT d."store_id", st."name", d."business_date", d."status",
		(d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)::numeric(14,2),
		(d."senior_discount" + d."pwd_discount" + d."other_discount" + d."loyalty_discount" + d."voucher_discount")::numeric(14,2),
		d."comps"::numeric(14,2), d."refunds"::numeric(14,2),
		((d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)
			- (d."senior_discount" + d."pwd_discount" + d."other_discount" + d."loyalty_discount" + d."voucher_discount") - d."comps" - d."refunds")::numeric(14,2)
	FROM "sales_days" d
	JOIN "stores" st ON st."id" = d."store_id" AND st."org_id" = d."org_id"
	LEFT JOIN LATERAL (
		SELECT sum(c."amount") AS amount
		FROM "sales_day_channels" c
		JOIN "sales_channels" ch ON ch."id" = c."channel_id" AND ch."org_id" = d."org_id"
		WHERE c."sales_day_id" = d."id" AND NOT ch."is_remitted_daily" AND NOT c."no_sales"
	) plat ON true
	WHERE d."org_id" = p_licensee_org AND d."business_date" BETWEEN p_from AND p_to AND d."status" <> 'voided'
	ORDER BY d."business_date", st."name";
END;
$$;
--> statement-breakpoint
UPDATE "accounts" SET "status" = 'active', "updated_at" = now() WHERE "code" = '4920';
--> statement-breakpoint
CREATE TABLE "voucher_terms_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"body" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_terms_templates_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 60),
	CONSTRAINT "voucher_terms_templates_body_check" CHECK (length("body") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
ALTER TABLE "voucher_terms_templates" ADD CONSTRAINT "voucher_terms_templates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "voucher_terms_templates_active_name_key" ON "voucher_terms_templates" ("org_id", lower(btrim("name"))) WHERE "active";
--> statement-breakpoint
-- B0375T:begin
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "voucher_terms_templates" ("org_id", "name", "body")
SELECT o."id", s."name", s."body" FROM "organizations" o
 CROSS JOIN (VALUES
	('Promo', E'Use once, until {last day}.\nMinimum bill: {minimum}.\nOne voucher per bill.\nNot valid with a senior or PWD discount.\nCannot be changed to cash.'),
	('Complaint', E'With our apology. Use once, until {last day}.\nOne voucher per bill.\nCannot be changed to cash.')
 ) AS s("name", "body")
 WHERE NOT EXISTS (SELECT 1 FROM "voucher_terms_templates" t WHERE t."org_id" = o."id" AND t."active" AND lower(btrim(t."name")) = lower(s."name"));
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0375T:end
--> statement-breakpoint
ALTER TABLE "voucher_terms_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "voucher_terms_templates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "voucher_terms_templates_org_isolation" ON "voucher_terms_templates" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "voucher_terms_templates" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("name", "body", "active", "updated_at") ON "voucher_terms_templates" TO "shareat_app";
--> statement-breakpoint
-- The diner's phone: the money voucher on its OWN table, only what priceSession reads. No grant on vouchers itself, which holds the code.
CREATE VIEW "diner_bill_voucher" AS
	SELECT v."org_id", v."used_store_id" AS "store_id", v."used_session_id" AS "session_id", b."gives", b."value", b."max_off", b."min_bill"
	  FROM "vouchers" v
	  JOIN "voucher_batches" b ON b."org_id" = v."org_id" AND b."id" = v."batch_id"
	  JOIN "diner_participants" p ON p."store_id" = v."used_store_id" AND p."session_id" = v."used_session_id"
	 WHERE v."org_id" = app_current_org() AND v."status" = 'used' AND v."used_line_id" IS NULL AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
GRANT SELECT ON "diner_bill_voucher" TO "shareat_diner";
--> statement-breakpoint
RESET lock_timeout;
