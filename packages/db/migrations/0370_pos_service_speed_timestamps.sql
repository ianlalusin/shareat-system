-- 0370 - POS Service Speed Scorecard: first guest-count confirmation timestamp on table_sessions,
-- and first non-payment serve timestamp on table_session_lines.
-- Spec: docs/tasks/pos-service-speed-scorecard.md; hand-authored per ADR-012 s5.
-- Journal idx 370, `when` 1818041507084 (= 0369's 1817955107084 + 1 day).
-- No new table: RLS registry and cutover classification unchanged.
-- No backfill: existing rows keep NULL timestamps and are excluded from averages.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "table_sessions"
	ADD COLUMN "heads_confirmed_at" timestamp with time zone,
	ADD COLUMN "heads_confirmed_by" uuid;
--> statement-breakpoint

ALTER TABLE "table_sessions"
	ADD CONSTRAINT "table_sessions_heads_confirmed_pair_check"
		CHECK (("heads_confirmed_at" IS NULL) = ("heads_confirmed_by" IS NULL));
--> statement-breakpoint

ALTER TABLE "table_sessions"
	ADD CONSTRAINT "table_sessions_heads_confirmed_by_same_org_fk"
		FOREIGN KEY ("org_id", "heads_confirmed_by")
		REFERENCES "persons" ("org_id", "id")
		ON DELETE RESTRICT NOT VALID;
--> statement-breakpoint

ALTER TABLE "table_sessions"
	VALIDATE CONSTRAINT "table_sessions_heads_confirmed_by_same_org_fk";
--> statement-breakpoint

CREATE INDEX "table_sessions_dine_in_opened_idx"
	ON "table_sessions" ("org_id", "store_id", "opened_at_device")
	WHERE "mode" = 'dine_in';
--> statement-breakpoint

GRANT UPDATE ("heads_confirmed_at", "heads_confirmed_by") ON "table_sessions" TO "shareat_app";
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "table_sessions_forward_only"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'open' AND NEW.status IN ('paid','voided')) THEN
		RAISE EXCEPTION 'A table session only moves open -> paid or open -> voided; % -> % on session % is refused.', OLD.status, NEW.status, OLD.id
			USING ERRCODE = 'check_violation';
	END IF;
	IF (NEW.id, NEW.org_id, NEW.store_id, NEW.stand_id, NEW.mode, NEW.price_channel, NEW.opened_by, NEW.opened_at_device, NEW.opened_on_pairing_id, NEW.opened_at, NEW.seating_counts)
		IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.store_id, OLD.stand_id, OLD.mode, OLD.price_channel, OLD.opened_by, OLD.opened_at_device, OLD.opened_on_pairing_id, OLD.opened_at, OLD.seating_counts) THEN
		RAISE EXCEPTION 'How a table session was opened (id, org, store, stand, mode, price channel, who, when, which tablet, seating counts) never changes (session %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF OLD.heads_confirmed_at IS NOT NULL AND (NEW.heads_confirmed_at, NEW.heads_confirmed_by)
		IS DISTINCT FROM (OLD.heads_confirmed_at, OLD.heads_confirmed_by) THEN
		RAISE EXCEPTION 'The first guest-count confirmation is frozen once recorded (session %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF OLD.status <> 'open' AND (NEW.heads_cashier, NEW.heads_server, NEW.heads_confirmed_at, NEW.heads_confirmed_by, NEW.voided_by, NEW.voided_at_device, NEW.void_reason, NEW.voided_offline, NEW.seating_note, NEW.customer_name, NEW.customer_tin, NEW.customer_address)
		IS DISTINCT FROM (OLD.heads_cashier, OLD.heads_server, OLD.heads_confirmed_at, OLD.heads_confirmed_by, OLD.voided_by, OLD.voided_at_device, OLD.void_reason, OLD.voided_offline, OLD.seating_note, OLD.customer_name, OLD.customer_tin, OLD.customer_address) THEN
		RAISE EXCEPTION 'A % table session is closed: its head counts, void record and seating details never change (session %).', OLD.status, OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

ALTER TABLE "table_session_lines"
	ADD COLUMN "first_served_at_device" timestamp with time zone;
--> statement-breakpoint

GRANT UPDATE ("first_served_at_device") ON "table_session_lines" TO "shareat_app";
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
	IF OLD.first_served_at_device IS NOT NULL AND NEW.first_served_at_device IS DISTINCT FROM OLD.first_served_at_device THEN
		RAISE EXCEPTION 'A kitchen line''s first served time is frozen once recorded; line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF to_jsonb(NEW) - ARRAY['kitchen_status','served_at_device','first_served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['kitchen_status','served_at_device','first_served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty']
		OR (NEW.served_qty = OLD.served_qty AND (NEW.served_at_device, NEW.served_by, NEW.first_served_at_device) IS DISTINCT FROM (OLD.served_at_device, OLD.served_by, OLD.first_served_at_device)) THEN
		RAISE EXCEPTION 'A table session line is frozen once written (only its kitchen status and quantities move, forward); line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

RESET lock_timeout;
