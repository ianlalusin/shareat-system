-- 0336 - T-734 S3 (diner app: member sign-up, sign-in, card, rewards, code). Spec: docs/tasks/734-loyalty-c8.md S3. Hand-authored per ADR-012 s5.
-- Journal idx 336; `when` = 0333's (1814844707084) + 3 x 86400000 = 1815103907084.
--
-- WHAT IT ADDS: nothing new to store. It lets the NOLOGIN role `shareat_diner` (0323) do the member things the diner routes of apps/customer need, and nothing else.
--   Every grant is COLUMN level. Every table the member's own data lives in also gets a RESTRICTIVE policy for that role, keyed on two transaction-local settings the route sets
--   after it has proved who the caller is (`withDinerMemberPrincipal`): app.loyalty_member_id (a signed-in member), app.loyalty_session_id (the table the phone joined) and
--   app.loyalty_mode = 'auth' (only inside sign-up / sign-in). A route that sets none of them (the join, the menu, the banners) sees NO loyalty row at all.
-- GRANTS to shareat_diner (pinned exactly by packages/db/tests/integration/t734-diner-member-grants.test.ts):
--   loyalty_members         SELECT (the profile columns, not deleted_at) ; INSERT (the sign-up columns) ; UPDATE (last_activity_at, consented_at, consent_version)   -- rows: own, or any in auth mode
--   loyalty_member_logins   SELECT (member_id, org_id, password_hash, v1_bcrypt_hash, must_change) ; INSERT/UPDATE (the hash columns)                                  -- rows: own, or any in auth mode
--   loyalty_login_attempts  SELECT, INSERT, UPDATE (the counters), DELETE                                                                                          -- rows: auth mode only
--   loyalty_rewards, loyalty_reward_stores, loyalty_store_switches   SELECT (rewards without created_by)                                                              -- the catalogue; no secret in it
--   loyalty_redemptions     SELECT (the code columns, no applied_by) ; INSERT (the hold columns) ; UPDATE (status, ended_at)                                                -- rows: own only
--   loyalty_ledger          SELECT (no actor, no replay link)                                                                                                              -- rows: own only; no write of any kind
--   loyalty_session_links   SELECT ; INSERT (a diner link only: link_source 'diner', linked_by_person null)                                                                                                         -- rows: own, or the joined table's
--   persons                 SELECT (id, org_id) ; INSERT (org_id, display_name)           -- rows: auth mode, or a person that is a visible member
--   person_identities       SELECT (person_id, kind, value) ; INSERT (person_id, kind, value, is_verified)   -- rows: auth mode, or a visible member's own
--   audit_log               INSERT (the append columns; the clocks are listed because the ORM names every column, and the policy pins both to now()) ; SELECT (id, recorded_at)   -- rows: only `loyalty.*` rows from source 'customer', and only a row stamped with this transaction's own clock
--   business_rule_values    the restrictive policy brv_diner_customer_only is widened by the loyalty.% keys (earn rate, code minutes, sign-in limits)
--   loyalty_reward_claims   a VIEW (org, reward, store, status, expiry) so the per-store cap counts every member's codes without the role reading anyone's row.
-- Nothing else: no DELETE except the attempt counters, no ledger write, no persons update, no function grant beyond the three setting readers below.
-- LOCK BUDGET: lock_timeout 5s first; one view, three tiny functions, policies and GRANTs (catalog updates only). Nothing is rewritten or scanned.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE FUNCTION "loyalty_diner_member"() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.loyalty_member_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_session"() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.loyalty_session_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_auth"() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.loyalty_mode', true), '') = 'auth' $$;
--> statement-breakpoint

CREATE VIEW "loyalty_reward_claims" AS
	SELECT r."org_id", r."reward_id", r."store_id", r."status", r."expires_at"
	  FROM "loyalty_redemptions" r
	 WHERE r."org_id" = app_current_org();
--> statement-breakpoint

-- members
GRANT SELECT ("id", "org_id", "person_id", "display_name", "email", "address", "birthday", "consented_at", "consent_version", "status", "source", "last_activity_at", "created_at") ON "loyalty_members" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("org_id", "person_id", "display_name", "email", "address", "birthday", "consented_at", "consent_version", "source") ON "loyalty_members" TO "shareat_diner";
--> statement-breakpoint
GRANT UPDATE ("last_activity_at", "consented_at", "consent_version") ON "loyalty_members" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_members_diner_scope" ON "loyalty_members" AS RESTRICTIVE FOR ALL TO "shareat_diner" USING ("id" = loyalty_diner_member() OR loyalty_diner_auth()) WITH CHECK ("id" = loyalty_diner_member() OR loyalty_diner_auth());
--> statement-breakpoint

-- sign-in secrets
GRANT SELECT ("member_id", "org_id", "password_hash", "v1_bcrypt_hash", "must_change") ON "loyalty_member_logins" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("member_id", "org_id", "password_hash", "v1_bcrypt_hash", "must_change", "set_at") ON "loyalty_member_logins" TO "shareat_diner";
--> statement-breakpoint
GRANT UPDATE ("password_hash", "v1_bcrypt_hash", "must_change", "set_at") ON "loyalty_member_logins" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_member_logins_diner_scope" ON "loyalty_member_logins" AS RESTRICTIVE FOR ALL TO "shareat_diner" USING ("member_id" = loyalty_diner_member() OR loyalty_diner_auth()) WITH CHECK ("member_id" = loyalty_diner_member() OR loyalty_diner_auth());
--> statement-breakpoint

