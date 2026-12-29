-- 0369 - DEF-1107: record which money account each remittance allocation settled.
-- Hand-authored per ADR-012 s5. Journal idx 369; `when` = 0368's (1817868707084) + 86400000 = 1817955107084.
--
-- WHY. Today remittance_allocations keys on (remittance_id, business_date, source) with no money account.
-- Handing over drawer cash today and the same day's wallet money tomorrow left a false shortage open, and a drawer
-- expense dated that day after the handover hid online money still owed.
--
-- Existing rows keep from_money_account_id = NULL and stay pooled at the day level (never guessed).
-- One handover may now carry both cash and wallet lines settling the same date, so the unique index gains
-- from_money_account_id with NULLS NOT DISTINCT (duplicate legacy NULL rows remain refused).
--
-- LOCK BUDGET: lock_timeout 5s first; nullable ADD COLUMN (metadata only), FK added NOT VALID then validated,
-- unique index replaced on a small table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "remittance_allocations" ADD COLUMN "from_money_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "remittance_allocations"
	ADD CONSTRAINT "remittance_allocations_from_money_account_id_money_accounts_id_fk"
	FOREIGN KEY ("from_money_account_id") REFERENCES "money_accounts" ("id") ON DELETE RESTRICT NOT VALID;
--> statement-breakpoint
ALTER TABLE "remittance_allocations" VALIDATE CONSTRAINT "remittance_allocations_from_money_account_id_money_accounts_id_fk";
--> statement-breakpoint

DROP INDEX "remittance_allocations_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX "remittance_allocations_unique"
	ON "remittance_allocations" USING btree ("remittance_id", "business_date", "source", "from_money_account_id")
	NULLS NOT DISTINCT;
--> statement-breakpoint
CREATE INDEX "remittance_allocations_from_account_idx"
	ON "remittance_allocations" ("business_date", "from_money_account_id");
--> statement-breakpoint

CREATE TRIGGER "remittance_allocations_from_money_account_id_same_org_trg"
	BEFORE INSERT OR UPDATE OF "from_money_account_id", "remittance_id" ON "remittance_allocations"
	FOR EACH ROW EXECUTE FUNCTION "assert_same_org_via_parent"('from_money_account_id', 'remittances', 'remittance_id', 'money_accounts');
--> statement-breakpoint

RESET lock_timeout;
