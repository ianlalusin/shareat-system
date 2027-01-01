-- 0373 - T-800: what a manager took off the bill of a served package (a lower guest count after serving).
-- Spec: docs/tasks/800-served-guests-down.md s2; hand-authored per ADR-012 s5.
-- Journal idx 373, `when` = 0372's + 1 day. No new table: RLS registry and cutover classification unchanged.
-- No backfill: every existing row has 0. The diner's bill view gets the column at its end so the phone charges what the till charges.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "table_session_lines"
	ADD COLUMN "taken_off_qty" integer NOT NULL DEFAULT 0;
--> statement-breakpoint

ALTER TABLE "table_session_lines"
	ADD CONSTRAINT "table_session_lines_taken_off_check"
		CHECK ("taken_off_qty" >= 0 AND "taken_off_qty" <= "served_qty" AND ("taken_off_qty" = 0 OR "kind" = 'package')) NOT VALID;
--> statement-breakpoint

ALTER TABLE "table_session_lines"
	VALIDATE CONSTRAINT "table_session_lines_taken_off_check";
--> statement-breakpoint

GRANT UPDATE ("taken_off_qty") ON "table_session_lines" TO "shareat_app";
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "table_session_lines_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
DECLARE
	s text;
BEGIN
	IF TG_OP = 'INSERT' THEN
		-- FOR SHARE: a concurrent open -> paid UPDATE of the session waits for this line (or this line waits for it), so no line lands after the payment.
		SELECT status INTO s FROM "table_sessions" WHERE id = NEW.session_id FOR SHARE;
		IF s IN ('paid','voided') THEN
			RAISE EXCEPTION 'A % table session takes no new line (session %).', s, NEW.session_id USING ERRCODE = 'restrict_violation';
		END IF;
		RETURN NEW;
	END IF;
	IF NEW.kitchen_status IS DISTINCT FROM OLD.kitchen_status AND NOT (OLD.kitchen_status = 'queued' AND NEW.kitchen_status IN ('served','cancelled')) THEN
		RAISE EXCEPTION 'A kitchen line only moves queued -> served or queued -> cancelled; % -> % on line % is refused.', OLD.kitchen_status, NEW.kitchen_status, OLD.id
			USING ERRCODE = 'check_violation';
	END IF;
	IF NEW.served_qty < OLD.served_qty OR NEW.cancelled_qty < OLD.cancelled_qty OR NEW.paid_cleared_qty < OLD.paid_cleared_qty THEN
		RAISE EXCEPTION 'A kitchen line''s served and cancelled quantities only go up; line % is refused.', OLD.id USING ERRCODE = 'check_violation';
	END IF;
	IF NEW.cancelled_qty > OLD.cancelled_qty THEN
		-- a line can be served late (the kitchen marks food out after payment) but never cancelled once the session is closed
		SELECT status INTO s FROM "table_sessions" WHERE id = NEW.session_id FOR SHARE;
		IF s IN ('paid','voided') THEN
			RAISE EXCEPTION 'A line of a % table session cannot be cancelled (line %).', s, OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF NEW.taken_off_qty < OLD.taken_off_qty THEN
		RAISE EXCEPTION 'What a manager took off a line''s bill only goes up; line % is refused.', OLD.id USING ERRCODE = 'check_violation';
	END IF;
	IF NEW.taken_off_qty > OLD.taken_off_qty THEN
		SELECT status INTO s FROM "table_sessions" WHERE id = NEW.session_id FOR SHARE;
		IF s IN ('paid','voided') THEN
			RAISE EXCEPTION 'Nothing is taken off a line of a paid table session or a voided one (line %).', OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF OLD.first_served_at_device IS NOT NULL AND NEW.first_served_at_device IS DISTINCT FROM OLD.first_served_at_device THEN
		RAISE EXCEPTION 'A kitchen line''s first served time is frozen once recorded; line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF to_jsonb(NEW) - ARRAY['kitchen_status','served_at_device','first_served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty','taken_off_qty'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['kitchen_status','served_at_device','first_served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty','taken_off_qty']
		OR (NEW.served_qty = OLD.served_qty AND (NEW.served_at_device, NEW.served_by, NEW.first_served_at_device) IS DISTINCT FROM (OLD.served_at_device, OLD.served_by, OLD.first_served_at_device)) THEN
		RAISE EXCEPTION 'A table session line is frozen once written (only its kitchen status and quantities move, forward); line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

CREATE OR REPLACE VIEW "diner_bill_lines" AS
	SELECT l."org_id", l."store_id", l."session_id", l."id", l."kind", l."name", l."qty", l."cancelled_qty", l."served_qty", l."unit_price", l."bundle_heads", l."added_at_device", l."added_at", l."taken_off_qty"
	  FROM "table_session_lines" l
	  JOIN "diner_participants" p ON p."store_id" = l."store_id" AND p."session_id" = l."session_id"
	 WHERE l."org_id" = app_current_org() AND p."id"::text = current_setting('app.diner_participant', true) AND p."revoked_at" IS NULL;
--> statement-breakpoint

RESET lock_timeout;
