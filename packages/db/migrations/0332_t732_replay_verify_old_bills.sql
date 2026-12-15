-- 0332 - T-732 R1b S2: the "verify old bills" switch (Ian, 16 Dec 2026, ruling Q1 = (b)) and the replay's own verification.
-- Spec: docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Ian's rulings"). Hand-authored per ADR-012 s5.
-- Journal idx 332; `when` = the journal head (0329's 1814499107084) + 3 days (3 indices) = 1814758307084. 0331 is held elsewhere; the orchestrator renumbers at merge.
--
-- WHY. v2 refuses a person verifying the bill they logged (supplier_invoices_two_person_verification_check; admin-only exception 0217). The replay actor logs every replayed bill, so it can
-- verify none, and no old expense could post. Ian ruled: the replay actor, and ONLY it, may mark a replayed bill verified when v1 shows it verified, behind a switch that is OFF until he
-- turns it on; no "checked the paper" ticks are claimed (the four attested_* columns stay FALSE on such a bill: the verified-needs-four-ticks CHECK admits a replay_verified row, and the shape check below demands the ticks are false).
--
-- WHAT IT ADDS
--   v1_replay_settings.verify_old_bills       boolean NOT NULL DEFAULT false - the switch. shareat_app may UPDATE only this column.
--   supplier_invoices.replay_verified         boolean NOT NULL DEFAULT false - set once with the verification, never cleared (history_guard, ENABLE ALWAYS).
--   supplier_invoices_two_person_verification_check  re-stated: ... OR self_verified OR system_made OR replay_verified (NOT VALID, as before: history).
--   supplier_invoices_attested_when_verified_check   re-stated: status <> verified OR replay_verified OR all four attested (NOT VALID, as in 0046).
--   supplier_invoices_replay_verified_shape_check    replay_verified => verified_by = created_by AND NOT self_verified AND none of the four attested.
--   trigger supplier_invoices_replay_verify_requires_actor (validator, origin): a flagged pair needs verified_by = the stored replay actor of the org AND the switch ON.
-- No new table, no capability. Existing rows keep false.
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with a constant default is metadata-only; CHECK swap and VALIDATE on supplier_invoices (single-thousands of rows); one trigger each.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "v1_replay_settings" ADD COLUMN "verify_old_bills" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
GRANT UPDATE ("verify_old_bills") ON "v1_replay_settings" TO "shareat_app";
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD COLUMN "replay_verified" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "supplier_invoices" DROP CONSTRAINT "supplier_invoices_two_person_verification_check";
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_two_person_verification_check"
	CHECK ("verified_by" IS NULL OR "verified_by" <> "created_by" OR "self_verified" OR "system_made" OR "replay_verified") NOT VALID;
--> statement-breakpoint
ALTER TABLE "supplier_invoices" DROP CONSTRAINT "supplier_invoices_attested_when_verified_check";
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_attested_when_verified_check"
	CHECK ("status" <> 'verified' OR "replay_verified" OR ("attested_supplier" AND "attested_invoice" AND "attested_items" AND "attested_price")) NOT VALID;
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_replay_verified_shape_check"
	CHECK (NOT "replay_verified" OR ("verified_by" IS NOT NULL AND "verified_by" = "created_by" AND NOT "self_verified" AND NOT "attested_supplier" AND NOT "attested_invoice" AND NOT "attested_items" AND NOT "attested_price")) NOT VALID;
--> statement-breakpoint
ALTER TABLE "supplier_invoices" VALIDATE CONSTRAINT "supplier_invoices_replay_verified_shape_check";
--> statement-breakpoint
CREATE FUNCTION supplier_invoices_replay_verify_requires_actor() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
DECLARE
	judge boolean := false;
	allowed boolean;
BEGIN
	IF NEW.replay_verified THEN
		IF TG_OP = 'INSERT' THEN
			judge := true;
		ELSIF NOT OLD.replay_verified THEN
			judge := true;
		ELSIF NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
			judge := true;
		END IF;
	END IF;
	IF NOT judge THEN
		RETURN NEW;
	END IF;
	-- Only the org's stored replay actor, and only while the switch is on. Never judged by display name.
	SELECT (s.actor_person_id = NEW.verified_by AND s.verify_old_bills) INTO allowed
	  FROM v1_replay_settings s WHERE s.org_id = NEW.org_id;
	IF allowed IS NOT TRUE THEN
		RAISE EXCEPTION 'supplier_invoices_replay_verify_requires_actor: only the v1 replay actor may verify a replayed bill, and only while Verify old bills is on'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'supplier_invoices_replay_verify_requires_actor';
	END IF;
	RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE FUNCTION supplier_invoices_replay_verified_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	IF OLD.replay_verified AND NOT NEW.replay_verified THEN
		RAISE EXCEPTION 'supplier_invoices_replay_verified_immutable: the replay-verified flag is history and cannot be cleared'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'supplier_invoices_replay_verified_immutable';
	END IF;
	RETURN NEW;
END
$fn$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION supplier_invoices_replay_verify_requires_actor() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION supplier_invoices_replay_verified_immutable() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "supplier_invoices_replay_verify_requires_actor" BEFORE INSERT OR UPDATE ON "supplier_invoices" FOR EACH ROW EXECUTE FUNCTION supplier_invoices_replay_verify_requires_actor();
--> statement-breakpoint
CREATE TRIGGER "supplier_invoices_replay_verified_immutable" BEFORE UPDATE ON "supplier_invoices" FOR EACH ROW EXECUTE FUNCTION supplier_invoices_replay_verified_immutable();
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ENABLE ALWAYS TRIGGER "supplier_invoices_replay_verified_immutable";
--> statement-breakpoint
RESET lock_timeout;
