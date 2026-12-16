-- T-734 S5b: a replayed v1 member signs in with the password they already have. v1's bcrypt hash is held in loyalty_member_logins.v1_bcrypt_hash (migration 0333); the member is not yet
-- signed in when it is checked, so the diner role reads and clears it only through two SECURITY DEFINER functions (same guard as 0336: sign-in mode + own organisation).
--   loyalty_diner_v1_hash(member)                 -> the v1 hash of an ACTIVE member who has no v2 password yet, else NULL
--   loyalty_diner_upgrade_v1(member, v1, v2hash)  -> writes the v2 scrypt hash, clears the v1 hash, starts a new password epoch; NULL when the v1 hash is no longer the one that was checked
CREATE FUNCTION "loyalty_diner_v1_hash"("p_member" uuid) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
	v_org uuid := app_current_org();
	v_hash text;
BEGIN
	IF v_org IS NULL OR NOT loyalty_diner_auth() THEN
		RAISE EXCEPTION 'loyalty: sign-in context required' USING ERRCODE = '42501';
	END IF;
	SELECT l."v1_bcrypt_hash" INTO v_hash
	  FROM "loyalty_member_logins" l JOIN "loyalty_members" m ON m."id" = l."member_id"
	 WHERE l."member_id" = p_member AND l."org_id" = v_org AND m."org_id" = v_org AND m."status" = 'active' AND l."password_hash" IS NULL;
	RETURN v_hash;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_upgrade_v1"("p_member" uuid, "p_v1" text, "p_hash" text) RETURNS text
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
	IF coalesce(btrim(p_hash), '') = '' OR coalesce(btrim(p_v1), '') = '' THEN
		RAISE EXCEPTION 'loyalty: an upgrade needs both hashes' USING ERRCODE = '22023';
	END IF;
	UPDATE "loyalty_member_logins" l SET "password_hash" = p_hash, "v1_bcrypt_hash" = NULL, "must_change" = false, "set_at" = now()
	 WHERE l."member_id" = p_member AND l."org_id" = v_org AND l."password_hash" IS NULL AND l."v1_bcrypt_hash" = p_v1
	   AND EXISTS (SELECT 1 FROM "loyalty_members" m WHERE m."id" = p_member AND m."org_id" = v_org AND m."status" = 'active')
	RETURNING l."set_at" INTO v_set;
	IF v_set IS NULL THEN
		RETURN NULL;
	END IF;
	RETURN ((extract(epoch FROM v_set) * 1000000)::bigint)::text;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_v1_hash"(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_upgrade_v1"(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_v1_hash"(uuid) TO "shareat_diner";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_upgrade_v1"(uuid, text, text) TO "shareat_diner";
--> statement-breakpoint

-- AUDIT LOWs on 0336's functions (an applied migration is never edited, so they are replaced here).
--
-- loyalty_diner_claim: it used to trust the caller that the member it was told to claim is the one whose phone was typed. It now takes the phone and re-checks, INSIDE the function, that the
-- parked member's person holds that phone identity (same normalisation as the lookup). A caller that names another member's id (or a stale id) gets 'nothing to claim' (23505), never a login.
-- The signature changes (a fourth argument), so the old function is dropped and the new one granted again.
DROP FUNCTION "loyalty_diner_claim"(uuid, text, text);
--> statement-breakpoint
CREATE FUNCTION "loyalty_diner_claim"("p_member" uuid, "p_hash" text, "p_consent_version" text, "p_phone" text) RETURNS text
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
	IF coalesce(btrim(p_hash), '') = '' OR coalesce(btrim(p_consent_version), '') = '' OR coalesce(btrim(p_phone), '') = '' THEN
		RAISE EXCEPTION 'loyalty: a claim needs a phone, a password hash and a consent version' USING ERRCODE = '22023';
	END IF;
	PERFORM 1 FROM "loyalty_members" m
	 WHERE m."id" = p_member AND m."org_id" = v_org AND m."status" = 'active' AND m."source" = 'v1_legacy_unclaimed'
	   AND EXISTS (SELECT 1 FROM "person_identities" pi WHERE pi."person_id" = m."person_id" AND pi."kind" = 'phone' AND lower(btrim(pi."value")) = lower(btrim(p_phone)))
	   FOR UPDATE OF m;
	IF NOT FOUND OR EXISTS (SELECT 1 FROM "loyalty_member_logins" l WHERE l."member_id" = p_member) THEN
		RAISE EXCEPTION 'loyalty: nothing to claim' USING ERRCODE = '23505';
	END IF;
	INSERT INTO "loyalty_member_logins" ("member_id", "org_id", "password_hash", "v1_bcrypt_hash", "must_change", "set_at") VALUES (p_member, v_org, p_hash, NULL, false, now()) RETURNING "set_at" INTO v_set;
	UPDATE "loyalty_members" SET "consented_at" = now(), "consent_version" = p_consent_version, "last_activity_at" = now() WHERE "id" = p_member AND "org_id" = v_org;
	RETURN ((extract(epoch FROM v_set) * 1000000)::bigint)::text;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "loyalty_diner_claim"(uuid, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "loyalty_diner_claim"(uuid, text, text, text) TO "shareat_diner";
--> statement-breakpoint

-- loyalty_diner_phone_taken: it used to answer for the whole database, so a diner of one organisation could learn that a phone belongs to a person of ANOTHER organisation. It now answers for
-- the caller's own organisation only (the person holding the phone belongs to app_current_org()). The phone identity is still unique across the whole database (0323's index), so a sign-up on a
-- phone held in another organisation is still refused - by that index, with the same 23505 and no word about whose phone it is.
CREATE OR REPLACE FUNCTION "loyalty_diner_phone_taken"("p_phone" text) RETURNS boolean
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
	RETURN EXISTS (
		SELECT 1 FROM "person_identities" pi JOIN "persons" pr ON pr."id" = pi."person_id"
		 WHERE pr."org_id" = v_org AND pi."kind" = 'phone' AND lower(btrim(pi."value")) = lower(btrim(p_phone)));
END;
$$;
