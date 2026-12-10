-- 0315 - T-659 S4 fix pass: a new quarantine reason, 'face_deferred_too_long' (BOSS ruling, 10 Dec 2026).
-- Hand-authored per ADR-012 s5. Journal idx 315: 0314's 1813203107084 + 86400000 = 1813289507084.
--
-- WHY. A face punch the relay cannot decide yet (a passcode-pad pause, or no key to open it) is left unprocessed and read again on the next run. Left alone it was read
-- again until the document's own expiry and, with 500 unordered reads per run, enough of them starved normal punches. A face event may now be deferred for at most 24 hours; after that
-- it is quarantined with this reason, so a manager sees it on the attendance lane page. No new table, no new column: only the closed set the CHECK allows grows by one word.
-- LOCK BUDGET: lock_timeout 5s first; one small table, drop and re-add of one CHECK in the same transaction.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "inbox_quarantine" DROP CONSTRAINT "inbox_quarantine_reason_check";
--> statement-breakpoint
ALTER TABLE "inbox_quarantine" ADD CONSTRAINT "inbox_quarantine_reason_check" CHECK ("reason_code" in ('malformed','unknown_device','revoked_device','unknown_credential','method_disabled','store_mismatch','future_timestamp','internal_error','face_deferred_too_long'));
