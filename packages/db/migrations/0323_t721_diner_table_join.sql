-- 0323 - T-721 (diner app slice C1): a diner joins an open dine-in table by a 6-character code or a QR. Spec: docs/tasks/721-diner-table-join.md. Hand-authored per ADR-012 s5.
-- Journal idx 323 (0322 is T-725); `when` = 0322's (1813894307084) + 1 x 86400000 = 1813980707084.
--
-- WHAT IT ADDS
--   diner_join_codes    one row per issued table code; LIVE while ended_at is null. One live code per session and one live (org, code), both held by partial unique
--                       indexes. `version` counts the session's re-issues; the QR carries it.
--   diner_participants  one row per joined DEVICE (an HMAC of the device cookie; a diner has no person row). Revoked on a re-issue; device and ip hashes nulled 24 h
--                       after the table closes (the lobby purge job).
--   shareat_diner       a NOLOGIN role like shareat_lobby (0225): the public diner routes of apps/customer run as it (packages/db/src/rls/principal.ts withDinerPrincipal).
-- GRANTS to shareat_diner (pinned exactly by packages/db/tests/integration/t721-diner-role.test.ts; a table added later is invisible to it until a migration says so):
--   stores                SELECT (id, org_id, code, name)
--   pos_stores            SELECT (id, org_id, store_id, mode)                      -- only whether the new POS is test or live
--   table_sessions        SELECT (id, org_id, store_id, stand_id, mode, status, heads_cashier, heads_server)   -- no line, no opener, no void reason
--   pos_stands            SELECT (id, org_id, store_id, number, name)              -- the table's label
--   diner_join_codes      SELECT
--   diner_participants    SELECT, INSERT, UPDATE (ip_hash)
--   business_rule_values  SELECT (id, org_id, key, value, effective_from, created_at)   -- customer.app_enabled for the join check; ROW-limited to key LIKE 'customer.%' by the restrictive policy below
-- Nothing else: no table_session_lines, no persons, no sales, no journal, no audit log, no DELETE, no function or sequence grant, no default privilege.
-- GRANTS to shareat_app: diner_join_codes SELECT, INSERT (default) and UPDATE (ended_at, end_reason) -- the code is ended, never edited or deleted;
--   diner_participants SELECT, INSERT (default) and UPDATE (revoked_at, device_hash, ip_hash, purged_at) -- revoked on a re-issue, personal columns nulled by the purge.
-- RLS: both tables org_id = app_current_org(), ENABLE + FORCE; the diner role gets the org from app.org_id exactly as the staff role does (the policy has no TO clause).
-- Composite same-org FKs from birth: stores and persons by (org_id, x); the session and the pairing by (store_id, x).
-- LOCK BUDGET: lock_timeout 5s first; two new empty tables, one CREATE ROLE, GRANTs (catalog updates only). Nothing is rewritten or scanned.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "diner_join_codes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"code" text NOT NULL,
	"version" integer NOT NULL,
	"issued_by" uuid NOT NULL,
	"issued_on_pairing_id" uuid,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "diner_join_codes_code_check" CHECK ("code" ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$'),
	CONSTRAINT "diner_join_codes_version_check" CHECK ("version" >= 1),
	CONSTRAINT "diner_join_codes_expiry_check" CHECK ("expires_at" > "issued_at"),
	CONSTRAINT "diner_join_codes_end_shape_check" CHECK (("ended_at" IS NULL) = ("end_reason" IS NULL)),
	CONSTRAINT "diner_join_codes_end_reason_check" CHECK ("end_reason" IS NULL OR "end_reason" IN ('reissued', 'session_closed', 'expired', 'cleared'))
);
--> statement-breakpoint
CREATE TABLE "diner_participants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"join_version" integer NOT NULL,
	"device_hash" text,
	"ip_hash" text,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	CONSTRAINT "diner_participants_version_check" CHECK ("join_version" >= 1),
	CONSTRAINT "diner_participants_purge_shape_check" CHECK ("purged_at" IS NULL OR ("device_hash" IS NULL AND "ip_hash" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_issued_by_persons_id_fk" FOREIGN KEY ("issued_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_session_same_store_fk" FOREIGN KEY ("store_id", "session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_issued_by_same_org_fk" FOREIGN KEY ("org_id", "issued_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" ADD CONSTRAINT "diner_join_codes_pairing_same_store_fk" FOREIGN KEY ("store_id", "issued_on_pairing_id") REFERENCES "pos_tablet_pairings" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_participants" ADD CONSTRAINT "diner_participants_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_participants" ADD CONSTRAINT "diner_participants_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_participants" ADD CONSTRAINT "diner_participants_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "diner_participants" ADD CONSTRAINT "diner_participants_session_same_store_fk" FOREIGN KEY ("store_id", "session_id") REFERENCES "table_sessions" ("store_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "diner_join_codes_live_code_key" ON "diner_join_codes" ("org_id", "code") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "diner_join_codes_live_session_key" ON "diner_join_codes" ("session_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "diner_join_codes_session_version_key" ON "diner_join_codes" ("session_id", "version");
--> statement-breakpoint
CREATE INDEX "diner_join_codes_store_live_idx" ON "diner_join_codes" ("store_id", "expires_at") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "diner_participants_live_device_key" ON "diner_participants" ("session_id", "device_hash") WHERE "revoked_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "diner_participants_session_idx" ON "diner_participants" ("session_id");
--> statement-breakpoint

ALTER TABLE "diner_join_codes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "diner_join_codes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "diner_join_codes_org_isolation" ON "diner_join_codes" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "diner_participants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "diner_participants" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "diner_participants_org_isolation" ON "diner_participants" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

GRANT SELECT, INSERT ON "diner_join_codes", "diner_participants" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("ended_at", "end_reason") ON "diner_join_codes" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("revoked_at", "device_hash", "ip_hash", "purged_at") ON "diner_participants" TO "shareat_app";
--> statement-breakpoint

DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shareat_diner') THEN
		CREATE ROLE "shareat_diner" NOLOGIN;
	END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "code", "name") ON "stores" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "mode") ON "pos_stores" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "stand_id", "mode", "status", "heads_cashier", "heads_server") ON "table_sessions" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "store_id", "number", "name") ON "pos_stands" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "org_id", "key", "value", "effective_from", "created_at") ON "business_rule_values" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ON "diner_join_codes" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT, INSERT ON "diner_participants" TO "shareat_diner";
--> statement-breakpoint
GRANT UPDATE ("ip_hash") ON "diner_participants" TO "shareat_diner";
--> statement-breakpoint

-- Same reason as 0225: production's login is a member of shareat_app only, so it needs SET (not INHERIT) on the diner role.
GRANT "shareat_diner" TO "shareat_app" WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint

-- The column grant above stops the role reading other COLUMNS; this stops it reading other ROWS. A diner route that is ever tricked into running a query can see customer.* rules only, never a payroll or pricing rule.
-- RESTRICTIVE = ANDed with the existing org isolation policy, and TO shareat_diner = no effect on staff roles.
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%');
