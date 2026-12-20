-- 0354 - T-766 S1: link a tablet by QR with approval; each tablet has a number and a POS switch. Hand-authored per ADR-012 s5.
-- Journal idx 354; `when` = 0353's (1816572707084) + 86400000 = 1816659107084 (the grid). Another unmerged branch may hold 0354: renumber at merge.
--
-- WHY. One list of a store's tablets. A tablet is linked ONCE from a laptop with no typing on the tablet: the ERP shows a QR, the tablet scans it, and a manager approves it
-- (checking a 4-digit code read off the tablet). Each tablet has a number and a POS switch (cashier sign-in on or off); the Clock switch is S2 and reads `clock_terminals.pairing_id`.
--
-- WHAT IT ADDS.
--  1. pos_tablet_pairings.pos_enabled boolean NOT NULL DEFAULT true: off = cashier sign-in on that tablet is refused. Every existing tablet stays on.
--  2. pos_tablet_pairings.tablet_no integer NOT NULL, UNIQUE (store_id, tablet_no): 1, 2, 3 per store in link order, never reused (a removed tablet keeps its row and its number).
--     Existing rows are numbered by paired_at (then id). New rows get the next number: the repo asks for it under the store row lock that pairing already takes, and a BEFORE INSERT
--     trigger fills it when an insert omits it (so every other writer, and the fixtures that insert rows by hand, stay valid); the unique constraint is the backstop.
--  3. pos_tablet_pairings UNIQUE (org_id, id): the target of the same-org FKs below.
--  4. clock_terminals.pairing_id uuid NULL with a same-org composite FK to the pairing row, and a partial unique index: one LIVE clock terminal per pairing. NOTHING reads or writes it in S1.
--  5. tablet_link_requests: a QR request, the tablet that claimed it, and the manager's decision. Only keyed hashes of the two secrets are stored (code_digest, device_digest); match_code is not a secret.
--     Claims and polls run on the auth door (the org is not known yet), approvals and declines under the org principal.
--
-- GRANTS (ADR-012 s5 4a). tablet_link_requests: shareat_app SELECT, INSERT, and UPDATE on wrong_codes, contested_at, decided_at, decided_by, decision, pairing_id only. No DELETE.
-- RLS: ENABLE + FORCE, one org-isolation policy through app_current_org() with a WITH CHECK.
-- LOCK BUDGET: lock_timeout 5s first; pos_tablet_pairings and clock_terminals hold a handful of rows per store; the one new table is empty.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "pos_tablet_pairings" ADD COLUMN "pos_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_tablet_pairings" ADD COLUMN "tablet_no" integer;
--> statement-breakpoint
UPDATE "pos_tablet_pairings" p SET "tablet_no" = n.rn
	FROM (SELECT "id", row_number() OVER (PARTITION BY "store_id" ORDER BY "paired_at", "id")::integer AS rn FROM "pos_tablet_pairings") n
	WHERE n."id" = p."id";
--> statement-breakpoint
ALTER TABLE "pos_tablet_pairings" ALTER COLUMN "tablet_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "pos_tablet_pairings" ADD CONSTRAINT "pos_tablet_pairings_tablet_no_check" CHECK ("tablet_no" > 0);
--> statement-breakpoint
ALTER TABLE "pos_tablet_pairings" ADD CONSTRAINT "pos_tablet_pairings_store_tablet_no_unique" UNIQUE ("store_id", "tablet_no");
--> statement-breakpoint
ALTER TABLE "pos_tablet_pairings" ADD CONSTRAINT "pos_tablet_pairings_org_id_id_unique" UNIQUE ("org_id", "id");
--> statement-breakpoint
CREATE FUNCTION "pos_tablet_pairings_set_tablet_no"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."tablet_no" IS NULL THEN
		SELECT coalesce(max("tablet_no"), 0) + 1 INTO NEW."tablet_no" FROM "pos_tablet_pairings" WHERE "store_id" = NEW."store_id";
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "pos_tablet_pairings_set_tablet_no_trg" BEFORE INSERT ON "pos_tablet_pairings" FOR EACH ROW EXECUTE FUNCTION "pos_tablet_pairings_set_tablet_no"();
--> statement-breakpoint

