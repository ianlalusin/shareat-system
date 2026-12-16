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
-- NOT CHANGED: pos_day_closes (the Z reads the receipts; its loyalty figure is the Reading field the sales day is built from), pos_sales_receipt_line_discounts and the line-discount kinds
-- (a reward is bill-level, not on a line), and the franchise / licence net-sales functions (they show senior + pwd + other as "discounts"; a licence fee is on GROSS, so no fee moves).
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
