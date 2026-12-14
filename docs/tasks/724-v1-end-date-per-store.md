# T-724 - "Last day on v1" is a per-store setting, not two constants (DEF-1031 / audit W-N4)

Ian, 14 Dec 2026. Bible row 547. Migration 0321 (number taken from origin/main at the time; renumber at merge if another lane claimed it). URGENT: must merge before 31 Dec 2026.

## Why
Two hard-coded dates ended v1 for EVERY store on 2026-12-31: the v1 POS day-feed import (v1 -> v2) stopped after it (`V1_DAY_FEED_LAST_DATE`, T-551), and the v2 POS -> v1 bridge stopped after it (`V1_BRIDGE_LAST_DATE`, T-531). Ian's decision: Lipa switches ERP + POS + Customer to v2 in February 2027 and all of January is replayed from v1 into v2; Malvar stays on v1 after that. One global date is wrong.

## Ruling
One nullable date per store, "Last day on v1": `pos_v1_store_links.v1_last_day date null`. NULL = the store is still on v1, no end (every existing row). A business date AFTER it is skipped by the day-feed sweep and refused by `importSalesDay` / `reimportSalesDay`, and skipped by `sendV1Bridge` / refused by `resendV1Bridge` and `buildV1BridgePayload`, with a sentence that names the store's date (`v1LastDaySentence`). Both constants are gone.

## Where
- Rule: `packages/domain/src/pos/v1-last-day.ts` (`isAfterV1LastDay`, `v1LastDaySentence`); `v1BridgeDateAllowed(businessDate, v1LastDay)`.
- Import: `sales-days/import.ts` (refusal after the link is read, before any fetch), `pos/day-import-job.ts` (per-link `lastDate` and gap end), sales-day pages (`new`, `[id]`): max date, sentence and Re-import follow the store's date.
- Bridge: `pos/v1-bridge-payload.ts` (`buildV1BridgePayload` takes `v1LastDay`), `pos/day-close.ts` (`sendV1Bridge`, `resendV1Bridge`, `listDayCloses`' v1 status read the store's link), `pos/preflight.ts` (the alias and key-file items use the store's date; `deps.today` stays injectable for tests).
- Setting: ERP Settings > Old POS link, a linked store's existing Edit ("Link to old POS"): field "Last day on v1", help "After this day, sales are no longer copied from or sent to the old POS. Leave empty while the store is still on v1." Saved by `linkStoreToPos` (capability `manage_chart_of_accounts`, authorize first, then `assertFieldRules` with the optional `date` rule `SETTINGS_POS_LINK_RULES.v1LastDay`). Audit: the existing `link_store_to_pos` row now carries `v1LastDay` in before and after (no new action, no catalogue change). A save that does not send the field leaves the saved date alone; the first-link form sends none.

## Not changed
`POS_BRIDGE_WRITE_FLOOR` (nothing before 2027-01-01 is written by the receipt bridge) is a different rule and stays. No new table, no FK, no RLS or classification change.

## Tests
`v1-last-day.test.ts`, `v1-bridge-payload.test.ts` (unit); `t396-s1-pos-day-import` (sweep: cut store stops, no-date store goes on, two stores independent, date moved later), `t375-s3-import-web` (action and page, with and without a date), `t375-s1-store-link` L6 and `t375-s1-pos-link-action` (save, audit before/after, manager and staff refused, bad date), `t531-v1-bridge` (skipped with the store's sentence, last day written, null written, two stores), `t533-s3-preflight`; `t440-s7-settings-rules` has the new rule row.

## Files
`packages/db/{migrations/0321_t724_v1_last_day_per_store.sql,migrations/meta/_journal.json,schema/pos-v1.ts,src/repo/pos-v1.ts}`, `packages/domain/src/{pos/*,sales-days/import.ts,field-rules/settings.ts}`, `apps/erp/src/app/{settings/pos-link/*,sales-days/*,api/pos/day-close/resend-v1/route.ts}`, the test files above, `PROJECT_BIBLE.md` row 546.
