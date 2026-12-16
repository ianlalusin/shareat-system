-- 0343 - T-737 S4 batch 1: the indexes behind the deliveries, branch orders, issued documents, cash requests and stock counts lists.
-- Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 5, 6). Hand-authored per ADR-012 s5.
-- Journal idx 343; `when` = 1815708707084 = 1 day after the highest `when` on this branch (0341: 1815535907084) and on
-- origin/feat/t734-loyalty-s5-v2 (0342: 1815622307084).
--
-- WHAT IT ADDS (no table, no data change). Each index serves one query; the repo function is named after it.
--   X1 deliveries_store_delivered_idx        btree (store_id, delivered_on DESC, created_at DESC)
--        deliveriesRepo.listDeliveriesPage: where store_id = $1 and delivered_on between $2 and $3 order by delivered_on desc, created_at desc, id desc
--   X2 deliveries_store_reference_prefix_idx btree (store_id, upper(reference_no) text_pattern_ops) WHERE reference_no IS NOT NULL
--        deliveriesRepo.listDeliveriesPage, the lookup box: upper(reference_no) like upper('typed%')
--   X3 trade_orders_org_branch_date_idx      btree (org_id, requested_by_store_id, order_date DESC) WHERE requested_by_store_id IS NOT NULL
--        lowStockRepo.branchOrdersPage, the "this store asked" half of (store_id = $1 or requested_by_store_id = $1); the other half uses
--        trade_orders_org_store_date_idx (org_id, store_id, order_date)
--   X4 cash_requests_org_requested_idx       btree (org_id, requested_on DESC)
--        cashRequestsRepo.listRequestsPage: where org_id = $1 and requested_on between $2 and $3 order by requested_on desc
--   X5 count_sessions_store_counted_idx      btree (store_id, counted_on DESC, opened_at DESC)
--        countSessionsRepo.listCountSessionsPage: where store_id = $1 and counted_on between $2 and $3 order by counted_on desc, opened_at desc
--   X6 issued_documents_org_number_prefix_idx btree (org_id, upper(number) text_pattern_ops)
--        documentsRepo.listDocumentsPage, the lookup box: upper(number) like upper('DOC-2026%')
-- Already present, so NOT added: issued_documents_org_issued_idx (0259) serves the documents date range; supplier_invoices_org_supplier_date_idx
-- and supplier_invoices_invoice_no_prefix_idx (0340) serve the invoices on a supplier's page.
--
-- ROW SECURITY (ruling 6). Plain btree indexes on org_id / store_id and a date or upper(col): the planner may use them for the app role as well
-- as the owner, and the integration test asserts the plan per role. No trigram index, no LEAKPROOF.
--
-- NO new table, so no classification or RLS registry entry (0272, 0339, 0341 are the precedent).
--
-- LOCK BUDGET. The migrator applies every pending migration in ONE transaction, so CREATE INDEX CONCURRENTLY cannot run (same choice as 0272).
-- A plain CREATE INDEX takes a SHARE lock: reads go on, writes wait until commit. These tables are thousands of rows, so each build is well
-- under a second. SET LOCAL lock_timeout first so a busy table fails the deploy instead of queueing writers behind it; a failed deploy is
-- re-run, never edited. Every statement is its own breakpoint.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX "deliveries_store_delivered_idx" ON "deliveries" ("store_id", "delivered_on" DESC, "created_at" DESC);
--> statement-breakpoint
CREATE INDEX "deliveries_store_reference_prefix_idx" ON "deliveries" ("store_id", upper("reference_no") text_pattern_ops) WHERE "reference_no" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "trade_orders_org_branch_date_idx" ON "trade_orders" ("org_id", "requested_by_store_id", "order_date" DESC) WHERE "requested_by_store_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "cash_requests_org_requested_idx" ON "cash_requests" ("org_id", "requested_on" DESC);
--> statement-breakpoint
CREATE INDEX "count_sessions_store_counted_idx" ON "count_sessions" ("store_id", "counted_on" DESC, "opened_at" DESC);
--> statement-breakpoint
CREATE INDEX "issued_documents_org_number_prefix_idx" ON "issued_documents" ("org_id", upper("number") text_pattern_ops);