ALTER TABLE "clock_terminals" ADD COLUMN "pairing_id" uuid;
--> statement-breakpoint
ALTER TABLE "clock_terminals" ADD CONSTRAINT "clock_terminals_pairing_id_same_org_fk" FOREIGN KEY ("org_id", "pairing_id") REFERENCES "pos_tablet_pairings" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "clock_terminals_live_pairing_unique" ON "clock_terminals" ("pairing_id") WHERE "pairing_id" IS NOT NULL AND "revoked_at" IS NULL;
--> statement-breakpoint

CREATE TABLE "tablet_link_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"code_digest" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"device_digest" text,
	"match_code" text,
	"device_note" text,
	"contested_at" timestamp with time zone,
	"wrong_codes" smallint DEFAULT 0 NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"decision" text,
	"pairing_id" uuid,
	CONSTRAINT "tablet_link_requests_decision_check" CHECK ("decision" IS NULL OR "decision" IN ('approved', 'declined', 'cancelled')),
	CONSTRAINT "tablet_link_requests_decided_shape_check" CHECK (("decision" IS NULL) = ("decided_at" IS NULL) AND ("decision" IS NULL) = ("decided_by" IS NULL)),
	CONSTRAINT "tablet_link_requests_claimed_shape_check" CHECK (("claimed_at" IS NULL) = ("device_digest" IS NULL) AND ("claimed_at" IS NULL) = ("match_code" IS NULL)),
	CONSTRAINT "tablet_link_requests_match_code_check" CHECK ("match_code" IS NULL OR "match_code" ~ '^[0-9]{4}$'),
	CONSTRAINT "tablet_link_requests_device_note_check" CHECK ("device_note" IS NULL OR length("device_note") <= 80),
	CONSTRAINT "tablet_link_requests_wrong_codes_check" CHECK ("wrong_codes" BETWEEN 0 AND 3),
	CONSTRAINT "tablet_link_requests_contested_needs_claim_check" CHECK ("contested_at" IS NULL OR "claimed_at" IS NOT NULL),
	CONSTRAINT "tablet_link_requests_pairing_shape_check" CHECK (("decision" = 'approved') = ("pairing_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "tablet_link_requests" ADD CONSTRAINT "tablet_link_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "tablet_link_requests" ADD CONSTRAINT "tablet_link_requests_store_id_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "tablet_link_requests" ADD CONSTRAINT "tablet_link_requests_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "tablet_link_requests" ADD CONSTRAINT "tablet_link_requests_decided_by_same_org_fk" FOREIGN KEY ("org_id", "decided_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "tablet_link_requests" ADD CONSTRAINT "tablet_link_requests_pairing_id_same_org_fk" FOREIGN KEY ("org_id", "pairing_id") REFERENCES "pos_tablet_pairings" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "tablet_link_requests_code_digest_unique" ON "tablet_link_requests" ("code_digest");
--> statement-breakpoint
CREATE UNIQUE INDEX "tablet_link_requests_device_digest_unique" ON "tablet_link_requests" ("device_digest") WHERE "device_digest" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "tablet_link_requests_open_idx" ON "tablet_link_requests" ("org_id", "store_id", "created_by") WHERE "decided_at" IS NULL;
--> statement-breakpoint

ALTER TABLE "tablet_link_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tablet_link_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tablet_link_requests_org_isolation" ON "tablet_link_requests" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

REVOKE ALL ON "tablet_link_requests" FROM "shareat_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON "tablet_link_requests" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("wrong_codes", "contested_at", "decided_at", "decided_by", "decision", "pairing_id") ON "tablet_link_requests" TO "shareat_app";
--> statement-breakpoint
RESET lock_timeout;
