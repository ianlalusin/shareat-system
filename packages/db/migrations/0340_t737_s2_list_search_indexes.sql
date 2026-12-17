-- 0340 - T-737 S2: the indexes behind the customers, suppliers, hire-search, supplier-invoice, payment and expense lists.
-- Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 5, 6). Hand-authored per ADR-012 s5. Number renumbered at merge if main moved.
-- Journal idx 340; `when` = 0339's 1815363107084 + 1 day = 1815449507084.
--
-- WHAT IT ADDS (no table, no data change). Each index serves one query; the query's repo function is named after it.
--   X1  customers_name_trgm_idx              GIN (lower(name) gin_trgm_ops)             customersRepo.listRegisterPage: lower(c.name) like '%word%'
--   X2  customers_contact_trgm_idx           GIN (lower(contact_no) gin_trgm_ops)       customersRepo.listRegisterPage: lower(c.contact_no) like '%word%'
--   X3  suppliers_name_trgm_idx              GIN (lower(name) gin_trgm_ops)             apRepo.listSuppliersPage: lower(name) like '%word%'
--   X4  suppliers_contact_trgm_idx           GIN (lower(contact_no) gin_trgm_ops)       apRepo.listSuppliersPage: lower(contact_no) like '%word%'
--   X5  suppliers_org_tin_idx                btree (org_id, lower(regexp_replace(tin, '[[:space:]-]', '', 'g'))) WHERE tin IS NOT NULL  apRepo.listSuppliersPage: the TIN typed whole, spaces and dashes ignored on both sides
--   X6  persons_display_name_trgm_idx        GIN (lower(display_name) gin_trgm_ops)     personsRepo.searchPersons: lower(display_name) like '%word%'
--   X7  persons_full_name_trgm_idx           GIN (lower(last || ' ' || first || ' ' || middle))  personsRepo.searchPersons: the name parts, any order
--   X8  supplier_invoices_org_date_idx       btree (org_id, invoice_date)               apRepo.listSupplierInvoicesPage: the date range (default this month), newest first
--   X9  supplier_invoices_org_supplier_date_idx  btree (org_id, supplier_id, invoice_date)   ... plus one supplier
--   X10 supplier_invoices_invoice_no_prefix_idx  btree (org_id, upper(invoice_no) text_pattern_ops)  ... the invoice-number prefix: upper(invoice_no) like 'ABC%'
--   X11 ap_payments_org_date_idx             btree (org_id, business_date)              apRepo.listApPaymentsPage: the date range
--   X12 ap_payments_org_supplier_date_idx    btree (org_id, supplier_id, business_date) ... plus one supplier
--   X13 ap_payments_reference_prefix_idx     btree (org_id, upper(reference_no) text_pattern_ops)  ... the reference prefix
--   X14 expenses_org_store_date_idx          btree (org_id, store_id, business_date)    expensesRepo.listExpensesPage: one store, date range
--   X15 expenses_org_category_date_idx       btree (org_id, category_id, business_date) ... one category, date range
--   X16 expenses_particulars_trgm_idx        GIN (lower(particulars) gin_trgm_ops)      ... the text box: lower(particulars) like '%word%'
-- The /items "Variation of" picker needs none: items_name_trgm_idx (0050) and items_code_trgm_idx (0339) already serve it.
--
-- RLS (ruling 6, no LEAKPROOF). Under row-level security the planner will not push lower() / LIKE into a GIN index for the app role, so the
-- app role reads ONE org's rows through the org btree and filters them (a few thousand rows, milliseconds). The trigram indexes serve
-- owner-role jobs (dedupe, imports) and the day a SECURITY DEFINER search function is added (revisit at ~50,000 rows in one org). The btree
-- indexes on (org_id, date ...) and the text_pattern_ops prefix indexes are plain column / upper() lookups the app role can use as well as the
-- owner; packages/db/tests/integration/t737-s2-list-search.test.ts asserts what is true for EACH role.
--
-- NO new table, so no classification or RLS registry entry (0272, 0339 are the precedent).
--
-- LOCK BUDGET. The migrator applies every pending migration in ONE transaction, so CREATE INDEX CONCURRENTLY cannot run (same choice as 0272).
-- A plain CREATE INDEX takes a SHARE lock: reads go on, writes wait until commit. These tables are thousands of rows (expenses ~12,000 after the
-- v1 replay; the rest far fewer), so each build is well under a second. SET LOCAL lock_timeout first so a busy table fails the deploy instead of
-- queueing every writer behind it; a failed deploy is re-run, never edited. Every statement is its own breakpoint.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX "customers_name_trgm_idx" ON "customers" USING gin (lower("name") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "customers_contact_trgm_idx" ON "customers" USING gin (lower("contact_no") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "suppliers_name_trgm_idx" ON "suppliers" USING gin (lower("name") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "suppliers_contact_trgm_idx" ON "suppliers" USING gin (lower("contact_no") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "suppliers_org_tin_idx" ON "suppliers" ("org_id", (lower(regexp_replace("tin", '[[:space:]-]', '', 'g')))) WHERE "tin" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "persons_display_name_trgm_idx" ON "persons" USING gin (lower("display_name") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "persons_full_name_trgm_idx" ON "persons" USING gin (lower(coalesce("last_name", '') || ' ' || coalesce("first_name", '') || ' ' || coalesce("middle_name", '')) gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "supplier_invoices_org_date_idx" ON "supplier_invoices" ("org_id", "invoice_date");
--> statement-breakpoint
CREATE INDEX "supplier_invoices_org_supplier_date_idx" ON "supplier_invoices" ("org_id", "supplier_id", "invoice_date");
--> statement-breakpoint
CREATE INDEX "supplier_invoices_invoice_no_prefix_idx" ON "supplier_invoices" ("org_id", upper("invoice_no") text_pattern_ops);
--> statement-breakpoint
CREATE INDEX "ap_payments_org_date_idx" ON "ap_payments" ("org_id", "business_date");
--> statement-breakpoint
CREATE INDEX "ap_payments_org_supplier_date_idx" ON "ap_payments" ("org_id", "supplier_id", "business_date");
--> statement-breakpoint
CREATE INDEX "ap_payments_reference_prefix_idx" ON "ap_payments" ("org_id", upper("reference_no") text_pattern_ops);
--> statement-breakpoint
CREATE INDEX "expenses_org_store_date_idx" ON "expenses" ("org_id", "store_id", "business_date");
--> statement-breakpoint
CREATE INDEX "expenses_org_category_date_idx" ON "expenses" ("org_id", "category_id", "business_date");
--> statement-breakpoint
CREATE INDEX "expenses_particulars_trgm_idx" ON "expenses" USING gin (lower("particulars") gin_trgm_ops);
