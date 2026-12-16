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
