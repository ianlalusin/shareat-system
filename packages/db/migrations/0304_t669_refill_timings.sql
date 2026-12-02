-- 0304 - T-669 S2: per-store refill TIMINGS on pos_stores. Spec: C:\shareat\669-spec.md (docs/tasks/669); hand-authored per ADR-012 s5.
-- Journal idx 304, `when` = 0299's (T-659, 1811907107084) + 5 x 86400000 = 1812339107084 (the grid; 0300-0303 are other lanes' reserved block, T-668 holds 0302).
--
-- WHY. Ian, 30 Nov 2026: refill pacing is a real setting and ALL THREE values are STORE SCOPED ("store scoped"). v1's numbers (POS sev5_advanced): a table may ask for a
-- refill 60 s after the last one was SERVED; a refill still in the kitchen for 10 min lets it ask again; a first serving still pending after 20 min lets it ask again.
-- Ian, 1 Dec 2026: at the POS this is a WARNING ("Warn staff, let them send"), built in T-670, which reads these values through getRefillTimings. This migration only stores them.
--
-- WHAT IT ADDS to pos_stores (the per-store row; one per store, created on first use). Each is NOT NULL with the company default, so "unset" cannot exist and nothing changes on deploy:
--   refill_cooldown_seconds        integer NOT NULL DEFAULT 60   CHECK 0..600   (0 = no pacing)
--   refill_kitchen_minutes         integer NOT NULL DEFAULT 10   CHECK 1..120
--   refill_first_serving_minutes   integer NOT NULL DEFAULT 20   CHECK 1..120
--   refill_timings_set             boolean NOT NULL DEFAULT false  (true once a manager has saved or copied them: the store-menu checklist reads it; defaults count as "not yet set up")
-- Changes are audited by the domain (audit_log action pos.refill_timings_set), like every other store setting; no history table: the audit row carries before and after.
-- GRANTS (ADR-012 s5 4a). pos_stores has a COLUMN-level UPDATE (0238); it gains these four columns and nothing else.
-- No new table: the RLS registry and the cutover classification are untouched.
-- LOCK BUDGET. lock_timeout 5s first; four ADD COLUMN with constant defaults (metadata only, PG 11+) and three CHECKs on a table of a few rows.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_stores" ADD COLUMN "refill_cooldown_seconds" integer DEFAULT 60 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD COLUMN "refill_kitchen_minutes" integer DEFAULT 10 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD COLUMN "refill_first_serving_minutes" integer DEFAULT 20 NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD COLUMN "refill_timings_set" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD CONSTRAINT "pos_stores_refill_cooldown_check" CHECK ("refill_cooldown_seconds" BETWEEN 0 AND 600);
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD CONSTRAINT "pos_stores_refill_kitchen_check" CHECK ("refill_kitchen_minutes" BETWEEN 1 AND 120);
--> statement-breakpoint
ALTER TABLE "pos_stores" ADD CONSTRAINT "pos_stores_refill_first_serving_check" CHECK ("refill_first_serving_minutes" BETWEEN 1 AND 120);
--> statement-breakpoint
GRANT UPDATE ("refill_cooldown_seconds","refill_kitchen_minutes","refill_first_serving_minutes","refill_timings_set") ON "pos_stores" TO "shareat_app";
