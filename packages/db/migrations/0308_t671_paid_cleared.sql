-- 0308 - T-671 S4: paid_cleared_qty - what a PAYMENT marked served, apart from what the kitchen served. Spec: C:\shareat\671-spec.md; hand-authored per ADR-012 s5.
-- Journal idx 308, `when` 1812684707084 (= 0307's 1812598307084 + 1 day).
--
-- WHY. Ian, 2 Dec 2026: "everything v1 does is how we run the resto, copy it and improve". In v1 paying a table clears its leftover tickets off the kitchen board. v2 does the
-- same (the payment marks the table's unserved lines served), and the refill report must not count those as food brought to the table.
-- Ian, 3 Dec 2026, on a Recall button: "Server cant undo that, cashier voids item if needed" - so there is NO recall: a served line never goes back to the board. 0302's guard
-- stays exactly as it was for served_qty / kitchen_status.
--
-- WHAT IT DOES.
--   table_session_lines  + paid_cleared_qty integer NOT NULL DEFAULT 0: how much of served_qty was marked served BY A PAYMENT, not by the kitchen. It only goes up and may rise up
--   to served_qty but never beyond it (CHECK). The refill report counts served_qty - paid_cleared_qty, so a refill that was never brought to the table is not counted as served (T-670 S2).
--   table_session_lines_guard: 0302's guard with paid_cleared_qty added to the columns that may move and to "quantities only go up". Nothing else changes.
--   Column-limited UPDATE grant gains paid_cleared_qty.
-- No new table: RLS registry and cutover classification unchanged. LOCK BUDGET: lock_timeout 5s; paid_cleared_qty has a constant DEFAULT 0 (catalogue-only on PostgreSQL 11+); the CHECK
-- is validated on a table of a few thousand rows a day.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "table_session_lines" ADD COLUMN "paid_cleared_qty" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "table_session_lines" ADD CONSTRAINT "table_session_lines_paid_cleared_check" CHECK ("paid_cleared_qty" >= 0 AND "paid_cleared_qty" <= "served_qty");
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
	IF to_jsonb(NEW) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['kitchen_status','served_at_device','served_by','served_qty','paid_cleared_qty','cancelled_qty']
		OR (NEW.served_qty = OLD.served_qty AND (NEW.served_at_device, NEW.served_by) IS DISTINCT FROM (OLD.served_at_device, OLD.served_by)) THEN
		RAISE EXCEPTION 'A table session line is frozen once written (only its kitchen status and quantities move, forward); line % is refused.', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

GRANT UPDATE ("paid_cleared_qty") ON "table_session_lines" TO "shareat_app";
