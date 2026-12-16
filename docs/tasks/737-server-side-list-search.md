# T-737: Growing lists search in the database, with the right indexes

Status: SPEC (BOSS, 16 Dec 2026). Ian approved the direction on 16 Dec ("yes").
Evidence: a read-only census of every search box (Haiku, origin/main, 16 Dec). File:line references below are from that census; builders re-check them.

## Goal (bible §1.2d)
A list that grows every day must stay fast after years of data, and must never hide records from a search. Today almost every ERP search box loads the whole table, then filters in JavaScript. Two lists also cap silently: trade orders at 200 per store (`packages/db/src/repo/trade.ts:104`) and money transfers at 50 (`apps/erp/src/app/money-transfers/lib.ts:115`), so a search there misses older rows.

## Standing rule (bible §13 row, to be added in S0)
Any list whose table grows with business activity uses **server-side paging and filters**.
- **Default range:** a date range, defaulting to the current month, where the record has a date.
- **Lookup box:** an exact or prefix lookup for the number people hold (receipt no., invoice no., reference).
- **Name search:** only where people search by name or phone.
- **Index:** every filter has a matching index.
- **Short lists stay as they are:** short, slow-growing master lists may keep client-side filtering. These include money accounts, expense categories, stations, positions and price lists, all under about 500 rows by design.

Which list needs what, as ruled:

| List | Filters | Lookup | Index |
|---|---|---|---|
| Sales days | store, date range | none | (org_id, store_id, business_date), check it exists |
| POS receipts | store, date range | receipt no. (exact) | (org_id, store_id, receipt_no) on pos_sales_receipts; none exists today |
| Supplier invoices (/ap) | supplier, status, date range | invoice no. (prefix) | (org_id, supplier_id, invoice_date); (org_id, upper(invoice_no) text_pattern_ops) |
| Expenses | store, category, date range | payee/note text | (org_id, store_id, expense_date); trigram on payee and description only if S0 shows volume |
| Payments | supplier, date range | reference (prefix) | (org_id, paid_at); (org_id, upper(reference) text_pattern_ops) |
| Trade orders | store, status, date range | reference no. | (org_id, store_id, created_at); remove the 200 cap |
| Money transfers | account, date range | reference | (org_id, transfer_date); remove the 50 cap |
| Journal | account, date range | source document | existing (source_type, source_id) plus (org_id, entry_date) |
| Customers, suppliers | none | name / phone / TIN | GIN trigram on lower(name); exact on TIN |
| Persons (staff hire search, loyalty members later) | none | name / phone | GIN trigram on lower(display_name) and lower(last_name, first_name); phone uses the existing unique index on person_identities |
| Items | kind, category | name / code / barcode | existing items_name_trgm_idx, which must actually be used (see S2) |

## Rulings (BOSS)
1. **One shared server-paged list.** It follows the PagedTable/DataTable pattern but reads `searchParams` (page, q, from, to, filters) and calls one repo function per list. That function returns `{ rows, total, page }` with LIMIT/OFFSET (or keyset by date and id where the list is ordered by date). A list never loads its whole table.
2. **The query shape must fit the index.**
   - Name search: `lower(col) LIKE '%' || lower($q) || '%'` (or `%` similarity with `pg_trgm.similarity_threshold`) on a GIN `gin_trgm_ops` index of `lower(col)`.
   - Reference prefix: `upper(col) LIKE upper($q) || '%'` on a `text_pattern_ops` btree.
   - Exact match: `=`.
   - Each new index gets a test running `EXPLAIN` on a seeded table (≥ 5,000 rows) that asserts the plan uses that index, not a Seq Scan.
3. **`similarity()` in WHERE is replaced.** In `items.ts:619-623, 861-866` and `menu.ts:948-978` it is replaced with the `%` operator (index-served), keeping `similarity()` only for ORDER BY. `menu_items` gets a trigram index on lower(name).
4. **The hidden-rows bug comes first.** Trade orders and money transfers keep their current look, but page through all rows and search in SQL. A record older than the old cap must be findable.
5. **Indexes are created without blocking.** Migrations are hand-authored (ADR-012 §5) and use `CREATE INDEX` with `lock_timeout` like migration 0272. Every new index is listed in the migration header with the query it serves.

## Slices
- **S0 (BOSS, docs):** bible §13 row for the standing rule; RULES.md line ("a growing list pages in the database; see T-737"); a guard listing the page.tsx files that load a growing table without a page/limit argument, as a shrink-only list (pattern of `page-header-shared.test.ts`).
- **S1 (Sonnet, first):**
  - The hidden-rows fix for trade orders and money transfers.
  - The shared server-paged list (component plus repo helper).
  - Moving /items onto it: server search on name/code/barcode using items_name_trgm_idx, kind and category filters, page size 50; the barcode scan still goes straight to the item.
  - The `similarity()` → `%` fix for items and menu.
  - Tests: an old trade order and transfer are findable; items search plans use the index (EXPLAIN); paging totals are right; tenant isolation (org A never sees org B).
- **S2 (Sonnet):** customers, suppliers and persons (hire search) get trigram indexes plus server search. /ap invoices, payments and expenses get date range plus lookup, with indexes.
- **S3 (Sonnet):** POS receipts list with receipt-number lookup and its index; journal date range plus account; sales days checked against the rule.
- **S4:** the remaining pages on the guard's list, in batches. The guard's list must reach zero for growing tables.

## Done when
- No page that lists a growing table loads it without a LIMIT; the guard is green with an empty list for growing tables.
- Every search over a growing table is served by an index, proved by an EXPLAIN test per index.
- No list silently caps its rows.
- Pages open on the current month by default.

## Not in scope
- Full-text search across documents.
- The customer app (it has no search box).
- Loyalty member search, which T-734 builds; it must follow this rule, and its review checks that.

## Ruling 6 (BOSS, 16 Dec, after S1): trigram indexes under RLS
S1 found that under row security the app role cannot use a trigram index. Postgres won't push `lower()`, `LIKE` or `%` into a GIN index for a non-owner unless those functions are LEAKPROOF, and only a superuser can mark them.

**Decision:** do NOT mark core functions LEAKPROOF.
- Marking them is superuser-only, applies to the whole cluster, and weakens the RLS guarantee for every table.
- At our scale it isn't needed. The RLS predicate (`org_id = current org`) is served by the org btree, so a search scans one org's rows: a few thousand items or people, which takes milliseconds.
- Keep the trigram indexes. They serve owner-role jobs (dedupe, imports) and cost little.
- The EXPLAIN tests assert what is true for each role: owner uses GIN; app role uses the org index, not a full-table scan across orgs.

**Revisit trigger:** any searched table passes ~50,000 rows in one org (likely first: persons with loyalty members, or POS receipts).
- Then add a SECURITY DEFINER search function for that table. It sets search_path, takes the org explicitly from the verified session, returns only the listed columns and LIMITs.
- This is the project's existing definer pattern (T-734 loyalty sign-in).

**Also for S2:** /items still loads every item for the "Variation of" picker. Move it to a server-searched picker.
