-- 0350 - T-741 slice S2: the lobby limits become per-store settings and the party cap becomes a business rule. docs/tasks/741-erp-doors-lobby-limits-reasons.md S2; hand-authored per ADR-012 s5.
-- Journal idx 350; `when` = 0348's (1816140707084) + 2 * 86400000 = 1816313507084 (0349 is reserved for T-741 S3, PR #584). Renumber at merge if the order changes.
--
-- WHY. Ian's rule (14 Dec 2026): a business value needs a DB value, an ERP screen, a capability and an audit row. These four were constants in code.
--
-- WHAT IT ADDS (table lobby_stores, edited in the S1 lobby panel under manage_customer_app)
--   checkins_per_ip_hour integer NOT NULL DEFAULT 5   CHECK 1..50   check-ins one network may start per store per hour
--   entry_ttl_hours      integer NOT NULL DEFAULT 3   CHECK 1..12   how long a waiting or called party is kept (and its cookie lives)
--   party_max            integer NOT NULL DEFAULT 30  CHECK 1..30   largest party a check-in or a walk-in may name (30 is the ceiling of lobby_entries.party_size)
-- WHAT IT SEEDS. Business rule `pos.party_size_max` = 200 for every organisation (what the PARTY_SIZE_MAX constant was), exactly as 0338 seeds its rules.
-- GRANTS / RLS. No new table, no grant change: shareat_app keeps table-level UPDATE (0215) and shareat_lobby keeps table-level SELECT (0225), so both read the new columns.
-- LOCK BUDGET. lock_timeout 5s first; three ADD COLUMNs with constant defaults (metadata only on PG 11+), then three CHECKs that scan lobby_stores once (a handful of rows).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "lobby_stores" ADD COLUMN "checkins_per_ip_hour" integer DEFAULT 5 NOT NULL;
--> statement-breakpoint
ALTER TABLE "lobby_stores" ADD COLUMN "entry_ttl_hours" integer DEFAULT 3 NOT NULL;
--> statement-breakpoint
ALTER TABLE "lobby_stores" ADD COLUMN "party_max" integer DEFAULT 30 NOT NULL;
--> statement-breakpoint
ALTER TABLE "lobby_stores" ADD CONSTRAINT "lobby_stores_checkins_per_ip_hour_check" CHECK ("checkins_per_ip_hour" BETWEEN 1 AND 50);
--> statement-breakpoint
ALTER TABLE "lobby_stores" ADD CONSTRAINT "lobby_stores_entry_ttl_hours_check" CHECK ("entry_ttl_hours" BETWEEN 1 AND 12);
--> statement-breakpoint
ALTER TABLE "lobby_stores" ADD CONSTRAINT "lobby_stores_party_max_check" CHECK ("party_max" BETWEEN 1 AND 30);
--> statement-breakpoint
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'pos.party_size_max', 200::numeric, DATE '2000-01-01', NULL, 'Starting value'
FROM "organizations" o;
--> statement-breakpoint
SET LOCAL row_security = on;
--> statement-breakpoint
RESET lock_timeout;
