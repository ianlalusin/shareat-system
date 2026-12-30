-- 0371 - Menu Cost-Based Pricing Table: per-store per-variant manual cost override, cost-based markup rule,
-- active price source, and variation main-price inheritance flag.
-- Spec: docs/tasks/menu-cost-pricing-ux.md; hand-authored per ADR-012 s5.
-- Journal idx 371, `when` 1818127907084 (= 0370's 1818041507084 + 1 day).
-- No backfill: existing variants default to no rule row (manual pricing, inherit_main_price = true).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "menu_variant_pricing_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
	"store_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"manual_cost" numeric(14,2),
	"cost_rule_mode" text,
	"cost_rule_value" numeric(14,4),
	"active_source" text NOT NULL DEFAULT 'manual',
	"inherit_main_price" boolean NOT NULL DEFAULT true,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	CONSTRAINT "menu_variant_pricing_rules_store_variant_unique" UNIQUE ("store_id", "variant_id"),
	CONSTRAINT "menu_variant_pricing_rules_manual_cost_non_negative_check"
		CHECK ("manual_cost" IS NULL OR "manual_cost" >= 0),
	CONSTRAINT "menu_variant_pricing_rules_manual_cost_finite_check"
		CHECK ("manual_cost" IS NULL OR ("manual_cost" > '-Infinity'::numeric AND "manual_cost" < 'Infinity'::numeric)),
	CONSTRAINT "menu_variant_pricing_rules_mode_check"
		CHECK ("cost_rule_mode" IS NULL OR "cost_rule_mode" IN ('fixed_markup', 'percent_markup')),
	CONSTRAINT "menu_variant_pricing_rules_rule_pair_check"
		CHECK (("cost_rule_mode" IS NULL) = ("cost_rule_value" IS NULL)),
	CONSTRAINT "menu_variant_pricing_rules_cost_rule_value_finite_check"
		CHECK ("cost_rule_value" IS NULL OR ("cost_rule_value" > '-Infinity'::numeric AND "cost_rule_value" < 'Infinity'::numeric)),
	CONSTRAINT "menu_variant_pricing_rules_active_source_check"
		CHECK ("active_source" IN ('cost_rule', 'manual')),
	CONSTRAINT "menu_variant_pricing_rules_store_same_org_fk"
		FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "menu_variant_pricing_rules_variant_same_org_fk"
		FOREIGN KEY ("org_id", "variant_id") REFERENCES "menu_item_variants" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "menu_variant_pricing_rules_updated_by_same_org_fk"
		FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX "menu_variant_pricing_rules_org_store_idx"
	ON "menu_variant_pricing_rules" ("org_id", "store_id");
--> statement-breakpoint

ALTER TABLE "menu_variant_pricing_rules" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE "menu_variant_pricing_rules" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY "menu_variant_pricing_rules_org_isolation"
	ON "menu_variant_pricing_rules"
	FOR ALL
	USING ("org_id" = app_current_org())
	WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON "menu_variant_pricing_rules" TO "shareat_app";
--> statement-breakpoint

RESET lock_timeout;
