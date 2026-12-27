-- 0368 - DEF-1085: a store charge marked "Service charge for staff" posts to 2160 (float), not 4500 (other income).
-- Bible rows 134, 135, 612; hand-authored per ADR-012 s5.
-- Journal idx 368; `when` = 0367's (1817782307084) + 86400000 = 1817868707084.
--
-- WHY. Today pos/day-close.ts puts every store charge into sales_days.other_charges (4500); service_charge (2160) is always 0.
-- RA 11360 requires 100% of a service charge collected for staff to be held as a float at 2160 and distributed to staff, never income.
-- Nothing is switched on here (row 612): every existing row defaults to false / 0, so behaviour for unmarked charges is unchanged.
--
-- WHAT IT ADDS (all additive with constant defaults, no table rewrite):
--   charge_options.is_service_charge          boolean NOT NULL DEFAULT false. Set by manage_menu (same as other edits on charge_options).
--   pos_charge_presets.is_service_charge      boolean NOT NULL DEFAULT false. Mirrored from charge_options by the 0287/0359 triggers.
--   table_session_charges.is_service_charge   boolean NOT NULL DEFAULT false. Snapshotted when added; frozen by table_session_charges_guard.
--   pos_sales_receipt_charges.is_service_charge boolean NOT NULL DEFAULT false. Snapshotted onto the receipt; append-only.
--   pos_refunds.service_charge_refunded       numeric(14,2) NOT NULL DEFAULT 0. Finite, 0 <= service_charge_refunded <= charges_amount.
--   sales_days.service_charge_refunded        numeric(14,2) NOT NULL DEFAULT 0. Finite, >= 0, only on source = 'pos_receipts'. Frozen by sales_days_check_figure_lock.
--
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with constant defaults (metadata only), CHECKs on small tables, three function replaces, one trigger replace.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "charge_options" ADD COLUMN "is_service_charge" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_charge_presets" ADD COLUMN "is_service_charge" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "table_session_charges" ADD COLUMN "is_service_charge" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_sales_receipt_charges" ADD COLUMN "is_service_charge" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

ALTER TABLE "pos_refunds" ADD COLUMN "service_charge_refunded" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_refunds" ADD CONSTRAINT "pos_refunds_service_charge_refunded_check" CHECK ("service_charge_refunded" >= 0 AND "service_charge_refunded" <= "charges_amount");
--> statement-breakpoint
ALTER TABLE "pos_refunds" ADD CONSTRAINT "pos_refunds_service_charge_refunded_finite_check" CHECK ("service_charge_refunded" > '-Infinity'::numeric AND "service_charge_refunded" < 'Infinity'::numeric);
--> statement-breakpoint

ALTER TABLE "sales_days" ADD COLUMN "service_charge_refunded" numeric(14,2) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_service_charge_refunded_check" CHECK ("service_charge_refunded" >= 0);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_service_charge_refunded_finite_check" CHECK ("service_charge_refunded" > '-Infinity'::numeric AND "service_charge_refunded" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_sc_refunded_only_on_pos_receipts_check" CHECK ("source" = 'pos_receipts' OR "service_charge_refunded" = 0);
--> statement-breakpoint

-- Mirror is_service_charge from charge_options to pos_charge_presets (body = 0359 verbatim, plus is_service_charge).
CREATE OR REPLACE FUNCTION "pos_charge_presets_mirror_option"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
DECLARE
	o record;
BEGIN
	IF TG_OP = 'UPDATE' AND NEW.charge_option_id IS DISTINCT FROM OLD.charge_option_id THEN
		RAISE EXCEPTION 'A store charge stays on its charge option (preset %).', OLD.id USING ERRCODE = 'restrict_violation';
	END IF;
	SELECT c.* INTO o FROM charge_options c WHERE c.org_id = NEW.org_id AND c.id = NEW.charge_option_id FOR SHARE;
	IF NOT FOUND THEN
		RETURN NEW; -- the composite FK raises
	END IF;
	IF NEW.status = 'active' AND o.status = 'retired' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
		RAISE EXCEPTION 'The charge "%" is retired and cannot be switched on.', o.name USING ERRCODE = 'restrict_violation';
	END IF;
	NEW.name := o.name;
	NEW.amount := o.amount;
	NEW.per_unit := o.per_unit;
	NEW.value_type := o.value_type;
	NEW.percent := o.percent;
	NEW.is_service_charge := o.is_service_charge;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "charge_options_mirror_presets"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	UPDATE pos_charge_presets p SET amount = NEW.amount, per_unit = NEW.per_unit, value_type = NEW.value_type, percent = NEW.percent, is_service_charge = NEW.is_service_charge, updated_at = now()
	WHERE p.org_id = NEW.org_id AND p.charge_option_id = NEW.id AND (p.amount, p.per_unit, p.value_type, p.percent, p.is_service_charge) IS DISTINCT FROM (NEW.amount, NEW.per_unit, NEW.value_type, NEW.percent, NEW.is_service_charge);
	RETURN NULL;
END;
$fn$;
--> statement-breakpoint
DROP TRIGGER "charge_options_mirror_presets" ON "charge_options";
--> statement-breakpoint
CREATE TRIGGER "charge_options_mirror_presets" AFTER UPDATE OF "amount","per_unit","value_type","percent","is_service_charge" ON "charge_options" FOR EACH ROW EXECUTE FUNCTION "charge_options_mirror_presets"();
--> statement-breakpoint

-- sales_days figure lock: body = 0337 verbatim, plus service_charge_refunded in the frozen list.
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

GRANT UPDATE ("is_service_charge") ON "charge_options" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("is_service_charge") ON "pos_charge_presets" TO "shareat_app";
--> statement-breakpoint

RESET lock_timeout;
