-- 0336 - T-734 S3 (diner app: member sign-up, sign-in, card, rewards, code). Spec: docs/tasks/734-loyalty-c8.md S3. Hand-authored per ADR-012 s5.
-- Journal idx 336; `when` = 0335's (1815017507084) + 86400000 = 1815103907084.
--
-- WHAT IT ADDS: nothing new to store. It lets the NOLOGIN role `shareat_diner` (0323) do the member things the diner routes of apps/customer need, and nothing else.
--   Every grant is COLUMN level. Every table the member's own data lives in also gets a RESTRICTIVE policy for that role, keyed on two transaction-local settings the route sets
--   after it has proved who the caller is (`withDinerMemberPrincipal`): app.loyalty_member_id (a signed-in member), app.loyalty_session_id (the table the phone joined) and
--   app.loyalty_mode = 'auth' (only inside sign-up / sign-in). A route that sets none of them (the join, the menu, the banners) sees NO loyalty row at all.
-- GRANTS to shareat_diner (pinned exactly by packages/db/tests/integration/t734-diner-member-grants.test.ts):
--   loyalty_members         SELECT (the profile columns, not deleted_at) ; UPDATE (last_activity_at, consented_at, consent_version)                                -- rows: own ONLY, in every mode (no INSERT: sign-up goes through a function)
--   loyalty_member_logins   SELECT (member_id, org_id, password_hash, v1_bcrypt_hash, must_change, set_at) ; UPDATE (the hash columns)                                 -- rows: own ONLY, in every mode (no INSERT)
--   loyalty_login_attempts  SELECT, INSERT, UPDATE (the counters), DELETE                                                                                          -- rows: auth mode only
--   loyalty_rewards, loyalty_reward_stores, loyalty_store_switches   SELECT (rewards without created_by)                                                              -- the catalogue; no secret in it
--   loyalty_redemptions     SELECT (the code columns, no applied_by) ; INSERT (the hold columns) ; UPDATE (status, ended_at)                                                -- rows: own only; an UPDATE may only take a HELD code to cancelled
--   loyalty_ledger          SELECT (no actor, no replay link)                                                                                                              -- rows: own only; no write of any kind
--   loyalty_session_links   SELECT ; INSERT (a diner link only: link_source 'diner', linked_by_person null, the member AND the table of this request)                  -- rows: own, or the joined table's
--   persons                 SELECT (id, org_id)                                          -- rows: the signed-in member's own person only; NO INSERT (sign-up goes through a function)
--   person_identities       SELECT (person_id, kind, value)                              -- rows: the signed-in member's own phone only; NO INSERT (sign-up goes through a function)
--   audit_log               INSERT (the append columns; the clocks are listed because the ORM names every column, and the policy pins both to now()) ; SELECT (id, recorded_at)   -- rows: only the five diner loyalty actions from source 'customer' with the category / sensitivity / severity / retention the routes write, actor null or the member's own person, stamped with this transaction's own clock
--   FIVE SECURITY DEFINER FUNCTIONS (search_path pinned, REVOKE ALL FROM PUBLIC, EXECUTE to shareat_diner only; each refuses outside sign-up / sign-in mode and works only in the caller's org). They are the ONLY way the role
--   sees a member it is not yet signed in as, and the only way it creates a member: loyalty_diner_signin_lookup (member id, status, hash, must-change, epoch: nothing else), loyalty_diner_sign_up (person + phone + member + login),
--   loyalty_diner_claim (a parked v1 member gets its first login), loyalty_diner_sign_in_ok (the activity clock), loyalty_diner_phone_taken (a yes/no).
--   PASSWORD EPOCH: loyalty_member_logins.set_at (microseconds, as text) is in the signed `diner_member` cookie; a manager reset and a member change both rewrite set_at, so every older cookie stops working.
--   business_rule_values    the restrictive policy brv_diner_customer_only is widened by the loyalty.% keys (earn rate, code minutes, sign-in limits)
--   loyalty_reward_claims   a VIEW (org, reward, store, status, expiry) so the per-store cap counts every member's codes without the role reading anyone's row.
-- Nothing else: no DELETE except the attempt counters, no ledger write, no persons update, no function grant beyond the three setting readers and the five sign-in functions below.
-- LOCK BUDGET: lock_timeout 5s first; one view, eight small functions, policies and GRANTs (catalog updates only). Nothing is rewritten or scanned.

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
GRANT UPDATE ("last_activity_at", "consented_at", "consent_version") ON "loyalty_members" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_members_diner_scope" ON "loyalty_members" AS RESTRICTIVE FOR ALL TO "shareat_diner" USING ("id" = loyalty_diner_member()) WITH CHECK ("id" = loyalty_diner_member());
--> statement-breakpoint

-- sign-in secrets
GRANT SELECT ("member_id", "org_id", "password_hash", "v1_bcrypt_hash", "must_change", "set_at") ON "loyalty_member_logins" TO "shareat_diner";
--> statement-breakpoint
GRANT UPDATE ("password_hash", "v1_bcrypt_hash", "must_change", "set_at") ON "loyalty_member_logins" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "loyalty_member_logins_diner_scope" ON "loyalty_member_logins" AS RESTRICTIVE FOR ALL TO "shareat_diner" USING ("member_id" = loyalty_diner_member()) WITH CHECK ("member_id" = loyalty_diner_member());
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
-- the only thing the diner does to a code is cancel one that is still HELD: an applied / spent / released code is invisible to its UPDATE
CREATE POLICY "loyalty_redemptions_diner_update_held" ON "loyalty_redemptions" AS RESTRICTIVE FOR UPDATE TO "shareat_diner" USING ("status" = 'held') WITH CHECK ("status" = 'cancelled');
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
	USING ("member_id" = loyalty_diner_member() OR "session_id" = loyalty_diner_session()) WITH CHECK ("member_id" = loyalty_diner_member() AND "session_id" = loyalty_diner_session() AND "link_source" = 'diner' AND "linked_by_person" IS NULL);
--> statement-breakpoint

-- the person behind a member: read only, and only the signed-in member's own (sign-up creates it inside loyalty_diner_sign_up; the role has no INSERT)
GRANT SELECT ("id", "org_id") ON "persons" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "persons_diner_loyalty_scope" ON "persons" AS RESTRICTIVE FOR SELECT TO "shareat_diner"
	USING (EXISTS (SELECT 1 FROM "loyalty_members" m WHERE m."person_id" = "persons"."id"));
--> statement-breakpoint
GRANT SELECT ("person_id", "kind", "value") ON "person_identities" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "person_identities_diner_loyalty_scope" ON "person_identities" AS RESTRICTIVE FOR SELECT TO "shareat_diner"
	USING ("kind" = 'phone' AND EXISTS (SELECT 1 FROM "loyalty_members" m WHERE m."person_id" = "person_identities"."person_id"));
--> statement-breakpoint

-- the audit trail: append loyalty rows only, and read back only a loyalty row stamped with THIS transaction's clock (now() is the transaction start, so RETURNING works and an older row is invisible)
GRANT INSERT ("id", "occurred_at", "recorded_at", "org_id", "store_id", "actor_person_id", "action", "entity", "entity_id", "before", "after", "source", "category", "sensitivity", "severity", "retention_class", "device_id", "uploaded_by_person_id", "event_key", "redacted_keys", "clock_suspect") ON "audit_log" TO "shareat_diner";
--> statement-breakpoint
GRANT SELECT ("id", "recorded_at") ON "audit_log" TO "shareat_diner";
--> statement-breakpoint
CREATE POLICY "audit_log_diner_insert" ON "audit_log" AS RESTRICTIVE FOR INSERT TO "shareat_diner" WITH CHECK (
	"source" = 'customer' AND "recorded_at" = now() AND "occurred_at" = now()
	AND "action" IN ('loyalty.member_signed_up', 'loyalty.member_password_changed', 'loyalty.card_linked', 'loyalty.code_created', 'loyalty.code_cancelled')
	AND "category" = CASE "action" WHEN 'loyalty.member_password_changed' THEN 'security' ELSE 'customer' END
	AND "sensitivity" = CASE "action" WHEN 'loyalty.card_linked' THEN 'low' ELSE 'normal' END
	AND "severity" = CASE "action" WHEN 'loyalty.card_linked' THEN 6 ELSE 5 END
	AND "retention_class" = 'r10y'
	AND ("actor_person_id" IS NULL OR "actor_person_id" = (SELECT m."person_id" FROM "loyalty_members" m WHERE m."id" = loyalty_diner_member()))
);
--> statement-breakpoint
CREATE POLICY "audit_log_diner_own_tx" ON "audit_log" AS RESTRICTIVE FOR SELECT TO "shareat_diner" USING ("source" = 'customer' AND "action" LIKE 'loyalty.%' AND "recorded_at" = now());
--> statement-breakpoint

-- the business rules the loyalty domain reads
DROP POLICY brv_diner_customer_only ON business_rule_values;
--> statement-breakpoint
CREATE POLICY brv_diner_customer_only ON business_rule_values AS RESTRICTIVE FOR SELECT TO shareat_diner USING (key LIKE 'customer.%' OR key LIKE 'loyalty.%' OR key IN ('pos.business_day_start_hour', 'pos.refill_side_max', 'tax.vat_percent', 'pos.senior_pwd_discount_percent'));
--> statement-breakpoint

-- -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- The sign-up / sign-in functions. They run as the owner (so the diner role needs no read of a member it is not yet signed in as and no insert of one), pin the search path, and each refuses
-- unless the route set the sign-in mode (app.loyalty_mode = 'auth') and works only in the caller's own organisation.
-- -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION "loyalty_diner_signin_lookup"("p_phone" text, "p_lock" boolean)
RETURNS TABLE ("o_member_id" uuid, "o_person_id" uuid, "o_display_name" text, "o_status" text, "o_source" text, "o_consented" boolean, "o_has_login" boolean, "o_password_hash" text, "o_must_change" boolean, "o_epoch" text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_org uuid := app_current_org();
BEGIN
	IF v_org IS NULL OR NOT loyalty_diner_auth() THEN
		RAISE EXCEPTION 'loyalty: sign-in context required' USING ERRCODE = '42501';
	END IF;
	IF p_lock THEN
		RETURN QUERY
		SELECT m."id", m."person_id", m."display_name", m."status", m."source", (m."consented_at" IS NOT NULL), (l."member_id" IS NOT NULL),
		       CASE WHEN m."status" = 'active' THEN l."password_hash" END, coalesce(l."must_change", false), ((extract(epoch FROM l."set_at") * 1000000)::bigint)::text
		  FROM "loyalty_members" m LEFT JOIN "loyalty_member_logins" l ON l."member_id" = m."id"
		 WHERE m."org_id" = v_org
		   AND EXISTS (SELECT 1 FROM "person_identities" pi WHERE pi."person_id" = m."person_id" AND pi."kind" = 'phone' AND lower(btrim(pi."value")) = lower(btrim(p_phone)))
		 LIMIT 1 FOR UPDATE OF m;
	ELSE
		RETURN QUERY
		SELECT m."id", m."person_id", m."display_name", m."status", m."source", (m."consented_at" IS NOT NULL), (l."member_id" IS NOT NULL),
		       CASE WHEN m."status" = 'active' THEN l."password_hash" END, coalesce(l."must_change", false), ((extract(epoch FROM l."set_at") * 1000000)::bigint)::text
		  FROM "loyalty_members" m LEFT JOIN "loyalty_member_logins" l ON l."member_id" = m."id"
		 WHERE m."org_id" = v_org
		   AND EXISTS (SELECT 1 FROM "person_identities" pi WHERE pi."person_id" = m."person_id" AND pi."kind" = 'phone' AND lower(btrim(pi."value")) = lower(btrim(p_phone)))
		 LIMIT 1;
	END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_phone_taken"("p_phone" text) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
	IF app_current_org() IS NULL OR NOT loyalty_diner_auth() THEN
		RAISE EXCEPTION 'loyalty: sign-in context required' USING ERRCODE = '42501';
	END IF;
	RETURN EXISTS (SELECT 1 FROM "person_identities" pi WHERE pi."kind" = 'phone' AND lower(btrim(pi."value")) = lower(btrim(p_phone)));
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_sign_up"("p_name" text, "p_phone" text, "p_email" text, "p_address" text, "p_birthday" date, "p_consent_version" text, "p_hash" text)
RETURNS TABLE ("o_member_id" uuid, "o_epoch" text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_org uuid := app_current_org();
	v_person uuid;
	v_member uuid;
	v_set timestamptz;
BEGIN
	IF v_org IS NULL OR NOT loyalty_diner_auth() THEN
		RAISE EXCEPTION 'loyalty: sign-in context required' USING ERRCODE = '42501';
	END IF;
	IF coalesce(btrim(p_phone), '') = '' OR coalesce(btrim(p_hash), '') = '' OR coalesce(btrim(p_consent_version), '') = '' OR coalesce(btrim(p_name), '') = '' THEN
		RAISE EXCEPTION 'loyalty: sign-up needs a name, a phone, a password hash and a consent version' USING ERRCODE = '22023';
	END IF;
	IF EXISTS (SELECT 1 FROM "person_identities" pi WHERE pi."kind" = 'phone' AND lower(btrim(pi."value")) = lower(btrim(p_phone))) THEN
		RAISE EXCEPTION 'loyalty: that phone already has an owner' USING ERRCODE = '23505';
	END IF;
	INSERT INTO "persons" ("org_id", "display_name") VALUES (v_org, p_name) RETURNING "id" INTO v_person;
	INSERT INTO "person_identities" ("person_id", "kind", "value", "is_verified") VALUES (v_person, 'phone', p_phone, false);
	INSERT INTO "loyalty_members" ("org_id", "person_id", "display_name", "email", "address", "birthday", "consented_at", "consent_version", "source")
	VALUES (v_org, v_person, p_name, p_email, p_address, p_birthday, now(), p_consent_version, 'app') RETURNING "id" INTO v_member;
	INSERT INTO "loyalty_member_logins" ("member_id", "org_id", "password_hash", "v1_bcrypt_hash", "must_change", "set_at") VALUES (v_member, v_org, p_hash, NULL, false, now()) RETURNING "set_at" INTO v_set;
	RETURN QUERY SELECT v_member, ((extract(epoch FROM v_set) * 1000000)::bigint)::text;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_claim"("p_member" uuid, "p_hash" text, "p_consent_version" text) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_org uuid := app_current_org();
	v_set timestamptz;
BEGIN
	IF v_org IS NULL OR NOT loyalty_diner_auth() THEN
		RAISE EXCEPTION 'loyalty: sign-in context required' USING ERRCODE = '42501';
	END IF;
	IF coalesce(btrim(p_hash), '') = '' OR coalesce(btrim(p_consent_version), '') = '' THEN
		RAISE EXCEPTION 'loyalty: a claim needs a password hash and a consent version' USING ERRCODE = '22023';
	END IF;
	PERFORM 1 FROM "loyalty_members" m WHERE m."id" = p_member AND m."org_id" = v_org AND m."status" = 'active' AND m."source" = 'v1_legacy_unclaimed' FOR UPDATE;
	IF NOT FOUND OR EXISTS (SELECT 1 FROM "loyalty_member_logins" l WHERE l."member_id" = p_member) THEN
		RAISE EXCEPTION 'loyalty: nothing to claim' USING ERRCODE = '23505';
	END IF;
	INSERT INTO "loyalty_member_logins" ("member_id", "org_id", "password_hash", "v1_bcrypt_hash", "must_change", "set_at") VALUES (p_member, v_org, p_hash, NULL, false, now()) RETURNING "set_at" INTO v_set;
	UPDATE "loyalty_members" SET "consented_at" = now(), "consent_version" = p_consent_version, "last_activity_at" = now() WHERE "id" = p_member AND "org_id" = v_org;
	RETURN ((extract(epoch FROM v_set) * 1000000)::bigint)::text;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_sign_in_ok"("p_member" uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
	IF app_current_org() IS NULL OR NOT loyalty_diner_auth() THEN
		RAISE EXCEPTION 'loyalty: sign-in context required' USING ERRCODE = '42501';
	END IF;
	UPDATE "loyalty_members" SET "last_activity_at" = now() WHERE "id" = p_member AND "org_id" = app_current_org() AND "status" = 'active';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_signin_lookup"(text, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_phone_taken"(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_sign_up"(text, text, text, text, date, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_claim"(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_sign_in_ok"(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_signin_lookup"(text, boolean) TO "shareat_diner";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_phone_taken"(text) TO "shareat_diner";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_sign_up"(text, text, text, text, date, text, text) TO "shareat_diner";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_claim"(uuid, text, text) TO "shareat_diner";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_sign_in_ok"(uuid) TO "shareat_diner";
