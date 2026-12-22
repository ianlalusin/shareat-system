-- 0357 - Physical count freeze timer (Ian, 22 Dec 2026: auto-cancel & unfreeze when expired, default 24h).
-- Hand-authored per ADR-012 s5. Journal idx 357 (leaves 0356 free for cashier-add-vendors branch).
-- `when` = 0355's (1816745507084) + 2 x 86400000 = 1816918307084.
--
-- WHAT IT ADDS
--   count_sessions.expires_at (nullable timestamptz) + CHECK (expires_at IS NULL OR expires_at > opened_at).
--   Existing historical rows stay NULL (no retroactive expiry). New sessions default to opened_at + 24 hours.
--   Both freeze triggers (count_session_locations_one_active, stock_movements_check_not_frozen) ignore sessions
--   whose expires_at <= now(), so rooms automatically unfreeze at the exact expiry instant without waiting for a cron job.
--   Preserves DEF-142's own-count commit exemption in stock_movements_check_not_frozen (copied from 0123).
-- LOCK BUDGET: lock_timeout 5s first; nullable column add + NOT VALID check (instant on Postgres 12+).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "count_sessions" ADD COLUMN "expires_at" timestamp with time zone;
--> statement-breakpoint

ALTER TABLE "count_sessions"
	ADD CONSTRAINT "count_sessions_expires_after_open_check"
	CHECK ("expires_at" IS NULL OR "expires_at" > "opened_at") NOT VALID;
--> statement-breakpoint

ALTER TABLE "count_sessions" VALIDATE CONSTRAINT "count_sessions_expires_after_open_check";
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "count_session_locations_one_active"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	clash uuid;
BEGIN
	SELECT s."id" INTO clash
	FROM "count_session_locations" csl
	JOIN "count_sessions" s ON s."id" = csl."session_id"
	WHERE csl."location_id" = NEW."location_id"
	  AND csl."id" <> NEW."id"
	  AND s."status" IN ('open','counting','reviewing')
	  AND (s."expires_at" IS NULL OR s."expires_at" > now())
	LIMIT 1;

	IF clash IS NOT NULL THEN
		RAISE EXCEPTION 'location % is already in active count session %', NEW."location_id", clash;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "stock_movements_check_not_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	frozen boolean;
	own_count boolean;
BEGIN
	IF COALESCE(NULLIF(current_setting('app.bypass_count_freeze', true), ''), 'off') = 'on' THEN
		RETURN NEW;
	END IF;

	-- DEF-142: the session's own variance write is what the freeze exists to make possible.
	IF NEW."kind" = 'count_adjustment' AND NEW."source_type" = 'count' THEN
		SELECT EXISTS (
			SELECT 1
			FROM "count_session_locations" csl
			JOIN "count_sessions" s ON s."id" = csl."session_id"
			WHERE csl."session_id"::text = NEW."source_id"::text
			  AND csl."location_id" = NEW."location_id"
			  AND s."status" IN ('open','counting','reviewing')
			  AND (s."expires_at" IS NULL OR s."expires_at" > now())
		) INTO own_count;
		IF own_count THEN
			RETURN NEW;
		END IF;
	END IF;

	SELECT EXISTS (
		SELECT 1
		FROM "count_session_locations" csl
		JOIN "count_sessions" s ON s."id" = csl."session_id"
		WHERE csl."location_id" = NEW."location_id"
		  AND s."status" IN ('open','counting','reviewing')
		  AND (s."expires_at" IS NULL OR s."expires_at" > now())
	) INTO frozen;

	IF frozen THEN
		RAISE EXCEPTION 'location % is frozen by an active count session; finish or cancel the count first',
			NEW."location_id";
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint

RESET lock_timeout;
