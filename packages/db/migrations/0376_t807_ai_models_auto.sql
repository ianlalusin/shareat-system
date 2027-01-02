-- 0376 - T-807 (docs/tasks/807-ai-model-auto-detect.md S3): the AI hub finds new models by itself. Hand-authored per ADR-012 s5.
-- Journal "when" = 0375's + 86400000 (one day per index).
--
-- WHY: a retired model must never need a code change. The app stores what each provider's list says about a model (name, family, release, retirement),
-- a typed price (both or neither; NULL means the screen still asks), what a model replaced, whether it may replace a retired one by itself (on by default),
-- and when each provider's list was last claimed (so two questions at once read it once) and last actually read (what the screen shows). No new table, no backfill: every new column is NULL or has a default.
-- GRANTS (ADR-012 s5 4a): column-level UPDATE only, as 0284 did. Nothing existing is altered but these added columns.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "ai_models"
	ADD COLUMN "label" text,
	ADD COLUMN "family" text,
	ADD COLUMN "released_at" timestamp with time zone,
	ADD COLUMN "found_at" timestamp with time zone,
	ADD COLUMN "retired_at" timestamp with time zone,
	ADD COLUMN "cents_in" integer,
	ADD COLUMN "cents_out" integer,
	ADD COLUMN "replaces_model" text,
	ADD COLUMN "replaced_at" timestamp with time zone,
	ADD CONSTRAINT "ai_models_label_check" CHECK ("label" IS NULL OR char_length("label") BETWEEN 1 AND 120),
	ADD CONSTRAINT "ai_models_family_check" CHECK ("family" IS NULL OR char_length("family") <= 40),
	ADD CONSTRAINT "ai_models_cents_check" CHECK (("cents_in" IS NULL AND "cents_out" IS NULL) OR ("cents_in" IS NOT NULL AND "cents_out" IS NOT NULL AND "cents_in" BETWEEN 0 AND 100000 AND "cents_out" BETWEEN 0 AND 100000)),
	ADD CONSTRAINT "ai_models_replaces_check" CHECK ("replaces_model" IS NULL OR char_length("replaces_model") <= 80);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "auto_replace" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "ai_provider_keys" ADD COLUMN "models_checked_at" timestamp with time zone,
	ADD COLUMN "models_read_at" timestamp with time zone;
--> statement-breakpoint
GRANT UPDATE ("label", "family", "released_at", "found_at", "retired_at", "cents_in", "cents_out", "replaces_model", "replaced_at") ON "ai_models" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("auto_replace") ON "ai_settings" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("models_checked_at", "models_read_at") ON "ai_provider_keys" TO "shareat_app";
