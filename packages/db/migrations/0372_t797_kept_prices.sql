-- 0372 - T-797: the price of a channel an a la carte item is not on sale in, plus the one-off fill for items priced before it.
-- Spec: docs/tasks/797-price-fill.md s1, s3; hand-authored per ADR-012 s5.
-- Journal idx 372, `when` 1818214307084 (= 0371's 1818127907084 + 1 day).
-- Nothing that sells reads the two columns. Grants (SELECT, INSERT, UPDATE) and RLS come from 0371.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "menu_variant_pricing_rules"
	ADD COLUMN "kept_store_price" numeric(14,2),
	ADD COLUMN "kept_online_price" numeric(14,2),
	ADD CONSTRAINT "menu_variant_pricing_rules_kept_store_price_non_negative_check"
		CHECK ("kept_store_price" IS NULL OR "kept_store_price" >= 0),
	ADD CONSTRAINT "menu_variant_pricing_rules_kept_store_price_finite_check"
		CHECK ("kept_store_price" > '-Infinity'::numeric AND "kept_store_price" < 'Infinity'::numeric),
	ADD CONSTRAINT "menu_variant_pricing_rules_kept_online_price_non_negative_check"
		CHECK ("kept_online_price" IS NULL OR "kept_online_price" >= 0),
	ADD CONSTRAINT "menu_variant_pricing_rules_kept_online_price_finite_check"
		CHECK ("kept_online_price" > '-Infinity'::numeric AND "kept_online_price" < 'Infinity'::numeric);
--> statement-breakpoint

-- The tables read and written here are FORCE ROW LEVEL SECURITY, so the backfill runs with row_security off (the 0166 pattern):
-- only a role RLS cannot filter (doadmin in production) can apply it; any other fails loudly (42501) instead of filling nothing.
-- B0372:begin
SET LOCAL row_security = off;
--> statement-breakpoint
WITH "in_force" AS (
	SELECT DISTINCT ON ("store_id", "variant_id", "channel", "daypart_id")
		"org_id", "store_id", "variant_id", "channel", "daypart_id", "withdrawn", "pricing_mode", "amount", "bundle_heads", "created_by"
	FROM "menu_offers"
	WHERE "effective_from" <= now()
	ORDER BY "store_id", "variant_id", "channel", "daypart_id", "effective_from" DESC, "created_at" DESC
), "source" AS (
	SELECT f."org_id", f."store_id", f."variant_id", CASE f."channel" WHEN 'store' THEN 'online' ELSE 'store' END AS "other", f."amount", f."created_by"
	FROM "in_force" f
	JOIN "menu_item_variants" v ON v."id" = f."variant_id"
	JOIN "menu_items" i ON i."id" = v."menu_item_id" AND i."item_type" = 'a_la_carte'
	WHERE f."daypart_id" IS NULL AND NOT f."withdrawn" AND f."pricing_mode" = 'fixed' AND f."amount" IS NOT NULL AND f."bundle_heads" IS NULL
), "target" AS (
	SELECT s.* FROM "source" s
	WHERE NOT EXISTS (
			SELECT 1 FROM "in_force" l
			WHERE l."store_id" = s."store_id" AND l."variant_id" = s."variant_id" AND l."channel" = s."other" AND NOT l."withdrawn")
		AND NOT EXISTS (
			SELECT 1 FROM "menu_offers" later
			WHERE later."store_id" = s."store_id" AND later."variant_id" = s."variant_id" AND later."channel" = s."other"
				AND NOT later."withdrawn" AND later."effective_from" > now())
		AND NOT COALESCE((
			SELECT last."daypart_id" IS NOT NULL OR last."bundle_heads" IS NOT NULL OR (last."pricing_mode" = 'fixed' AND last."amount" IS NOT NULL)
			FROM "menu_offers" last
			WHERE last."store_id" = s."store_id" AND last."variant_id" = s."variant_id" AND last."channel" = s."other"
				AND NOT last."withdrawn" AND last."effective_from" <= now()
			ORDER BY last."effective_from" DESC, last."created_at" DESC
			LIMIT 1), false)
)
INSERT INTO "menu_variant_pricing_rules" ("org_id", "store_id", "variant_id", "kept_store_price", "kept_online_price", "updated_by")
SELECT "org_id", "store_id", "variant_id",
	CASE WHEN "other" = 'store' THEN "amount" END,
	CASE WHEN "other" = 'online' THEN "amount" END,
	"created_by"
FROM "target"
ON CONFLICT ("store_id", "variant_id") DO UPDATE SET
	"kept_store_price" = EXCLUDED."kept_store_price",
	"kept_online_price" = EXCLUDED."kept_online_price",
	"updated_by" = EXCLUDED."updated_by";
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0372:end
--> statement-breakpoint

RESET lock_timeout;
