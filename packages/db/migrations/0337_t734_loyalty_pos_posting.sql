-- 0337 - T-734 S4 (POS: link a card, apply a code, earn, reverse; and the posting). Spec: docs/tasks/734-loyalty-c8.md S4. Hand-authored per ADR-012 s5.
-- Journal idx 337; `when` = 0336's (1815103907084) + 86400000 = 1815190307084. (Renumbered at merge if another lane lands first.)
--
-- WHY. A loyalty reward applied at the till is a BILL-LEVEL discount: a different thing from a senior/PWD/preset discount (4900), a comp or refund (4950) and a T-729 free-item voucher
-- (6650). Its value must post to 4910 "Loyalty points redeemed" (contra-revenue, in the chart since 0001), so it needs its own figure all the way from the receipt to the sales day.
--
-- WHAT IT ADDS (no new table; every column NOT NULL DEFAULT 0, so no rewrite and every earlier row is unchanged)
--   pos_sales_receipts.loyalty_discount   numeric(14,2) >= 0, finite: the rewards taken off this bill AFTER the line discounts. The receipt's identity becomes
--                                         total = subtotal - discount_total - loyalty_discount (the old check is dropped and re-added under the same name). The receipt trigger compares
--                                         whole rows, so the new column is frozen from insert.
--   sales_days.loyalty_discount           numeric(14,2) >= 0, finite, only on a source = 'pos_receipts' day (a typed or v1-feed day cannot carry one): the Z's sum of the receipts' column.
--                                         routeSalesDay debits 4910 for it. sales_days_check_figure_lock is re-created with the column in its frozen list (body = 0276's, plus one line).
-- ALSO (at the end): pos_day_closes.loyalty_discount, the Z's own record of the rewards its receipts took off (written at the close; the Z is append-only). NOT CHANGED: pos_sales_receipt_line_discounts and the line-discount kinds
-- (a reward is bill-level, not on a line). The franchise / licence NET-SALES functions ARE re-created at the end (loyalty counts as a discount); the licence FEE is on GROSS, so no fee moves.
-- LOCK BUDGET: lock_timeout 5s first; two ADD COLUMN with a constant default (no rewrite) plus their CHECKs (each validates its table once; both small); one CREATE OR REPLACE FUNCTION.
-- Every statement is its own breakpoint; the last closes the file.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD COLUMN "loyalty_discount" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD CONSTRAINT "pos_sales_receipts_loyalty_discount_check" CHECK ("loyalty_discount" >= 0);
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD CONSTRAINT "pos_sales_receipts_loyalty_discount_finite_check" CHECK ("loyalty_discount" > '-Infinity'::numeric AND "loyalty_discount" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" DROP CONSTRAINT "pos_sales_receipts_total_identity_check";
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts" ADD CONSTRAINT "pos_sales_receipts_total_identity_check" CHECK ("total" = "subtotal" - "discount_total" - "loyalty_discount");
--> statement-breakpoint
ALTER TABLE "sales_days" ADD COLUMN "loyalty_discount" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_loyalty_discount_check" CHECK ("loyalty_discount" >= 0);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_loyalty_discount_finite_check" CHECK ("loyalty_discount" > '-Infinity'::numeric AND "loyalty_discount" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_loyalty_only_on_pos_receipts_check" CHECK ("source" = 'pos_receipts' OR "loyalty_discount" = 0);
--> statement-breakpoint

-- the sales-day figure lock, with the new figure in its frozen list. Body = 0276's, verbatim, plus the one loyalty_discount line.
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
-- T-734 S4 follow-up: franchise / licence NET SALES subtract the loyalty reward (4910) exactly as the other discounts: "discounts" = senior + pwd + other + loyalty, and net = gross - discounts - comps - refunds.
-- Bodies = 0220 franchise_sales_daily / 0316 licence_sales_daily verbatim plus d."loyalty_discount". The licence FEE (licence_fee_days) stays on GROSS, so no fee moves.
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
			(d."senior_discount" + d."pwd_discount" + d."other_discount" + d."loyalty_discount")::numeric(14,2) AS disc,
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
		(d."senior_discount" + d."pwd_discount" + d."other_discount" + d."loyalty_discount")::numeric(14,2),
		d."comps"::numeric(14,2), d."refunds"::numeric(14,2),
		((d."total_sales" + CASE WHEN d."source" = 'pos_v1_day_feed' THEN coalesce(plat.amount, 0) ELSE 0 END)
			- (d."senior_discount" + d."pwd_discount" + d."other_discount" + d."loyalty_discount") - d."comps" - d."refunds")::numeric(14,2)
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
-- T-734 S4 follow-up: the diner's phone bill shows the loyalty reward. A VIEW of the codes applied (and not yet paid) to the diner's OWN table, in the shape of 0332's bill views: the org filter, the diner's
-- own live participant, nothing but what priceSession reads (kind, value) and the name to show. The role gets no grant on loyalty_redemptions (which also holds the code text).
CREATE VIEW "diner_bill_loyalty" AS
	SELECT r."org_id", r."store_id", r."session_id", r."id", r."reward_name", r."points_cost", r."reward_kind", r."reward_value"
	  FROM "loyalty_redemptions" r
	  JOIN "diner_participants" p ON p."store_id" = r."store_id" AND p."session_id" = r."session_id"
	 WHERE r."org_id" = app_current_org() AND r."status" = 'applied' AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint
GRANT SELECT ON "diner_bill_loyalty" TO "shareat_diner";
--> statement-breakpoint
-- The diner role's rule policy, restored to the union. 0336 re-created brv_diner_customer_only from 0328's list and so dropped the three keys 0332 added (tax.vat_percent, pos.senior_pwd_discount_percent,
-- pos.refill_side_max): the phone's bill could no longer read the rates the till prices with. customer.%, the day-start hour, 0332's three keys and 0336's loyalty.% together.
DROP POLICY brv_diner_customer_only ON business_rule_values;
--> statement-breakpoint
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%' OR key LIKE 'loyalty.%' OR key IN ('pos.business_day_start_hour', 'pos.refill_side_max', 'tax.vat_percent', 'pos.senior_pwd_discount_percent'));
--> statement-breakpoint
-- T-734 S4 follow-up: the Z records the loyalty rewards its receipts took off, beside gross_total. Written once at the close (the table is append-only); the sales day's loyalty_discount is this figure.
-- Every earlier Z holds 0 (no reward existed). A constant default: no rewrite.
ALTER TABLE "pos_day_closes" ADD COLUMN "loyalty_discount" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_day_closes" ADD CONSTRAINT "pos_day_closes_loyalty_discount_check" CHECK ("loyalty_discount" >= 0);
--> statement-breakpoint
ALTER TABLE "pos_day_closes" ADD CONSTRAINT "pos_day_closes_loyalty_discount_finite_check" CHECK ("loyalty_discount" > '-Infinity'::numeric AND "loyalty_discount" < 'Infinity'::numeric);
