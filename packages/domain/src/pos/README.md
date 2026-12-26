# POS Integration (v1 feed; the usage pull and item maps were retired by T-685)
## Overview
Bridge between the live POS v1 system and the ERP: store and terminal links, tenders, fetching and deriving a day's sales from the POS feed, rechecking imported days for drift, the 06:00 Manila day-import job and the per-sale stock hook (`sale-usage.ts`, T-673): a POS v2 sale lowers stock itself through the menu rules. Linking a store is its go-live switch: linked stores import sales from POS instead of typing them.
## Interface
- `store-link.ts`: `linkStoreToPos`, `unlinkStoreFromPos`, types `LinkStoreToPosInput`, `UnlinkStoreFromPosInput`.
- `terminal-link.ts`: `provisionPosTerminalLink`, `revokePosTerminalLink`, type `ProvisionPosTerminalLinkInput`.
- `tenders.ts`: `createTender`, `updateTender`, `setTenderActive`, types `CreateTenderInput`, `UpdateTenderInput`.
- `v1-feed.ts`: `PosNotConfiguredError`, `PosUnreachableError`, `fetchPosV1Day`, `fetchPosV1PaymentMethods`, `fetchPosV1Stores`, types `FetchPosV1Day`, `FetchPosV1DayInput`, `PosV1DayFetcher`, `PosV1StoreOption`.
- `v1-derive.ts` (pure): `deriveSalesDay`, `packageCapExcess`, `POS_V1_VAT_EXCLUSIVE_SENTENCE`, types `DeriveSalesDayContext`, `DerivedFigures`, `DeriveSalesDayResult`.
- `v1-methods.ts` (pure): `normalizePosV1Alias`, `toCentavos`, `resolvePosV1Methods`, types `ResolverTender`, `ResolvedMethods`.
- `v1-census.ts` (pure): `classifyDay`, `emptyCensus`, `addDay`, `censusGate`, `formatCensus`, types `DayClass`, `Census`.
- `v1-sold-items.ts` (pure): `soldItemsFromFeed`, `sameItemsProjection`, type `SoldItemsFromFeed`.
- `v1-recheck.ts`: `recheckPosDay`, `recheckRecentDays`, `RECHECK_RECENT_DAYS` (7), types `RecheckFetchers`, `RecheckResult`, `RecheckRecentResult`.
- `day-import-job.ts`: `posDayImportSweep`, `CATCH_UP_DAYS` (7), types `PosDayImportOutcome`, `PosDayImportSweepResult`.
- `plan.ts` (pure): `explodePosSales`, types `PosMapMode`, `PlanSection`, `PosSoldItemInput`, `MapLookup`, `RecipeIngredientLookup`, `RecipeLookup`, `PlanLine`, `ExplodeInput`.
- `store-setup.ts` (T-533 S2): `upsertPosStand`, `upsertPosDiscountPreset`, `checkPreset` (pure), types `StandOutcome`, `PresetOutcome`, `PresetInput`, `CheckedPreset`. Idempotent, audited (`pos.stand_added`, `pos.discount_preset_set`), `manage_store_settings` at the store; a retired stand number is never reused. Called by the one-time load `packages/etl/src/pos-v2/load-store-setup.ts` (`npm run pos:load-setup`).
- `store-mode.ts` (T-533 S1): `setStorePosMode`, pure `checkModeInput`, `judgeGoingLive`, `judgeLeavingLive`, `preflightRefusal`, types `PosStoreMode`, `SetStorePosModeInput`, `SetStorePosModeDeps`, `SetStorePosModeResult`. Admin or super_admin only (`manage_stores`, then the role itself); live needs a date today or later, no sales day on or after it and a clear pre-flight; leaving live only before the first Z; audited `pos.store_mode_set`; bumps `state_version`. `day-import-job.ts` skips the dates a live store owns.
- `depletion-source.ts`: `ruleInForceAtSale`, `menuRuleCoveredItemIds(tx, orgId, storeId, businessDate)` (covered only where `lowersStockAtEachSale` holds on that date). `per-sale-gate.ts`: `lowersStockAtEachSale`.
## Invariants
- `authorize()` comes first in every write. Links and tenders need `manage_chart_of_accounts` (admin-level); terminal links need `provision_clock_terminal`. (T-685 removed the v1 item maps, the usage pull and the usage-source switch; stock now comes off each sale through the menu rules.)
- POS is called with POS's own store id (the link's `pos_store_id`), never the v2 store id; no lock or transaction is held across a fetch, and a failed fetch writes nothing.
- The single float-to-centavo conversion is `toCentavos` (accepted only within 0.001 of a centavo); after it only `@shareat/core/money` is used. `deriveSalesDay` is pure and runs before any write.
- A POS method resolves only through a tender's explicit normalized alias; unresolved non-zero or negative methods refuse.
- `linkStoreToPos` locks the store row `FOR UPDATE` first so a typed sales day and a link serialize; relinking never changes `store_id`. `provisionPosTerminalLink` allows one active tablet per store (revokes the previous link) and is the only writer of the table.
- The day-import job only drafts `open` sales days: it never submits, verifies, posts or voids; it runs under `withOrgPrincipal`; an existing day in any status is skipped; a dry run rolls back and writes no run row.
- `depletion-source.ts` is the only `pos/**` file that may name the menu, and writes only menu tables, never v1 tables.
- Rechecks store what POS says now against the basis feed's stored store id (not the current link).
- T-778 WO-2: a line is priced on its session's `price_channel`. An `online` session sells à la carte items with an online offer only (no package, refill or free voucher line), and records no daypart version (that column is the store offer's).
- T-778 WO-2: `completeSale` refuses a session whose linked website order is `wallet` with no confirmed payment. An `online` session with NO linked order is not refused: the staff Accept (WO-5) is what links them.
- T-778 WO-5: `../site/staff.ts` is the only path that opens an `online` session (`openStand`'s `priceChannel`; the tablet's outbox refuses the key). It adds the order's lines at the time the order was placed, and refuses the whole Accept when the session total differs from the order total. Every writer of a linked order locks the session before the order, the order `completeSale` takes them in.
- T-778 WO-5: `voidUnpaidSession` refuses a session whose website order is not cancelled or rejected, except for a void taken offline, which is recorded.
- T-778 WO-5: `completeSale` of a wallet website order needs at least the order's total on the tender staff confirmed, offline too.
## Side Effects
- Network: `v1-feed.ts` calls the POS bridge using `POS_API_URL`/`POS_API_KEY` read via `env()` at call time.
- DB writes via `posV1Repo`, `posMappingRepo`, `salesDaysRepo`, `stockUsageRepo`, `auditLogRepo` and related repos on the caller's `Tx`; the recheck functions and the sweep open their own short transactions (`withOrgPrincipal`).
- `day-import-job.ts` writes scheduler run records and logs. No ledger posting by this module itself (imports go through `sales-days/import`).
- Pure files (`plan`, `v1-derive`, `v1-methods`, `v1-census`, `v1-sold-items`): None.
## Verification
- Run: `npm test` (from the repo root C:\Users\ianla\webapps\shareat-system; vitest unit project)
