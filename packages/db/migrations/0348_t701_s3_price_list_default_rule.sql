-- 0348 - T-701 slice S3: a price list gets a LIST DEFAULT rule. docs/tasks/701-one-prices-page.md R5; hand-authored per ADR-012 s5.
-- Journal idx 348; `when` = 0347's (1816054307084) + 86400000 = 1816140707084. Renumber at merge if another migration lands first.
--
-- WHY. Ian, 11 Dec 2026: a price list is a name + a rule; per-item rows are optional exceptions. An item with no row on the list is priced by the list's default rule
-- (Fixed peso, or Cost + peso, or Cost + percent), so a new setup can never leave an item unpriced.
--
-- WHAT IT ADDS (table price_lists)
--   default_mode text    NULL  fixed | fixed_markup | percent_markup (the three words of item_pricing and price_list_items)
--   default_rate numeric(14,4) NULL  the ONE figure the mode uses: pesos for fixed / fixed_markup, a percent for percent_markup. Negative is a discount on a markup mode.
--   price_lists_default_rule_all_or_none_check: both set or both NULL. Existing lists keep both NULL ("No rule yet") and keep working from their item rows.
--   price_lists_default_rule_shape_check: mode is one of the three; a fixed price is >= 0; a peso figure has at most 2 decimals.
--   price_lists_default_rate_finite_check: the figure is finite (the T-371 form every numeric column carries).
-- GRANTS / RLS. price_lists was created before 0169; table-level UPDATE comes from 0011's default privileges, nothing added. Existing policies cover every column. No new table.
-- LOCK BUDGET. lock_timeout 5s first; two nullable ADD COLUMNs (metadata only), then three CHECKs that scan price_lists once (a few rows).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "price_lists" ADD COLUMN "default_mode" text;
--> statement-breakpoint
ALTER TABLE "price_lists" ADD COLUMN "default_rate" numeric(14, 4);
--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_default_rule_all_or_none_check" CHECK (("default_mode" IS NULL) = ("default_rate" IS NULL));
--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_default_rate_finite_check" CHECK ("default_rate" > '-Infinity'::numeric AND "default_rate" < 'Infinity'::numeric);
--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_default_rule_shape_check" CHECK (
  "default_mode" IS NULL OR (
    "default_mode" IN ('fixed', 'fixed_markup', 'percent_markup')
    AND ("default_mode" <> 'fixed' OR "default_rate" >= 0)
    AND ("default_mode" = 'percent_markup' OR "default_rate" = round("default_rate", 2))
  )
);
