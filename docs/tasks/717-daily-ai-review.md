# T-717 — Daily review: a nightly read of what every store recorded, as an ERP page and a morning email

**Ian, 2026-12-13 (verbatim):** "i can also board an ai to erp that reviews the data that are being recorded daily can we do that is it nice to have?" → "yes write T-717, ERP page and email".
**Trigger case:** a manager marked a Foodpanda wastage "paid by platform" by hand in v1 (13 Dec, 4:46 PM, no note). Ian found it himself. This task exists so the system finds the next one.

## Goal
Every morning the owner sees, in one short list, what was recorded yesterday at every store that deserves a human look — ranked, in plain words, each line linking to the record. The reviewer READS and REPORTS. It never changes, approves, voids or posts anything.

## Shape (decided)
1. **Rules find, the model writes.** Detection is deterministic SQL/domain checks (cheap, exact, testable, mutant-killable). The model only (a) ranks and groups the day's hits and (b) writes each in one plain sentence. The model never decides whether something is a hit, and never sees data the recipient could not open.
2. **Build on the existing findings watchdog** (`packages/domain/src/findings`, T-135): findings are derived on read, acknowledgements expire. Daily-review checks are a new family of detectors with `kind` prefix `daily_`, evaluated for ONE business day per store. Reuse `findingsRepo` patterns; SQL only in `packages/db/src/repo`.
3. **Nightly job** on the shared scheduler harness (`packages/domain/src/scheduler`, `runJobForOrg`, `listOrgsToRun`, a `scheduler_runs` row; contract: docs/discovery/34-scheduled-job-pattern.md). Runs after the day-import sweep. Idempotent per (org, business day): re-running replaces that day's digest, never duplicates.
4. **Stored digest** table `daily_reviews(org_id, business_day, generated_at, hits jsonb, summary text, model, cost, status)` — hand-authored migration (ADR-012), classified in `cutover/classification.ts` and `rls/registry.ts`, RLS same-org. The hits are stored as produced so the page and the email show the same thing and a re-read is free.
5. **AI call** through the existing AI hub (`packages/domain/src/ai` — call.ts / hub.ts; model and on/off set on the AI hub settings screen, never hard-coded). If AI is off or the call fails, the digest is still produced with the rules' own one-line text, unranked, and says "Summary not written: <reason>". The model receives only the hit list (kind, store name, amounts, person names as already visible to the recipient, record links) — no raw tables.

## The first rules (v1 of the rule set; each a `daily_*` detector with a test that fires and a mutant that kills it)
| # | Kind | Fires when (for the business day) |
|---|---|---|
| 1 | `daily_override` | Any action recorded with an override/bypass/"went past a limit" reason (salary-advance over cap, admin bypass on settlements, period-lock override, credit-limit override). Names who and the reason. |
| 2 | `daily_self_approval` | The same person requested and approved/verified the same record. |
| 3 | `daily_manual_platform_close` | A platform wastage closed `platform_paid` by a person rather than by a settlement (after T-716 this should be zero; it guards the rule). |
| 4 | `daily_big_wastage` | A wastage over the store's own threshold (median × N of the last 60 days; N on a settings screen, default 3). |
| 5 | `daily_big_expense` | Reuse `expenseAlertThresholds` (T-639); one line per breach. |
| 6 | `daily_cash_difference` | Till/remittance short or over beyond the store's tolerance setting. |
| 7 | `daily_refund_void` | Refunds or voids above a count or amount per cashier per day (settings screen). |
| 8 | `daily_late_edit` | A record for an earlier day edited/voided today (back-dating), with who. |
| 9 | `daily_missing` | Expected but absent: sales day not submitted, POS day not imported, staff clocked in with no time-out, a settlement day with a payout file but no match. |
| 10 | `daily_advance` | A salary advance granted today above the person's usual, or to someone with an overdue balance. |

Every threshold is a business setting with a UI door (house rule: no hard-coded business settings): a "Daily review" section on the AI hub or Findings settings screen, audited, capability `manage_ai_hub` (or the findings settings capability — reuse whichever governs those screens today).

