-- 0374 - T-795: a wholesale order line may be sold by the pack.
-- Spec: docs/tasks/795-item-pack.md s3; hand-authored per ADR-012 s5.
-- Journal idx 374, `when` = 0373's + 1 day. No new table: RLS registry and cutover classification unchanged.
-- quantity and unit stay in the item's base unit; the three columns say how the line was sold. No backfill.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "trade_order_lines"
	ADD COLUMN "pack_unit" text,
	ADD COLUMN "pack_size" numeric(14, 3),
	ADD COLUMN "pack_rate" numeric(14, 2);
--> statement-breakpoint

ALTER TABLE "trade_order_lines"
	ADD CONSTRAINT "trade_order_lines_pack_trio_check"
		CHECK (("pack_unit" IS NULL) = ("pack_size" IS NULL) AND ("pack_unit" IS NULL) = ("pack_rate" IS NULL)) NOT VALID,
	ADD CONSTRAINT "trade_order_lines_pack_unit_check"
		CHECK ("pack_unit" IS NULL OR "pack_unit" IN ('box', 'pack', 'case', 'sack', 'tray', 'dozen')) NOT VALID,
	ADD CONSTRAINT "trade_order_lines_pack_size_check"
		CHECK ("pack_size" IS NULL OR "pack_size" > 0) NOT VALID,
	ADD CONSTRAINT "trade_order_lines_pack_size_finite_check"
		CHECK ("pack_size" > '-Infinity'::numeric and "pack_size" < 'Infinity'::numeric) NOT VALID,
	ADD CONSTRAINT "trade_order_lines_pack_rate_check"
		CHECK ("pack_rate" IS NULL OR "pack_rate" >= 0) NOT VALID,
	ADD CONSTRAINT "trade_order_lines_pack_rate_finite_check"
		CHECK ("pack_rate" > '-Infinity'::numeric and "pack_rate" < 'Infinity'::numeric) NOT VALID,
	ADD CONSTRAINT "trade_order_lines_pack_multiple_check"
		CHECK ("pack_size" IS NULL OR mod("quantity", "pack_size") = 0) NOT VALID;
--> statement-breakpoint

ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_trio_check";
--> statement-breakpoint
ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_unit_check";
--> statement-breakpoint
ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_size_check";
--> statement-breakpoint
ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_rate_check";
--> statement-breakpoint
ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_multiple_check";
--> statement-breakpoint
ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_size_finite_check";
--> statement-breakpoint
ALTER TABLE "trade_order_lines" VALIDATE CONSTRAINT "trade_order_lines_pack_rate_finite_check";
