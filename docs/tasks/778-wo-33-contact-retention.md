# WO-33 (T-778): blank the contact details of old online orders

Needed before the first real online order. The setting `online.retention_days` (default 90, 7 to 365) exists and promises this; nothing does it yet. No migration: 0360 already grants the columns and has `personal_cleared_at`.

## Rule
1. A job, over every org, blanks `contact_name`, `contact_phone`, `contact_email`, `address`, `address_notes`, `geo_lat`, `geo_lng`, `notes`, `wallet_reference` and `cancel_reason`, and sets `personal_cleared_at`, on every website order whose `updated_at` is older than `online.retention_days` days and that is not blanked yet. **Any status:** an order nobody touched for that long is dead, even if it still says accepted. Status, lines, totals, session, tender and who confirmed stay. `updated_at` stays as it was.
2. Host it as a third sweep in `scripts/count-expiry-sweep.ts`, beside `runSiteOrderExpiryJob` and built the same way (`packages/domain/src/site/expire.ts`: every org, `withSystemOrgPrincipal`, error class and SQLSTATE only). No new timer, so Ian has one to arm, not two. One UPDATE per org, safe to run every five minutes. A failure in one org or one sweep does not stop the others, and still exits non-zero. (The social message purge is no model: no timer runs it.)
3. Counts only in logs, and one audit row per org and run that blanked something, written the way the count expiry writes its own. A run that blanks nothing writes nothing. Never a value.
4. A blanked order shows on no list by phone, and its status page still answers by its token with no contact details. Check both; WO-4 was written for it.
5. The kitchen note copied onto the table lines at Accept stays: those rows are frozen by `table_session_lines_guard`. Accepted, because the website's notes box is for the kitchen only (WO-9b: label "Notes for the kitchen", hint "Food only. Address and phone have their own boxes.").

## Tests, each shown to fail first
Older than the limit is blanked in every status; one day younger is not; a changed setting changes the day; run twice writes nothing the second time; two orgs with different settings; totals and lines unchanged; the audit row and the log hold no name, phone, address or reference; the org-isolation test for the job. Mutants: leave out one column; blank by `created_at`; skip the "not blanked yet" test.

## Docs
Settings help text says what is really blanked and drops "nightly" (it is a five-minute sweep); `docs/ops/README.md` job list; the site README; `docs/ask-erp-manual.md` if it lists the online settings.

## BOSS, 27 Dec, after the build
- The reason staff type at Reject, Cancel or Take back also stands in the activity log and on the voided bill, and a wallet reference on the sale's payment. These are records of the business and are not blanked. Accepted.
- The check that one wallet reference confirms only one order no longer sees orders already blanked. Accepted: they are at least 7 days old, and 90 by default.
