-- 0364 - T-785 S2 (WO-23, bible rows 620 and 621): goods wait in Receiving until a second person counts them into a room. Hand-authored per ADR-012 s5.
-- Journal idx 364, `when` = 0363's (1817436707084) + 86400000 = 1817523107084.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- Row 621: Receiving is never the default room. A store that has it is named; this file does not pick another room.
DO $$
DECLARE
	v_stores text;
BEGIN
	SELECT string_agg(DISTINCT s."name", ', ') INTO v_stores
	  FROM "stock_locations" l JOIN "stores" s ON s."id" = l."store_id"
	 WHERE l."purpose" = 'receiving' AND l."is_default";
	IF v_stores IS NOT NULL THEN
		RAISE EXCEPTION 'The Receiving room is the default room at: %. Make another room the default under Inventory > Rooms, then run this update again.', v_stores;
	END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_receiving_not_default_check" CHECK ("purpose" <> 'receiving' OR NOT "is_default");
