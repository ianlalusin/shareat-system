-- 0302 - T-668 S1: a kitchen line can be served and cancelled IN PARTS. Spec: T-668 (C:\shareat\668-spec.md); hand-authored per ADR-012 s5.
-- Journal idx 302, `when` = 0298's (1811820707084) + 4 x 86400000 = 1812166307084 (one day per index on the grid; 0299-0301 belong to other lanes).
--
-- WHY. Ian, 30 Nov 2026: "when a card has 2 pork belly and 1 is served the card will update to 1 pork belly"; "Kitchen staff, reason required"; partial cancel:
-- "Charge only what was served". Until now a line moved queued -> served | cancelled as a WHOLE.
--
-- WHAT IT DOES.
--   table_session_lines  + served_qty integer NOT NULL DEFAULT 0, + cancelled_qty integer NOT NULL DEFAULT 0.
--   CHECK served_qty >= 0 AND cancelled_qty >= 0 AND served_qty + cancelled_qty <= qty.
--   kitchen_status is now DERIVED and the CHECK says how: 'queued' while served_qty + cancelled_qty < qty; 'served' when it reaches qty with served_qty > 0;
--   'cancelled' when cancelled_qty = qty. served_shape becomes (served_qty > 0) = (served_at_device IS NOT NULL).
--   Backfill: served -> served_qty = qty; cancelled -> cancelled_qty = qty (the guard is disabled for the backfill statement only, then ENABLE ALWAYS again).
--   table_session_lines_guard: served_qty and cancelled_qty may only INCREASE; cancelled_qty may not rise once the session is paid or voided (a line can still
--   be served late); served_at_device / served_by move only with a rise in served_qty; every other column stays frozen.
--   Column-limited UPDATE grant gains served_qty and cancelled_qty.
-- BILLING. A line is charged qty - cancelled_qty (readers in packages/domain/src/pos/shared.ts `loadLiveLines`); the line's own qty never changes.
-- No new table: RLS registry and cutover classification unchanged. LOCK BUDGET: lock_timeout 5s; ADD COLUMN with a constant default is metadata-only on PG 11+;
-- the table is small (a few thousand rows a day) so the validation scans are trivial.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "table_session_lines" ADD COLUMN "served_qty" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD COLUMN "cancelled_qty" integer NOT NULL DEFAULT 0;
--> statement-breakpoint

ALTER TABLE "table_session_lines" DISABLE TRIGGER "table_session_lines_guard";
--> statement-breakpoint
UPDATE "table_session_lines" SET "served_qty" = "qty" WHERE "kitchen_status" = 'served';
--> statement-breakpoint
UPDATE "table_session_lines" SET "cancelled_qty" = "qty" WHERE "kitchen_status" = 'cancelled';
--> statement-breakpoint
ALTER TABLE "table_session_lines" ENABLE ALWAYS TRIGGER "table_session_lines_guard";
--> statement-breakpoint

ALTER TABLE "table_session_lines" DROP CONSTRAINT "table_session_lines_served_shape_check";
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_served_shape_check" CHECK (("served_qty" > 0) = ("served_at_device" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_qty_split_check" CHECK ("served_qty" >= 0 AND "cancelled_qty" >= 0 AND "served_qty" + "cancelled_qty" <= "qty");
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_status_from_qty_check" CHECK (
	("kitchen_status" = 'cancelled') = ("cancelled_qty" = "qty")
	AND ("kitchen_status" = 'served') = ("served_qty" > 0 AND "served_qty" + "cancelled_qty" = "qty")
);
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
	IF NEW.served_qty < OLD.served_qty OR NEW.cancelled_qty < OLD.cancelled_qty THEN
		RAISE EXCEPTION 'A kitchen line''s served and cancelled quantities only go up; line % is refused.', OLD.id USING ERRCODE = 'check_violation';
	END IF;
	IF NEW.cancelled_qty > OLD.cancelled_qty THEN
		-- a line can be served late (the kitchen marks food out after payment) but never cancelled once the session is closed
		SELECT status INTO s FROM "table_sessions" WHERE id = NEW.session_id FOR SHARE;
		IF s IN ('paid','voided') THEN
			RAISE EXCEPTION 'A line of a % table session cannot be cancelled (line %).', s, OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
	END IF;
	IF to_jsonb(NEW) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','cancelled_qty'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','cancelled_qty']
		OR (NEW.served_qty = OLD.served_qty AND (NEW.served_at_device, NEW.served_by) IS DISTINCT FROM (OLD.served_at_device, OLD.served_by)) THEN
		RAISE EXCEPTION 'A table session line is frozen once written (only its kitchen status and quantities move, forward); line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

GRANT UPDATE ("served_qty","cancelled_qty") ON "table_session_lines" TO "shareat_app";