-- attempt counters (sign-in only)
GRANT SELECT, INSERT, DELETE ON "loyalty_login_attempts" TO "shareat_diner";
--> statement-breakpoint
GRANT UPDATE ("fail_count", "window_started_at", "locked_until", "updated_at") ON "loyalty_login_attempts" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_login_attempts_diner_scope" ON "loyalty_login_attempts" AS RESTRICTIVE FOR ALL TO "shareat_diner" USING (loyalty_diner_auth()) WITH CHECK (loyalty_diner_auth());
--> statement-breakpoint

-- the catalogue
GRANT SELECT ("id", "org_id", "name", "description", "points_cost", "kind", "value", "active", "sort_order", "image_file_id", "max_per_visit", "max_claims_per_store", "created_at", "updated_at") ON "loyalty_rewards" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("reward_id", "store_id", "org_id", "offered") ON "loyalty_reward_stores" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("store_id", "org_id", "enabled") ON "loyalty_store_switches" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ON "loyalty_reward_claims" TO "shareat_diner";
--> statement-breakpoint

-- codes
GRANT SELECT ("id", "org_id", "member_id", "reward_id", "reward_name", "points_cost", "reward_kind", "reward_value", "code", "store_id", "session_id", "status", "expires_at", "applied_at", "spent_at", "receipt_id", "discount_centavos", "ended_at", "created_at") ON "loyalty_redemptions" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("org_id", "member_id", "reward_id", "reward_name", "points_cost", "reward_kind", "reward_value", "code", "store_id", "session_id", "status", "expires_at") ON "loyalty_redemptions" TO "shareat_diner";
--> statement-breakpoint
GRANT UPDATE ("status", "ended_at") ON "loyalty_redemptions" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_redemptions_diner_scope" ON "loyalty_redemptions" AS RESTRICTIVE FOR ALL TO "shareat_diner" USING ("member_id" = loyalty_diner_member()) WITH CHECK ("member_id" = loyalty_diner_member());
--> statement-breakpoint

-- the balance (read only)
GRANT SELECT ("id", "org_id", "member_id", "kind", "points", "store_id", "session_id", "receipt_id", "redemption_id", "reason", "created_at") ON "loyalty_ledger" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_ledger_diner_scope" ON "loyalty_ledger" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("member_id" = loyalty_diner_member());
--> statement-breakpoint

-- the card on the table
GRANT SELECT ("id", "org_id", "store_id", "session_id", "member_id", "link_source", "linked_at") ON "loyalty_session_links" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("org_id", "store_id", "session_id", "member_id", "link_source", "linked_by_person") ON "loyalty_session_links" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_session_links_diner_scope" ON "loyalty_session_links" AS RESTRICTIVE FOR ALL TO "shareat_diner"
	USING ("member_id" = loyalty_diner_member() OR "session_id" = loyalty_diner_session()) WITH CHECK ("member_id" = loyalty_diner_member() AND "link_source" = 'diner' AND "linked_by_person" IS NULL);
--> statement-breakpoint

-- the person behind a member (sign-up writes it; the rest of the time only a member's own is visible)
GRANT SELECT ("id", "org_id") ON "persons" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("org_id", "display_name") ON "persons" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "persons_diner_loyalty_scope" ON "persons" AS RESTRICTIVE FOR ALL TO "shareat_diner"
	USING (loyalty_diner_auth() OR EXISTS (SELECT 1 FROM "loyalty_members" m WHERE m."person_id" = "persons"."id")) WITH CHECK (loyalty_diner_auth());
--> statement-breakpoint
GRANT SELECT ("person_id", "kind", "value") ON "person_identities" TO "shareat_diner";
--> statement-breakpoint
GRANT INSERT ("person_id", "kind", "value", "is_verified") ON "person_identities" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "person_identities_diner_loyalty_scope" ON "person_identities" AS RESTRICTIVE FOR ALL TO "shareat_diner"
	USING (loyalty_diner_auth() OR EXISTS (SELECT 1 FROM "loyalty_members" m WHERE m."person_id" = "person_identities"."person_id")) WITH CHECK (loyalty_diner_auth() AND "kind" = 'phone');
--> statement-breakpoint

-- the audit trail: append loyalty rows only, and read back only a loyalty row stamped with THIS transaction's clock (now() is the transaction start, so RETURNING works and an older row is invisible)
GRANT INSERT ("id", "occurred_at", "recorded_at", "org_id", "store_id", "actor_person_id", "action", "entity", "entity_id", "before", "after", "source", "category", "sensitivity", "severity", "retention_class", "device_id", "uploaded_by_person_id", "event_key", "redacted_keys", "clock_suspect") ON "audit_log" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "recorded_at") ON "audit_log" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "audit_log_diner_insert" ON "audit_log" AS RESTRICTIVE FOR INSERT TO "shareat_diner" WITH CHECK ("source" = 'customer' AND "action" LIKE 'loyalty.%' AND "recorded_at" = now() AND "occurred_at" = now());
--> statement-breakpoint
CREATE POLICY "audit_log_diner_own_tx" ON "audit_log" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("source" = 'customer' AND "action" LIKE 'loyalty.%' AND "recorded_at" = now());
--> statement-breakpoint

-- the business rules the loyalty domain reads
DROP POLICY brv_diner_customer_only ON business_rule_values;
--> statement-breakpoint
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%' OR key = 'pos.business_day_start_hour' OR key LIKE 'loyalty.%');
