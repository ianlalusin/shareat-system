-- 0308 - T-671 S4: the kitchen can RECALL a served line (v1's "recently served" view with Recall). Spec: C:\shareat\671-spec.md; hand-authored per ADR-012 s5.
-- Journal idx 308, `when` 1812684707084 (= 0307's 1812598307084 + 1 day).
--
-- WHY. Ian, 2 Dec 2026: "everything v1 does is how we run the resto, copy it and improve". v1's kitchen keeps a "recently served" list and a cook can put a ticket
-- back on the board when it was marked served by mistake. 0302's guard made served_qty only go UP and kitchen_status only move queued -> served | cancelled, so a
-- served line could never come back. This migration opens exactly one way back and records who and when.
--
-- WHAT IT DOES.
--   table_session_lines  + recalled_by uuid (nullable, FK to persons, same org), + recalled_at timestamptz (nullable): the LATEST recall. The audit log (pos.line_recalled)
--   keeps every one. Both are set together or not at all (CHECK).
--   table_session_lines_guard: served -> queued and a LOWER served_qty are allowed ONLY in the one UPDATE that also moves recalled_at forward and sets recalled_by; the
--   recall sets served_qty = 0 and clears served_at_device / served_by (the 0302 shape check says the three move together). Everything else stays exactly as 0302 left it:
--   cancelled_qty only goes up, no cancel once the session is paid or voided, every other column frozen. A recall never touches cancelled_qty, qty, price or the bill
--   (a line is charged qty - cancelled_qty, never by served_qty), so a recalled line on a paid table changes no receipt.
--   table_session_lines  + paid_cleared_qty integer NOT NULL DEFAULT 0: how much of served_qty was marked served BY A PAYMENT (T-671 S4: paying a table clears its leftover tickets), not by
--   the kitchen. It only rises in an UPDATE that also raises served_qty (a payment's serve), may rise up to served_qty but never beyond it (CHECK), and goes back to 0 on a recall - the one move that lowers it. The refill report counts served_qty - paid_cleared_qty, so a refill that was
--   never brought to the table is not counted as served (T-670 S2).
--   Column-limited UPDATE grant gains recalled_by, recalled_at and paid_cleared_qty.
-- No new table: RLS registry and cutover classification unchanged. LOCK BUDGET: lock_timeout 5s; the two nullable ADD COLUMNs are catalogue-only; paid_cleared_qty has a constant DEFAULT 0 (also catalogue-only on PostgreSQL 11+); the CHECK is validated on a
-- table of a few thousand rows a day.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "table_session_lines" ADD COLUMN "recalled_by" uuid;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD COLUMN "recalled_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD COLUMN "paid_cleared_qty" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_paid_cleared_check" CHECK ("paid_cleared_qty" >= 0 AND "paid_cleared_qty" <= "served_qty");
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_recalled_shape_check" CHECK (("recalled_by" IS NULL) = ("recalled_at" IS NULL));
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_recalled_by_fk" FOREIGN KEY ("recalled_by") REFERENCES "persons"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_recalled_by_same_org_fk" FOREIGN KEY ("org_id","recalled_by") REFERENCES "persons"("org_id","id") ON DELETE RESTRICT;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "table_session_lines_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
DECLARE
	s text;
	recall boolean;
BEGIN
	IF TG_OP = 'INSERT' THEN
		-- FOR SHARE: a concurrent open -> paid UPDATE of the session waits for this line (or this line waits for it), so no line lands after the payment.
		SELECT status INTO s FROM "table_sessions" WHERE id = NEW.session_id FOR SHARE;
		IF s IN ('paid','voided') THEN
			RAISE EXCEPTION 'A % table session takes no new line (session %).', s, NEW.session_id USING ERRCODE = 'restrict_violation';
		END IF;
		RETURN NEW;
	END IF;
	-- T-671 S4: a RECALL is the one backward move: a served line goes back to queued, in an UPDATE that stamps who and when.
	recall := OLD.kitchen_status = 'served' AND NEW.kitchen_status = 'queued' AND NEW.served_qty = 0 AND NEW.paid_cleared_qty = 0
		AND NEW.recalled_by IS NOT NULL AND NEW.recalled_at IS NOT NULL AND (OLD.recalled_at IS NULL OR NEW.recalled_at > OLD.recalled_at);
	IF recall THEN
		SELECT status INTO s FROM "table_sessions" WHERE id = NEW.session_id FOR SHARE;
		IF s = 'voided' THEN
			RAISE EXCEPTION 'A line of a voided table session cannot be recalled (line %).', OLD.id USING ERRCODE = 'restrict_violation';
		END IF;
		IF NEW.cancelled_qty IS DISTINCT FROM OLD.cancelled_qty OR NEW.served_at_device IS NOT NULL OR NEW.served_by IS NOT NULL
			OR to_jsonb(NEW) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','paid_cleared_qty','recalled_by','recalled_at'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','paid_cleared_qty','recalled_by','recalled_at'] THEN
			RAISE EXCEPTION 'A recall changes only the served quantities and who recalled it; line % is refused.', OLD.id USING ERRCODE = 'restrict_violation';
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
	IF to_jsonb(NEW) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty']
		OR (NEW.served_qty = OLD.served_qty AND (NEW.served_at_device, NEW.served_by) IS DISTINCT FROM (OLD.served_at_device, OLD.served_by)) THEN
		RAISE EXCEPTION 'A table session line is frozen once written (only its kitchen status and quantities move, forward); line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

GRANT UPDATE ("recalled_by","recalled_at","paid_cleared_qty") ON "table_session_lines" TO "shareat_app";
