-- 0329 - T-726 R1a: the sales day's note, the replay link's v1_checks, and the money_account master-link entity.
-- Spec: docs/tasks/726-replay-r1a-sales-day-complete.md. Hand-authored per ADR-012 s5.
-- Journal idx 329; `when` = 0327's (1814326307084) + 2 days = 1814499107084 (0328 is T-722, PR #521; its `when` 1814412707084 sits between) (the journal guard: `when` advances at least one day per idx). Renumbered from 0323 at merge (0323-0326 were taken on origin/main).
--
-- WHAT IT ADDS
--   sales_days.note            text null, at most 1000 characters: v1's report notes and flag, kept by the replay and editable on the day's Edit.
--   v1_replay_links.v1_checks  jsonb null: {field: value} v1 held for a field ANOTHER v2 record owns (remittance, expense...); the match page compares it later.
--   v1_master_links entity     'money_account' added to the entity check (a v1 payment/cash account id -> the v2 money account), for the remittance kind.
-- No new table, no capability, no RLS change. Existing rows keep NULL.
-- LOCK BUDGET: lock_timeout 5s first; two nullable ADD COLUMNs without default (catalog-only), one CHECK swap on the small v1_master_links table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "sales_days" ADD COLUMN "note" text;
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_note_length_check" CHECK ("note" IS NULL OR char_length("note") <= 1000);
--> statement-breakpoint
ALTER TABLE "v1_replay_links" ADD COLUMN "v1_checks" jsonb;
--> statement-breakpoint
ALTER TABLE "v1_master_links" DROP CONSTRAINT "v1_master_links_entity_check";
--> statement-breakpoint
ALTER TABLE "v1_master_links" ADD CONSTRAINT "v1_master_links_entity_check" CHECK ("entity" in ('item','supplier','customer','person','employment','position','money_account'));
--> statement-breakpoint
RESET lock_timeout;
