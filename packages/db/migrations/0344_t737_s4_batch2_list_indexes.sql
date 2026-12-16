-- 0344 - T-737 S4 batch 2: the indexes behind the resolved transit discrepancies and the usage register lists.
-- Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 5, 6). Hand-authored per ADR-012 s5.
-- Journal idx 344; `when` = 1815795107084 = 1 day after the highest `when` on this branch (0343: 1815708707084).
--
-- WHAT IT ADDS (no table, no data change). Each index serves one query; the repo function is named after it.
--   Y1 trade_discrepancies_store_created_idx btree (store_id, created_at DESC)
--        lowStockRepo.discrepancyList, the resolved page: where store_id = $1 and status = 'resolved' and created_at >= $2 and created_at < $3 order by created_at desc, id desc
--        (the existing partial trade_discrepancies_blocking_idx serves only the unresolved rows)
--   Y2 stock_usage_store_used_idx            btree (store_id, used_on DESC, created_at DESC)
--        stockUsageRepo.listUsageRecordsPage: where store_id = $1 and (status = 'draft' or used_on between $2 and $3) order by used_on desc, created_at desc, id desc
-- Already present, so NOT added: social_conversations_org_status_idx (org, status, last_inbound_at) serves the inbox; voucher_batches_org_idx (org, created_at)
-- serves the voucher batches; ar_charges_org_customer_idx / ar_collections_org_customer_idx serve one customer's register (a customer has tens of rows, not millions);
-- persons_display_name_trgm_idx (0340) serves the /admin/users name search for the owner role (the app role uses the org btree, ruling 6).
--
-- ROW SECURITY (ruling 6). Plain btree indexes on store_id and a date: the planner may use them for the app role as well as the owner, and the
-- integration test asserts the plan per role. No trigram index, no LEAKPROOF.
--
-- NO new table, so no classification or RLS registry entry (0272, 0339, 0341, 0343 are the precedent).
--
-- LOCK BUDGET. The migrator applies every pending migration in ONE transaction, so CREATE INDEX CONCURRENTLY cannot run (same choice as 0272).
-- A plain CREATE INDEX takes a SHARE lock: reads go on, writes wait until commit. These tables are thousands of rows, so each build is well
-- under a second. SET LOCAL lock_timeout first so a busy table fails the deploy instead of queueing writers behind it; a failed deploy is
-- re-run, never edited. Every statement is its own breakpoint.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX "trade_discrepancies_store_created_idx" ON "trade_discrepancies" ("store_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX "stock_usage_store_used_idx" ON "stock_usage_records" ("store_id", "used_on" DESC, "created_at" DESC);
