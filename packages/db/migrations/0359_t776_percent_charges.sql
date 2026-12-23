-- 0359 - T-776: a store charge can be a percent. docs/tasks/776-percent-charges.md (T-671 S9); hand-authored per ADR-012 s5.
-- Journal idx 359, `when` = 0358's + 86400000.
--
-- WHY. v1 lets a charge be fixed pesos or a percent (POS/src/lib/tax.ts). v2 had pesos only. The percent is of the goods after every discount and reward, before charges
-- (priceSession); the ledger still receives only the final peso amount.
--
-- HOW `amount` STAYS NOT NULL (the smallest safe change). A percent row holds amount = 0 (session: unit_amount) rather than NULL: no existing row changes, every reader keeps
-- a number, and a tablet still running the old bundle prices such a charge 0.00 (recorded by the server's recompute) instead of failing on NULL. The old "> 0" CHECK of each
-- table is replaced, under the same name, by one that requires it for amount rows and requires 0 plus a percent for percent rows.
--
-- RECEIPTS. A percent charge is frozen as qty 1, unit_amount = the final pesos, percent beside it, so amount = qty * unit_amount still holds and refunds, the Z and posting
-- are unchanged. unit_amount may be 0.00 there (a percent of an empty base), and the 100,000 cap is on a typed amount, not on a computed one.
--
-- KIND. A charge never changes kind: a tablet prices it from the kind it cached, so the 0287 update guard refuses it too.
--
-- MIRROR. The 0287 triggers carry value_type and percent from charge_options to every store row. The diner's bill view shows them so the phone prices as the till does.
-- A percent griller charge is refused: the diner app and the griller confirm show one peso price.
--
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with constant defaults (metadata only), CHECK swaps on four small tables, a view and two function replaces.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "charge_options" ADD COLUMN "value_type" text DEFAULT 'amount' NOT NULL;
--> statement-breakpoint
ALTER TABLE "charge_options" ADD COLUMN "percent" numeric(5,2);
--> statement-breakpoint
ALTER TABLE "pos_charge_presets" ADD COLUMN "value_type" text DEFAULT 'amount' NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_charge_presets" ADD COLUMN "percent" numeric(5,2);
--> statement-breakpoint
ALTER TABLE "table_session_charges" ADD COLUMN "value_type" text DEFAULT 'amount' NOT NULL;
--> statement-breakpoint
ALTER TABLE "table_session_charges" ADD COLUMN "percent" numeric(5,2);
--> statement-breakpoint
ALTER TABLE "pos_sales_receipt_charges" ADD COLUMN "percent" numeric(5,2);
--> statement-breakpoint

ALTER TABLE "charge_options" ADD CONSTRAINT "charge_options_value_type_check" CHECK ("value_type" IN ('amount','percent'));
--> statement-breakpoint
ALTER TABLE "charge_options" DROP CONSTRAINT "charge_options_amount_check";
--> statement-breakpoint
ALTER TABLE "charge_options" ADD CONSTRAINT "charge_options_amount_check" CHECK (
	("value_type" = 'amount' AND "percent" IS NULL AND "amount" > 0 AND "amount" <= 100000)
	OR ("value_type" = 'percent' AND "percent" IS NOT NULL AND "percent" > 0 AND "percent" <= 100 AND "amount" = 0 AND NOT "per_unit"));
--> statement-breakpoint
ALTER TABLE "charge_options" ADD CONSTRAINT "charge_options_percent_finite_check" CHECK ("percent" > '-Infinity'::numeric AND "percent" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "charge_options" ADD CONSTRAINT "charge_options_griller_amount_check" CHECK (NOT ("is_griller" AND "value_type" = 'percent'));
--> statement-breakpoint

ALTER TABLE "pos_charge_presets" ADD CONSTRAINT "pos_charge_presets_value_type_check" CHECK ("value_type" IN ('amount','percent'));
--> statement-breakpoint
ALTER TABLE "pos_charge_presets" DROP CONSTRAINT "pos_charge_presets_amount_check";
--> statement-breakpoint
ALTER TABLE "pos_charge_presets" ADD CONSTRAINT "pos_charge_presets_amount_check" CHECK (
	("value_type" = 'amount' AND "percent" IS NULL AND "amount" > 0 AND "amount" <= 100000)
	OR ("value_type" = 'percent' AND "percent" IS NOT NULL AND "percent" > 0 AND "percent" <= 100 AND "amount" = 0 AND NOT "per_unit"));
--> statement-breakpoint
ALTER TABLE "pos_charge_presets" ADD CONSTRAINT "pos_charge_presets_percent_finite_check" CHECK ("percent" > '-Infinity'::numeric AND "percent" < 'Infinity'::numeric);
--> statement-breakpoint

ALTER TABLE "table_session_charges" ADD CONSTRAINT "table_session_charges_value_type_check" CHECK ("value_type" IN ('amount','percent'));
--> statement-breakpoint
ALTER TABLE "table_session_charges" DROP CONSTRAINT "table_session_charges_unit_amount_check";
--> statement-breakpoint
ALTER TABLE "table_session_charges" ADD CONSTRAINT "table_session_charges_unit_amount_check" CHECK (
	("value_type" = 'amount' AND "percent" IS NULL AND "unit_amount" > 0 AND "unit_amount" <= 100000)
	OR ("value_type" = 'percent' AND "percent" IS NOT NULL AND "percent" > 0 AND "percent" <= 100 AND "unit_amount" = 0 AND "qty" = 1));
--> statement-breakpoint
ALTER TABLE "table_session_charges" ADD CONSTRAINT "table_session_charges_percent_finite_check" CHECK ("percent" > '-Infinity'::numeric AND "percent" < 'Infinity'::numeric);
--> statement-breakpoint

ALTER TABLE "pos_sales_receipt_charges" DROP CONSTRAINT "pos_sales_receipt_charges_unit_amount_check";
--> statement-breakpoint
ALTER TABLE "pos_sales_receipt_charges" ADD CONSTRAINT "pos_sales_receipt_charges_unit_amount_check" CHECK (
	("percent" IS NULL AND "unit_amount" > 0 AND "unit_amount" <= 100000)
	OR ("percent" IS NOT NULL AND "percent" > 0 AND "percent" <= 100 AND "unit_amount" >= 0 AND "qty" = 1));
--> statement-breakpoint
ALTER TABLE "pos_sales_receipt_charges" ADD CONSTRAINT "pos_sales_receipt_charges_percent_finite_check" CHECK ("percent" > '-Infinity'::numeric AND "percent" < 'Infinity'::numeric);
--> statement-breakpoint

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
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "charge_options_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
		RAISE EXCEPTION 'A charge option never changes organisation (%).', OLD.id USING ERRCODE = 'restrict_violation';
	END IF;
	IF NEW.name IS DISTINCT FROM OLD.name THEN
		RAISE EXCEPTION 'A charge keeps its name ("%"). To rename it, retire it and add a new one.', OLD.name USING ERRCODE = 'restrict_violation';
	END IF;
	IF NEW.value_type IS DISTINCT FROM OLD.value_type THEN
		RAISE EXCEPTION 'A charge keeps its kind ("%"). Make a new charge instead.', OLD.name USING ERRCODE = 'restrict_violation';
	END IF;
	IF NEW.status = 'retired' AND OLD.status <> 'retired' AND EXISTS (SELECT 1 FROM pos_charge_presets p WHERE p.charge_option_id = OLD.id AND p.status = 'active') THEN
		RAISE EXCEPTION 'The charge "%" is switched on at a store, so it cannot be retired.', OLD.name USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "charge_options_mirror_presets"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	UPDATE pos_charge_presets p SET amount = NEW.amount, per_unit = NEW.per_unit, value_type = NEW.value_type, percent = NEW.percent, updated_at = now()
	WHERE p.org_id = NEW.org_id AND p.charge_option_id = NEW.id AND (p.amount, p.per_unit, p.value_type, p.percent) IS DISTINCT FROM (NEW.amount, NEW.per_unit, NEW.value_type, NEW.percent);
	RETURN NULL;
END;
$fn$;
--> statement-breakpoint
DROP TRIGGER "charge_options_mirror_presets" ON "charge_options";
--> statement-breakpoint
CREATE TRIGGER "charge_options_mirror_presets" AFTER UPDATE OF "amount","per_unit","value_type","percent" ON "charge_options" FOR EACH ROW EXECUTE FUNCTION "charge_options_mirror_presets"();
--> statement-breakpoint

CREATE OR REPLACE VIEW "diner_bill_charges" AS
	SELECT c."org_id", c."store_id", c."session_id", c."id", c."name", c."unit_amount", c."qty", c."status", c."added_at_device", c."value_type", c."percent"
	  FROM "table_session_charges" c
	  JOIN "diner_participants" p ON p."store_id" = c."store_id" AND p."session_id" = c."session_id"
	 WHERE c."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint

GRANT UPDATE ("value_type","percent") ON "charge_options" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("value_type","percent") ON "pos_charge_presets" TO "shareat_app";
