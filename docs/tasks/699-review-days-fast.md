<!-- T-699 task spec (copied from BOSS spec, 11 Dec 2026). -->
> **Status:** SPEC READY 11 Dec 2026 (BOSS). No migration expected (if EXPLAIN shows an index is needed, STOP and ask BOSS for a number). Sonnet builder; Sonnet audit (money screen, but read-only change). Build after T-698 (both touch channel-settlements/review).

# T-699 — The "Review days" tab opens instantly (ERP UX batch item 1d, Ian 10 Dec)

## Ian's words (ERP-UI-UX-BATCH-INSTRUCTIONS.md §1d)
"Server-side pagination/filtering — load only the current page's rows and the counts, not the whole list. Move the heavy reads off the critical path. The target is a first paint that feels instant on the tab switch."

## Facts (origin/main d08072c; UI UX notes 11 Dec; re-check lines)
- Page: apps/erp/src/app/channel-settlements/review/page.tsx ~42-231. One `withOrgPrincipal` runs: `listReviewDays` (all filters), `can(override_period_lock)`, `listPeriodCharges`, and `getReviewDayDetail` only when `?day=` is set. Also `listReviewStores`, `listMissingFileDays` outside it. Then in memory: activeDays = not booked, bookedDays = booked (shortcut: latest 100 shown, folded), `pageSlice(activeDays, page)`.
- Domain: packages/domain/src/settlement-intake/review.ts `listReviewDays` ~122-200: `currentLinesForReview` loads EVERY current line for the filters (all history); `dayBlockersForLines` for pending lines; then a loop over ALL lines that `await`s `loanCheckForDay` once PER GRAB LINE (~145), including booked days; builds rows; sorts by invoice group date; filters needsAttention in memory; then `pandagoOnlyInvoices` and `pandagoOnlyUploads`.
- `needsAttention` = (pending AND (blockers OR differs)) OR `changedSinceBooked` — derived, not a column.
- So the cost grows with the whole booked history, and the per-line loan check is an N+1.

## Rulings (BOSS, 11 Dec)
R1. **Split the list by what needs work.** ACTIVE = pending + rejected + booked-with-`changedSinceBooked` (a changed booked day needs attention, so it must stay in view). BOOKED = booked AND NOT changedSinceBooked. Only ACTIVE gets the full derivation (blockers, loan check, differs). The BOOKED section never computes blockers or loan checks (a decided day shows none today: keep that).
R2. **Repo:** split `currentLinesForReview` into `activeLinesForReview(tx, orgId, filters)` (state filter in SQL; changedSinceBooked computed in SQL if it is a stored/derivable column — read how it is computed today and say) and `bookedLinesPage(tx, orgId, filters, {limit, offset})` + `countBookedLines(tx, orgId, filters)` with ORDER BY sales_date DESC, store name, id (stable). Same filters (stores the actor may review, platform, period). Keep `currentLinesForReview` only if other callers need it (grep; don't break them).
R3. **No N+1 loan check:** compute the loan check once per distinct Grab sales date in the ACTIVE set (memo map), not once per line. The result must be identical (test compares old vs new for a seeded set).
R4. **Paging:** ACTIVE stays one ordered list paged 25 per page as today (pageSlice is fine because ACTIVE is bounded by open work, not history). BOOKED is folded by default and shows only its count ("Booked days (N)"); its rows load only when opened (`?booked=open`, `&bpage=n`, 50 per page, server-side LIMIT/OFFSET). Remove the "latest 100" shortcut and its comment.
R5. **Heavy reads off the first paint:** `listPeriodCharges`, `listMissingFileDays`, `pandagoOnlyInvoices`/`pandagoOnlyUploads` keep their results but must not scale with booked history: check each for loops of awaited queries and batch them. If one is still slow on the seed (R6), render its section in a React `<Suspense>` boundary with a compact skeleton so the list paints first (read node_modules/next/dist/docs for this Next version's streaming rules before using it).
R6. **Prove it with numbers, not feel:** a throwaway seed of 1 org, 5 stores, 2 platforms, 365 days each (~3,650 lines; ~95% booked), plus 30 pending. Measure BEFORE (current main) and AFTER: (a) number of SQL statements for one page load (count via the db layer's query hook or pg_stat_statements on the _test DB), (b) server time for the page's data function (median of 5). Targets: AFTER statement count does NOT grow when booked history doubles (prove with 365 vs 730 days); AFTER median < 300 ms on BIBO. Put the four numbers in the report.
R7. **Behaviour stays the same:** same rows, same order, same words, same needsAttention, same filters, same deep links (`?day=` modal from T-697, `?page=`), same Reopen/Approve/Reject access. "Only days that need attention" filters ACTIVE only.

## Tests (each red without its fix; list mutants)
1. Equivalence: on a seeded set (pending, rejected, booked, booked-changed, Grab with loan lines, Foodpanda with a period charge, a pandago-only invoice), the new ACTIVE rows deep-equal the old function's non-booked + changed rows (keep the old function in the test file as the oracle, or snapshot it first).
2. A booked day with changedSinceBooked appears in ACTIVE, not BOOKED.
3. BOOKED paging: count right; page 2 has the next 50 in the stated order; filters apply; no blockers/loan check computed (spy).
4. Loan check called once per distinct Grab date (spy), result unchanged.
5. Statement count does not grow from 365 to 730 days of booked history (the R6 check as an integration test with a small seed: e.g. 20 vs 40 booked days; the count must be equal).
6. Existing t511-s5b review tests stay green, unedited (update only a test that pins the "latest 100" shortcut).
Mutants (minimum): changed-booked day put in BOOKED; loan check per line again; booked rows loaded when folded; OFFSET ignored; needsAttention filter applied to BOOKED.

## Gates and Done
tsc -p apps/erp (+ temp tsconfig for package tests); FULL unit; census write; guards; integration: packages/domain settlement-intake + channel-settlements groups and apps/erp channel-settlements tests on a fresh _test DB. Screenshots 1280 + 390: the tab with the booked section folded (count only) and opened on page 2. Report: the R6 numbers (before/after statements and ms, 365 vs 730). Branch feat/t699-review-fast; copy this spec into docs/tasks/699-review-days-fast.md; bible §13 row only if a rule changes (none expected); bundle; ≤ 10-line report.

## Out of scope
Changing what a blocker is, the loan check rules, the review words, or the modal; caching across requests; any migration (stop and ask).
