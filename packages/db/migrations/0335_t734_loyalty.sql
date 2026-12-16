-- 0335 - T-734: loyalty (Sharelebrator) in v2 - members, rewards, the points ledger, held codes, the card linked to a bill. Spec: docs/tasks/734-loyalty-c8.md S1. Hand-authored per ADR-012 s5.
-- Journal idx 333 (a gap after 0328 is legitimate, ADR-012 s5.1; 0329-0332 are other lanes' numbers; BOSS renumbers at merge). `when` = 0328's (1814412707084) + 5 x 86400000 = 1814844707084.
-- The capability list inside log_break_glass_approval below is restated from 0331's (0327's plus manage_diner_feedback) plus the three loyalty capabilities (the T-398 S6 pin test fails until the list equals CAPABILITIES);
-- whichever migration merges last must carry every capability of the ones before it.
--
-- WHAT IT ADDS
--   loyalty_members          one row per member: a person (phone identity lives in person_identities), name, optional email / address / birthday, consent, status, source, last activity.
--   loyalty_member_logins    the sign-in secret: scrypt hash (or ONE v1 bcrypt hash carried over until the first sign-in), and a must-change flag for a manager's temporary password.
--   loyalty_login_attempts   failed sign-in counters per (phone hash | address hash): the pin_attempts pattern. Keys are HMACs, never a phone.
--   loyalty_rewards          the catalogue: points cost, fixed pesos off or percent off, per-visit limit, per-store cap. loyalty_reward_stores: no rows = every store; offered=false = a store's opt-out.
--   loyalty_store_switches   the per-store on/off. No row = off.
--   loyalty_redemptions      a code: reward snapshot, 6 characters (unique among HELD codes of the org), the table session, status held | applied | released | cancelled. Expiry is DERIVED.
--   loyalty_ledger           APPEND-ONLY, signed points per kind. The balance is SUM(points); there is no balance column (DEF-075).
--   loyalty_session_links    the card linked to a table session (one member per session).
--   manage_loyalty, view_loyalty_members (admin by role), adjust_loyalty_points (owner only; OWNER BACKFILL B0335 below) and log_break_glass_approval re-created with the capability list.
-- No foreign key on session_id / receipt_id anywhere: table sessions and receipts are purged at cutover and loyalty is class keep (spec ruling 17).
-- GRANTS to shareat_app: ledger SELECT, INSERT (append-only); members, redemptions, rewards, switches, reward stores, attempts, logins, links get the UPDATE/DELETE the code needs, nothing wider.
-- RLS: every table org_id = app_current_org(), ENABLE + FORCE. Composite same-org FKs from birth.
-- LOCK BUDGET: lock_timeout 5s first; new empty tables, one trigger function, one function replaced. Nothing on a large table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "loyalty_members" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"address" text,
	"birthday" date,
	"consented_at" timestamp with time zone,
	"consent_version" text,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "loyalty_members_status_check" CHECK ("status" IN ('active', 'deleted')),
	CONSTRAINT "loyalty_members_source_check" CHECK ("source" IN ('app', 'cashier', 'v1_replay', 'v1_legacy_unclaimed')),
	CONSTRAINT "loyalty_members_name_check" CHECK ("status" = 'deleted' OR length(btrim("display_name")) BETWEEN 1 AND 120),
	CONSTRAINT "loyalty_members_deleted_shape_check" CHECK (("status" = 'deleted') = ("deleted_at" IS NOT NULL) AND ("status" = 'active' OR ("email" IS NULL AND "address" IS NULL AND "birthday" IS NULL)))
);
--> statement-breakpoint
CREATE TABLE "loyalty_member_logins" (
	"member_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"password_hash" text,
	"v1_bcrypt_hash" text,
	"must_change" boolean DEFAULT false NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_member_logins_one_secret_check" CHECK ("password_hash" IS NOT NULL OR "v1_bcrypt_hash" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "loyalty_login_attempts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key_hash" text NOT NULL,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"window_started_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_login_attempts_key" UNIQUE ("org_id", "kind", "key_hash"),
	CONSTRAINT "loyalty_login_attempts_kind_check" CHECK ("kind" IN ('phone', 'ip')),
	CONSTRAINT "loyalty_login_attempts_count_check" CHECK ("fail_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "loyalty_rewards" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"points_cost" integer NOT NULL,
	"kind" text NOT NULL,
	"value" numeric(12, 2) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"image_file_id" uuid,
	"max_per_visit" integer DEFAULT 1 NOT NULL,
	"max_claims_per_store" integer,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_rewards_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
	CONSTRAINT "loyalty_rewards_cost_check" CHECK ("points_cost" > 0),
	CONSTRAINT "loyalty_rewards_kind_check" CHECK ("kind" IN ('fixed', 'percent')),
	CONSTRAINT "loyalty_rewards_value_finite_check" CHECK ("value" > '-Infinity'::numeric AND "value" < 'Infinity'::numeric),
	CONSTRAINT "loyalty_rewards_value_check" CHECK (("kind" = 'fixed' AND "value" > 0) OR ("kind" = 'percent' AND "value" BETWEEN 1 AND 100)),
	CONSTRAINT "loyalty_rewards_per_visit_check" CHECK ("max_per_visit" >= 1),
	CONSTRAINT "loyalty_rewards_store_cap_check" CHECK ("max_claims_per_store" IS NULL OR "max_claims_per_store" > 0)
);
--> statement-breakpoint
CREATE TABLE "loyalty_reward_stores" (
	"reward_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"offered" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_reward_stores_pk" UNIQUE ("reward_id", "store_id")
);
--> statement-breakpoint
CREATE TABLE "loyalty_store_switches" (
	"store_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loyalty_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"reward_id" uuid NOT NULL,
	"reward_name" text NOT NULL,
	"points_cost" integer NOT NULL,
	"reward_kind" text NOT NULL,
	"reward_value" numeric(12, 2) NOT NULL,
	"code" text NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone,
	"applied_by" uuid,
	"spent_at" timestamp with time zone,
	"receipt_id" uuid,
	"discount_centavos" integer,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_redemptions_code_check" CHECK ("code" ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$'),
	CONSTRAINT "loyalty_redemptions_status_check" CHECK ("status" IN ('held', 'applied', 'released', 'cancelled')),
	CONSTRAINT "loyalty_redemptions_reward_value_finite_check" CHECK ("reward_value" > '-Infinity'::numeric AND "reward_value" < 'Infinity'::numeric),
	CONSTRAINT "loyalty_redemptions_cost_check" CHECK ("points_cost" > 0),
	CONSTRAINT "loyalty_redemptions_kind_check" CHECK ("reward_kind" IN ('fixed', 'percent')),
	CONSTRAINT "loyalty_redemptions_applied_shape_check" CHECK (("status" = 'applied') = ("applied_at" IS NOT NULL AND "applied_by" IS NOT NULL AND "discount_centavos" IS NOT NULL) OR "status" = 'released'),
	CONSTRAINT "loyalty_redemptions_spent_shape_check" CHECK (("spent_at" IS NULL) = ("receipt_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "loyalty_ledger" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"points" integer NOT NULL,
	"store_id" uuid,
	"session_id" uuid,
	"receipt_id" uuid,
	"redemption_id" uuid,
	"reason" text,
	"shortfall" integer DEFAULT 0 NOT NULL,
	"actor_person_id" uuid,
	"replay_link_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_ledger_kind_check" CHECK ("kind" IN ('earn', 'redeem', 'reverse_earn', 'return_redeem', 'adjust', 'transfer_in', 'transfer_out', 'v1_opening', 'v1_sync')),
	CONSTRAINT "loyalty_ledger_sign_check" CHECK (("kind" IN ('earn', 'return_redeem', 'transfer_in') AND "points" > 0) OR ("kind" IN ('redeem', 'transfer_out') AND "points" < 0) OR ("kind" = 'reverse_earn' AND "points" <= 0) OR ("kind" IN ('adjust', 'v1_sync') AND "points" <> 0) OR ("kind" = 'v1_opening' AND "points" >= 0)),
	CONSTRAINT "loyalty_ledger_adjust_reason_check" CHECK ("kind" <> 'adjust' OR ("reason" IS NOT NULL AND length(btrim("reason")) >= 3)),
	CONSTRAINT "loyalty_ledger_shortfall_check" CHECK ("shortfall" >= 0 AND ("shortfall" = 0 OR "kind" = 'reverse_earn') AND ("kind" <> 'reverse_earn' OR "points" < 0 OR "shortfall" > 0))
);
--> statement-breakpoint
CREATE TABLE "loyalty_session_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"link_source" text NOT NULL,
	"linked_by_person" uuid,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_session_links_by_check" CHECK ("link_source" IN ('diner', 'cashier')),
	CONSTRAINT "loyalty_session_links_cashier_person_check" CHECK (("link_source" = 'cashier') = ("linked_by_person" IS NOT NULL))
);
--> statement-breakpoint

-- Keys, same-org FKs (composite, from birth) and the unique targets they need.
ALTER TABLE "loyalty_members" ADD CONSTRAINT "loyalty_members_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_members" ADD CONSTRAINT "loyalty_members_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "loyalty_members" ADD CONSTRAINT "loyalty_members_person_key" UNIQUE ("person_id");
--> statement-breakpoint
ALTER TABLE "loyalty_members" ADD CONSTRAINT "loyalty_members_person_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_member_logins" ADD CONSTRAINT "loyalty_member_logins_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_member_logins" ADD CONSTRAINT "loyalty_member_logins_member_same_org_fk" FOREIGN KEY ("org_id", "member_id") REFERENCES "loyalty_members" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_login_attempts" ADD CONSTRAINT "loyalty_login_attempts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_rewards" ADD CONSTRAINT "loyalty_rewards_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_rewards" ADD CONSTRAINT "loyalty_rewards_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "loyalty_rewards" ADD CONSTRAINT "loyalty_rewards_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_rewards" ADD CONSTRAINT "loyalty_rewards_image_same_org_fk" FOREIGN KEY ("org_id", "image_file_id") REFERENCES "stored_files" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_reward_stores" ADD CONSTRAINT "loyalty_reward_stores_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_reward_stores" ADD CONSTRAINT "loyalty_reward_stores_reward_same_org_fk" FOREIGN KEY ("org_id", "reward_id") REFERENCES "loyalty_rewards" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_reward_stores" ADD CONSTRAINT "loyalty_reward_stores_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_store_switches" ADD CONSTRAINT "loyalty_store_switches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_store_switches" ADD CONSTRAINT "loyalty_store_switches_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_store_switches" ADD CONSTRAINT "loyalty_store_switches_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ADD CONSTRAINT "loyalty_redemptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ADD CONSTRAINT "loyalty_redemptions_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ADD CONSTRAINT "loyalty_redemptions_member_same_org_fk" FOREIGN KEY ("org_id", "member_id") REFERENCES "loyalty_members" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ADD CONSTRAINT "loyalty_redemptions_reward_same_org_fk" FOREIGN KEY ("org_id", "reward_id") REFERENCES "loyalty_rewards" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ADD CONSTRAINT "loyalty_redemptions_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ADD CONSTRAINT "loyalty_redemptions_applied_by_same_org_fk" FOREIGN KEY ("org_id", "applied_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_member_same_org_fk" FOREIGN KEY ("org_id", "member_id") REFERENCES "loyalty_members" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_redemption_same_org_fk" FOREIGN KEY ("org_id", "redemption_id") REFERENCES "loyalty_redemptions" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_actor_same_org_fk" FOREIGN KEY ("org_id", "actor_person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" ADD CONSTRAINT "loyalty_session_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" ADD CONSTRAINT "loyalty_session_links_session_key" UNIQUE ("session_id");
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" ADD CONSTRAINT "loyalty_session_links_member_same_org_fk" FOREIGN KEY ("org_id", "member_id") REFERENCES "loyalty_members" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" ADD CONSTRAINT "loyalty_session_links_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" ADD CONSTRAINT "loyalty_session_links_person_same_org_fk" FOREIGN KEY ("org_id", "linked_by_person") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint

CREATE INDEX "loyalty_members_org_activity_idx" ON "loyalty_members" ("org_id", "last_activity_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_redemptions_live_code_key" ON "loyalty_redemptions" ("org_id", "code") WHERE "status" = 'held';
--> statement-breakpoint
CREATE INDEX "loyalty_redemptions_member_idx" ON "loyalty_redemptions" ("member_id", "status");
--> statement-breakpoint
CREATE INDEX "loyalty_redemptions_session_idx" ON "loyalty_redemptions" ("session_id");
--> statement-breakpoint
CREATE INDEX "loyalty_redemptions_store_reward_idx" ON "loyalty_redemptions" ("store_id", "reward_id") WHERE "status" IN ('held', 'applied');
--> statement-breakpoint
CREATE INDEX "loyalty_ledger_member_idx" ON "loyalty_ledger" ("member_id", "created_at");
--> statement-breakpoint
CREATE INDEX "loyalty_ledger_receipt_idx" ON "loyalty_ledger" ("receipt_id", "kind") WHERE "receipt_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_ledger_one_earn_per_receipt_key" ON "loyalty_ledger" ("receipt_id") WHERE "kind" = 'earn';
--> statement-breakpoint
CREATE INDEX "loyalty_session_links_member_idx" ON "loyalty_session_links" ("member_id");
--> statement-breakpoint

-- The ledger is append-only: a correction is a new, opposite row (ruling 5). An UPDATE is refused outright; a DELETE is refused outright (the 3-year delete job and the replay wipe, S5/S6, add their own controlled path in their own migration).
CREATE FUNCTION "loyalty_ledger_append_only"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
	RAISE EXCEPTION 'loyalty_ledger is append-only: % is not permitted. A correction is a new, opposite row.', TG_OP;
END;
$fn$;
--> statement-breakpoint
CREATE TRIGGER "loyalty_ledger_append_only_trg" BEFORE UPDATE OR DELETE ON "loyalty_ledger" FOR EACH ROW EXECUTE FUNCTION "loyalty_ledger_append_only"();
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ENABLE ALWAYS TRIGGER "loyalty_ledger_append_only_trg";
--> statement-breakpoint

ALTER TABLE "loyalty_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_members_org_isolation" ON "loyalty_members" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_member_logins" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_member_logins" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_member_logins_org_isolation" ON "loyalty_member_logins" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_login_attempts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_login_attempts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_login_attempts_org_isolation" ON "loyalty_login_attempts" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_rewards" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_rewards" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_rewards_org_isolation" ON "loyalty_rewards" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_reward_stores" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_reward_stores" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_reward_stores_org_isolation" ON "loyalty_reward_stores" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_store_switches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_store_switches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_store_switches_org_isolation" ON "loyalty_store_switches" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_redemptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_redemptions_org_isolation" ON "loyalty_redemptions" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_ledger_org_isolation" ON "loyalty_ledger" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "loyalty_session_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "loyalty_session_links_org_isolation" ON "loyalty_session_links" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

-- Born SELECT + INSERT for shareat_app (0169). Added: what the code UPDATEs or DELETEs. The ledger gets neither.
GRANT SELECT, INSERT ON "loyalty_members", "loyalty_member_logins", "loyalty_login_attempts", "loyalty_rewards", "loyalty_reward_stores", "loyalty_store_switches", "loyalty_redemptions", "loyalty_ledger", "loyalty_session_links" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ON "loyalty_members", "loyalty_member_logins", "loyalty_login_attempts", "loyalty_rewards", "loyalty_reward_stores", "loyalty_store_switches", "loyalty_session_links" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("status", "applied_at", "applied_by", "spent_at", "receipt_id", "discount_centavos", "ended_at") ON "loyalty_redemptions" TO "shareat_app";
--> statement-breakpoint
GRANT DELETE ON "loyalty_session_links", "loyalty_member_logins", "loyalty_login_attempts", "loyalty_reward_stores" TO "shareat_app";
--> statement-breakpoint

-- The owner BACKFILL for adjust_loyalty_points, the eleventh super-admin-only capability (same shape and reasoning as B0327): SUPER_ADMIN_ONLY_CAPABILITIES is materialised as person_grants once, at
-- createFirstAdmin, so an organisation created before today holds ten. Every existing OWNER (an active admin holding all TEN current super-admin-only grants) is granted the eleventh. Idempotent.
-- Test: packages/db/tests/integration/t734-loyalty-backfill.test.ts runs the block between the B0335 markers in a rolled-back transaction.
-- B0335:begin
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "person_grants" ("person_id", "grant_name", "granted_by", "grant_source")
SELECT g."person_id", 'adjust_loyalty_points', NULL, 'owner'
  FROM "person_grants" g
 WHERE g."revoked_at" IS NULL
   AND g."grant_name" IN ('approve_item', 'post_journal_entry', 'cross_org_access', 'view_franchise_sales', 'unlink_store_from_pos', 'verify_own_sales_day', 'add_menu_item', 'pair_menu_dayparts', 'manage_ai_hub', 'manage_vouchers')
   AND EXISTS (SELECT 1 FROM "person_roles" r
                WHERE r."person_id" = g."person_id" AND r."role" = 'admin' AND r."revoked_at" IS NULL)
   AND NOT EXISTS (SELECT 1 FROM "person_grants" u
                    WHERE u."person_id" = g."person_id" AND u."grant_name" = 'adjust_loyalty_points'
                      AND u."revoked_at" IS NULL AND u."store_id" IS NULL)
 GROUP BY g."person_id"
HAVING count(DISTINCT g."grant_name") = 10;
--> statement-breakpoint
SET LOCAL row_security = on;
-- B0335:end
--> statement-breakpoint

-- T-398 S6 pin: the capability list inside log_break_glass_approval must equal CAPABILITIES; T-734 adds manage_loyalty, view_loyalty_members and adjust_loyalty_points. Body identical to 0331 otherwise (grants survive CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION "log_break_glass_approval"("p_person" uuid, "p_capability" text, "p_store" uuid) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_agreement uuid;
	v_org uuid;
	v_franchisor uuid;
	v_name text;
	v_store uuid;
BEGIN
	IF p_person IS NULL THEN
		RETURN false;
	END IF;
	SELECT f."id", f."org_id", f."franchisor_org_id" INTO v_agreement, v_org, v_franchisor FROM "franchise_agreements" f WHERE f."franchisor_person_id" = p_person;
	IF NOT FOUND OR v_org IS DISTINCT FROM app_current_org() THEN
		RETURN false;
	END IF;
	-- Only the franchisor's own person logs his own approval: the caller's signed-in person must BE p_person (audit A1). Nobody else can write a row in his name.
	IF nullif(current_setting('app.person_id', true), '')::uuid IS DISTINCT FROM p_person THEN
		RAISE EXCEPTION 'Only the franchisor person himself can log his own approval.' USING ERRCODE = '42501';
	END IF;
	IF p_capability IS NULL OR NOT (p_capability = ANY (ARRAY[
		'record_sale', 'submit_sales_day', 'verify_sales_day', 'void_sales_day',
		'record_statutory_discount', 'void_statutory_discount', 'approve_pos_correction', 'accept_remittance',
		'record_till_count', 'resolve_till_variance', 'transfer_funds', 'create_expense',
		'edit_own_expense', 'edit_any_expense', 'void_expense', 'approve_expense',
		'record_stock_movement', 'adjust_inventory', 'record_wastage', 'charge_staff_for_discrepancy',
		'transfer_stock', 'void_transfer', 'record_supplier_return', 'void_supplier_return',
		'apply_supplier_credit', 'record_customer_return', 'void_customer_return', 'apply_customer_credit',
		'refund_customer', 'confirm_receipt', 'resolve_trade_discrepancy', 'set_item_threshold',
		'post_order_message', 'place_branch_order', 'fulfil_branch_order', 'dispatch_branch_order',
		'manage_locations', 'receive_delivery', 'allow_over_receipt', 'post_usage',
		'void_usage_record', 'open_count_session', 'commit_count', 'approve_supplier',
		'approve_buyer', 'set_credit_limit', 'manage_expense_budgets', 'manage_recurring_expenses',
		'override_credit_limit', 'record_ap_payment', 'record_ar_collection', 'write_off_receivable',
		'run_cutover', 'manage_items', 'approve_item', 'record_supplier_invoice',
		'verify_supplier_invoice', 'void_supplier_invoice', 'create_wholesale_order', 'dispatch_wholesale_order',
		'view_financial_reports', 'view_trial_balance', 'reverse_entry', 'close_period',
		'override_period_lock', 'create_missing_period', 'book_missed_month', 'post_journal_entry',
		'enrol_staff', 'manage_users', 'manage_stores', 'grant_capability',
		'manage_attendance', 'view_leave_document', 'set_pay_rate', 'run_payroll',
		'manage_payroll_rates', 'remit_statutory', 'view_staff_signature', 'pair_pos_tablet', 'provision_clock_terminal',
		'manage_store_settings', 'set_cash_policy', 'set_channel_payout', 'manage_price_lists',
		'view_menu', 'add_menu_item', 'manage_menu', 'request_menu_item',
		'set_menu_price', 'set_menu_depletion', 'switch_usage_source', 'manage_commissary_offerings',
		'manage_commissary_map', 'manage_fixed_assets', 'run_depreciation', 'manage_prepaid_items',
		'run_amortisation', 'manage_chart_of_accounts', 'post_production', 'edit_posted_production',
		'void_production', 'record_order_wastage', 'resolve_order_wastage', 'charge_staff_for_wastage',
		'reverse_auto_charge', 'manage_recipes', 'manage_pos_map', 'request_pos_map',
		'decide_pos_map_request', 'finalize_pos_usage_pull', 'unlink_store_from_pos', 'verify_own_sales_day',
		'view_activity_log', 'view_activity_log_restricted', 'verify_own_supplier_invoice', 'cross_org_access',
		'view_franchise_sales', 'view_franchise_access_log', 'approve_item_request',
		'upload_settlement_files', 'edit_platform_store_code', 'edit_loan_repayment_amount', 'pair_menu_dayparts',
		'request_pos_refill', 'serve_pos_ticket', 'confirm_pos_heads',
		'manage_business_rules',
		'manage_document_templates', 'issue_documents', 'view_documents',
		'manage_ai_hub',
		'use_ask_erp',
		'manage_social_channels', 'reply_social_messages',
		'record_salary_advance',
		'manage_licensee_agreements', 'view_daily_review',
		'run_legacy_replay',
		'manage_customer_app',
		'manage_vouchers',
		'manage_diner_feedback',
		'manage_loyalty', 'view_loyalty_members', 'adjust_loyalty_points'])) THEN
		RAISE EXCEPTION 'That is not a known capability, so no approval was logged.' USING ERRCODE = '22023';
	END IF;
	SELECT p."display_name" INTO v_name FROM "persons" p WHERE p."id" = p_person AND p."org_id" = v_org;
	SELECT s."id" INTO v_store FROM "stores" s WHERE s."id" = p_store AND s."org_id" = v_org;
	INSERT INTO "franchise_access_log" ("org_id", "franchisor_org_id", "agreement_id", "what", "franchisee_person_id", "person_name", "store_id", "capability")
	VALUES (v_org, v_franchisor, v_agreement, 'break_glass_approval', p_person, v_name, v_store, p_capability);
	RETURN true;
END;
$$;
--> statement-breakpoint
RESET lock_timeout;
