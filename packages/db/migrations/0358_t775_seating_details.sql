-- T-775 (docs/tasks/775-pos-seating-details.md) - seating details on the POS, as v1 runs a restaurant: the counts the kitchen brings (rice, cheese...), a seating note, and a business
-- customer's name, TIN and address, copied onto the receipt at payment so a reprint never changes.
--
-- Every new column is NULLABLE: an event queued by the old tablet app carries none of them and is still accepted. The take-out name rule is the SCREEN's, never the database's.
--
-- PERSONAL DATA: customer_name / customer_tin / customer_address / seating_note sit on table_sessions and pos_sales_receipts, both classified `purge` (packages/db/src/cutover/classification.ts),
-- so they are wiped with the rows at cutover; no table and no retention job is added, and the diner role gets no grant on them (0323 grants named columns only).
-- The tablet's events that carried them also stay in pos_events.payload (also `purge`); a quarantined one shows on the screen of whoever holds approve_pos_correction.
--
-- "What is counted" is a company list: reason_options gets one more kind, `seating_count`, seeded Rice and Cheese. At most four can be on (the domain's rule).
--
-- A paid or voided session stays frozen (table_sessions_forward_only), and the counts never change once written. pos_sales_receipts compares whole rows, so its new columns are frozen from insert.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "table_sessions"
	ADD COLUMN "seating_note" text,
	ADD COLUMN "seating_counts" jsonb,
	ADD COLUMN "customer_name" text,
	ADD COLUMN "customer_tin" text,
	ADD COLUMN "customer_address" text;
--> statement-breakpoint
ALTER TABLE "table_sessions"
	ADD CONSTRAINT "table_sessions_seating_note_check" CHECK ("seating_note" IS NULL OR (btrim("seating_note") <> '' AND "seating_note" = btrim("seating_note") AND char_length("seating_note") <= 200)),
	ADD CONSTRAINT "table_sessions_customer_name_check" CHECK ("customer_name" IS NULL OR (btrim("customer_name") <> '' AND "customer_name" = btrim("customer_name") AND char_length("customer_name") <= 60)),
	ADD CONSTRAINT "table_sessions_customer_tin_check" CHECK ("customer_tin" IS NULL OR (btrim("customer_tin") <> '' AND "customer_tin" = btrim("customer_tin") AND char_length("customer_tin") <= 20)),
	ADD CONSTRAINT "table_sessions_customer_address_check" CHECK ("customer_address" IS NULL OR (btrim("customer_address") <> '' AND "customer_address" = btrim("customer_address") AND char_length("customer_address") <= 200)),
	ADD CONSTRAINT "table_sessions_seating_counts_check" CHECK ("seating_counts" IS NULL OR CASE WHEN jsonb_typeof("seating_counts") <> 'array' THEN false ELSE
		jsonb_array_length("seating_counts") <= 4
		AND jsonb_array_length("seating_counts") = jsonb_array_length(jsonb_path_query_array("seating_counts",
			'strict $[*] ? (@.type() == "object" && @.label.type() == "string" && @.label like_regex "^[^ ](.{0,78}[^ ])?$" && @.qty.type() == "number" && @.qty >= 0 && @.qty <= 999 && @.qty.floor() == @.qty)'))
	END);
--> statement-breakpoint

ALTER TABLE "pos_sales_receipts"
	ADD COLUMN "customer_name" text,
	ADD COLUMN "customer_tin" text,
	ADD COLUMN "customer_address" text;
--> statement-breakpoint
ALTER TABLE "pos_sales_receipts"
	ADD CONSTRAINT "pos_sales_receipts_customer_name_check" CHECK ("customer_name" IS NULL OR (btrim("customer_name") <> '' AND "customer_name" = btrim("customer_name") AND char_length("customer_name") <= 60)),
	ADD CONSTRAINT "pos_sales_receipts_customer_tin_check" CHECK ("customer_tin" IS NULL OR (btrim("customer_tin") <> '' AND "customer_tin" = btrim("customer_tin") AND char_length("customer_tin") <= 20)),
	ADD CONSTRAINT "pos_sales_receipts_customer_address_check" CHECK ("customer_address" IS NULL OR (btrim("customer_address") <> '' AND "customer_address" = btrim("customer_address") AND char_length("customer_address") <= 200));
--> statement-breakpoint

GRANT UPDATE ("seating_note", "customer_name", "customer_tin", "customer_address") ON "table_sessions" TO "shareat_app";
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "table_sessions_forward_only"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
	IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'open' AND NEW.status IN ('paid','voided')) THEN
		RAISE EXCEPTION 'A table session only moves open -> paid or open -> voided; % -> % on session % is refused.', OLD.status, NEW.status, OLD.id
			USING ERRCODE = 'check_violation';
	END IF;
	IF (NEW.id, NEW.org_id, NEW.store_id, NEW.stand_id, NEW.mode, NEW.opened_by, NEW.opened_at_device, NEW.opened_on_pairing_id, NEW.opened_at, NEW.seating_counts)
		IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.store_id, OLD.stand_id, OLD.mode, OLD.opened_by, OLD.opened_at_device, OLD.opened_on_pairing_id, OLD.opened_at, OLD.seating_counts) THEN
		RAISE EXCEPTION 'How a table session was opened (id, org, store, stand, mode, who, when, which tablet, seating counts) never changes (session %).', OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	IF OLD.status <> 'open' AND (NEW.heads_cashier, NEW.heads_server, NEW.voided_by, NEW.voided_at_device, NEW.void_reason, NEW.voided_offline, NEW.seating_note, NEW.customer_name, NEW.customer_tin, NEW.customer_address)
		IS DISTINCT FROM (OLD.heads_cashier, OLD.heads_server, OLD.voided_by, OLD.voided_at_device, OLD.void_reason, OLD.voided_offline, OLD.seating_note, OLD.customer_name, OLD.customer_tin, OLD.customer_address) THEN
		RAISE EXCEPTION 'A % table session is closed: its head counts, void record and seating details never change (session %).', OLD.status, OLD.id
			USING ERRCODE = 'restrict_violation';
	END IF;
	RETURN NEW;
END;
$fn$;
--> statement-breakpoint

ALTER TABLE "reason_options" DROP CONSTRAINT "reason_options_kind_check";
--> statement-breakpoint
ALTER TABLE "reason_options" ADD CONSTRAINT "reason_options_kind_check" CHECK ("kind" IN ('line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock', 'birthday_decline', 'claim_reject', 'seating_count'));
--> statement-breakpoint

SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "reason_options" ("org_id", "kind", "label", "sort_order")
SELECT o."id", 'seating_count', s."label", s."sort_order"
FROM "organizations" o
CROSS JOIN (VALUES ('Rice', 10), ('Cheese', 20)) AS s ("label", "sort_order");
--> statement-breakpoint
SET LOCAL row_security = on;
--> statement-breakpoint
RESET lock_timeout;