## The page — `/daily-review`
- Default: yesterday, all stores the viewer can open; a date picker for earlier days. The top-bar store narrows it (T-711 rule) — "All stores" is allowed here because it is a consolidated view.
- Summary paragraph (from the model) on top, then a table: rank, store, what happened (one sentence), amount, who, link to the record. Phone: stacked rows.
- Each hit can be **acknowledged** with a note (reuses finding acknowledgement, 30-day expiry). Acknowledging does not change the record.
- A viewer sees only hits for stores they can open and kinds whose records they could open (filter at read, per capability). Capability to see the page: `view_daily_review` — new, granted by default to owner/admin; add to `docs/decisions/CAPABILITY-MATRIX.md` with a test that the ✗ fires.

## The email
- Sent after the job finishes (target 6:00 AM Manila) to each person who holds `view_daily_review` AND has opted in on their own profile ("Email me the daily review" switch, default on for owner). The body is the same digest filtered to that person's stores; plain HTML, links to `/daily-review?date=`. Subject: "Daily review — <date> — <n> to look at" (or "nothing to look at").
- **Email sender does not exist yet in v2.** Add `packages/core` mail module with one transport chosen by env (SMTP host/user/password/from); no provider SDK. Missing env → the job still writes the digest and the page shows "Email not sent: email is not set up". Sending is logged (who, when, ok/failed); a failure never fails the job.
- **Needs Ian before go-live:** which mailbox sends (e.g. a Google Workspace account with an app password, or a transactional provider). The build does not wait on this; the email switches on when the env is set.

## Not in scope
Acting on hits (voiding, charging, locking); AI deciding what is a hit; reviewing v1 data (v2 only); per-hit chat ("ask why") — Ask ERP already covers questions.

## Tests (minimum)
Each rule: fires on its case, silent on the control, mutant killed. Job: idempotent re-run, AI off/failing still produces the digest, scheduler row written. Page: scoping (a Malvar-only manager never sees a Lipa hit; a kind whose record they cannot open is hidden), acknowledgement. Email: per-recipient filtering, opt-out respected, missing env → not sent + logged, transport failure does not fail the job. Capability matrix ✗ test. Migration test like neighbours.

## Slices
S1 schema + rules 1–5 + job (no AI) + page. S2 rules 6–10 + settings screen. S3 AI summary/ranking via AI hub. S4 mail module + email + profile opt-in. Each slice merges on its own.

## Slice 2 - what was built (2026-12-14, no migration)
Rules 6-10 and their limits, plus the slice-1 audit's index fix. Bible §13 row 549.
| Rule | Reads | Limit (business rule, default; "Daily review" group on /settings/business-rules) |
|---|---|---|
| 6 `daily_cash_difference` | `till_count_lines` (moment = close, counted - expected, the shift's business date); `remittance_variances` (signed, its business date) | `daily_review.cash_difference_tolerance` 50.00 pesos; exactly the tolerance is fine |
| 7 `daily_refund_void` | `pos_refunds` (recorded_by, recorded_at) + voided `table_sessions` (voided_by, voided_at_device), per store and cashier | `refund_void_max_count` 3 (refunds + voids; the 4th lists); `refund_void_max_amount` 2000.00 pesos |
| 8 `daily_late_edit` | sales days voided (void stamp) and edited/re-imported/platform-figure/reopened (audit_log `sales_days`); expenses voided; channel settlements voided; staged settlement days reopened/un-booked (audit_log `settlement_day_lines`); wastages re-opened by a settlement void (audit_log `order_wastages`) - each for a business day earlier than the reviewed one | none |
| 9 `daily_missing` | active stores with sales-day history and no submitted/verified day; live POS v1 links with no `sales` day feed; `attendance_days` with the `missing_out` anomaly; current `settlement_day_lines` with a payout upload, still pending, and no recorded figure | none |
| 10 `daily_advance` | `salary_advances` paid that day vs the person's earlier paid advances (median); an earlier advance whose `staff_deduction_agreements` row is still `active` | `advance_usual_multiplier` 2 times; `advance_overdue_days` 60 days |
Not covered: wastage edits other than the settlement-void re-open (nothing else audits them); refund/void hits link to `/pos/receipts` and `/till`, `/remittance` (screens, not the single record). The page labels each kind in plain words and shows "Change the limits" to people who hold `manage_business_rules`. Every day filter is now a range on the raw timestamp column (index-friendly).
