-- 0317 - T-705: the loan-dock statement. Spec: C:\shareat\705-spec.md (Ian, 12 Dec 2026: "build B"). Hand-authored per ADR-012 s5.
-- Journal idx 317; `when` = 0316's (1813375907084) + 1 x 86400000 = 1813462307084.
--
-- WHAT IT ADDS
--   settlement_loan_statements   one row per "this much of loan L's payment on date D was taken from store S's payout" where S is NOT the loan's store.
--                                The row carries the journal entry it posted and, once reversed, the reversing entry. Append-style: the app role may INSERT,
--                                and UPDATE only reversal_entry_id (never a money column). Partial unique (loan, paying store, date) WHERE not reversed.
-- WHY: Grab takes one Lipa loan's daily payment partly from Lipa's payout and partly from Malvar's, and Malvar has no settlement files yet.
-- LOCK BUDGET: lock_timeout 5s first; one new, empty table (its FKs take SHARE ROW EXCLUSIVE on loans, stores, journal_entries, persons for the length of the transaction).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "settlement_loan_statements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"paying_store_id" uuid NOT NULL,
	"settlement_date" date NOT NULL,
	"amount" numeric(14,2) NOT NULL,
	"reason" text NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"reversal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_loan_statements_amount_positive_check" CHECK ("amount" > 0),
	CONSTRAINT "settlement_loan_statements_amount_finite_check" CHECK ("amount" > '-Infinity'::numeric AND "amount" < 'Infinity'::numeric),
	CONSTRAINT "settlement_loan_statements_reason_check" CHECK (length(btrim("reason")) > 0),
	CONSTRAINT "settlement_loan_statements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT,
	CONSTRAINT "settlement_loan_statements_loan_id_same_org_fk" FOREIGN KEY ("org_id", "loan_id") REFERENCES "loans" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "settlement_loan_statements_paying_store_id_same_org_fk" FOREIGN KEY ("org_id", "paying_store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "settlement_loan_statements_journal_entry_id_same_org_fk" FOREIGN KEY ("org_id", "journal_entry_id") REFERENCES "journal_entries" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "settlement_loan_statements_reversal_entry_id_same_org_fk" FOREIGN KEY ("org_id", "reversal_entry_id") REFERENCES "journal_entries" ("org_id", "id") ON DELETE RESTRICT,
	CONSTRAINT "settlement_loan_statements_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX "settlement_loan_statements_org_date_idx" ON "settlement_loan_statements" ("org_id", "settlement_date");
--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_loan_statements_live_key" ON "settlement_loan_statements" ("loan_id", "paying_store_id", "settlement_date") WHERE "reversal_entry_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "settlement_loan_statements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "settlement_loan_statements" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "settlement_loan_statements_org_isolation" ON "settlement_loan_statements" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "settlement_loan_statements" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("reversal_entry_id") ON "settlement_loan_statements" TO "shareat_app";
