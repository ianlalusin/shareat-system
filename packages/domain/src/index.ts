/**
 * @shareat/domain — business rules that compose repository calls and own their own
 * transactions (PROJECT_BIBLE.md §4.3). Never imports from `apps/` (bible §8).
 */
export * from './shared/constraint-refusals';
/** ⭐ T-266 — the pure money-form rules, imported by BOTH the client component and the server
 *  action so the two cannot disagree about what a document allows. */
export * from './shared/money-lines';
export * from './shared/refusal'; // T-343 S5.0
export * from './shared/field-refusal'; // T-689
export * from './items/save-item'; // T-689
export * from './shared/field-rules-assert'; // T-440 (server half; the client-safe rules are `@shareat/domain/field-rules`)
export * from './ledger/post-entry';
export * from './ledger/inter-store';
export * from './ledger/reverse-entry';
export * from './reports/trial-balance';
export * from './reports/income-statement';
export * from './reports/balance-sheet';
export * from './reports/ap-aging';
export * from './reports/ar-aging';
export * from './reports/cash-flow';
export * from './reports/store-comparison';
export * from './reports/sales-rollup';
export * from './reports/pos-day-reconciliation';
export * from './reports/unpaid-liabilities';
export * from './reports/expense-items';
export * from './expenses';
export * from './sales-days';
export * from './fixed-assets';
export * from './money-accounts';
export * from './money-transfers';
export * from './prepaid';
export * from './scheduler';
export * from './scheduler/lobby-nightly';
export * from './scheduler/tablet-nightly';
export * from './scheduler/count-expiry-sweep';
export * from './payroll';
export * from './salary-advance';
export * from './remittance';
export * from './till';
export * from './files';
export * from './files/backfill-links';
export * from './files/storage-fault';
export * from './loans';
export * from './cash-requests';
export * from './owners';
export * from './liabilities';
export * from './customers';
export * from './ap';
export * from './items';
export * from './ar';
export * from './trade';
export * from './trade/returns';
export { reconcileInterEntity, raiseShortageDiscrepancies, shipmentGapDetail, balanceGapDetail, type ReconcileResult, type ShipmentGap, type PairGap } from './trade/inter-entity-reconcile';
export { postFranchiseShortageCredit, type FranchiseShortageCreditResult } from './trade/franchise-credit';
export * from './channel-settlements';
export * from './findings';
export * from './daily-review';
// T-725 R0 - the v1 -> v2 replay harness.
export * from './replay';
export * from './fiscal-periods';
export * from './cutover';
export * from './missed-months';

// ---- Phase 3, the inventory wave (T-160 to T-173) --------------------------------------------
// ⚠️ These had no export line at all until T-173. The package exposes only `.`, so nothing outside
// `packages/domain` could reach them — every UI route in the wave would have been blocked on this
// before it was blocked on anything interesting.
export * from './stock/quantity';
export * from './stock/layers';
export * from './stock/consume';
export * from './stock/receipt-posting';
export * from './stock/consumption-posting';
export * from './stock/invoice-link';
export * from './stock/wastage-reasons';
export * from './stock/usage';
export * from './stock/count-sessions';
export * from './stock/transfer-rules';
export * from './stock/transfers';
export * from './stock/waiting';
export * from './stock/returnable';
export * from './stock/put-away';
export * from './stock/put-away-decisions';
export * from './stock/stockroom';
export * from './stock/stockroom-out';
export * from './stock/supplier-returns';
export * from './stock-locations/rules';
export * from './deliveries/receive';
export * from './deliveries/duplicate-risk';
// DEF-135 (2026-09-03) — the four Phase 3 documents finally get their services and screens.
// ⚠️ Each of these had a tested engine and ZERO callers in apps/ for five days.
export * from './stock-locations/service';
export * from './deliveries/documents';
export * from './deliveries/billed-goods';
export * from './deliveries/purchase';
export * from './deliveries/void';
export * from './deliveries/inter-entity';
export * from './stock/usage-records';
export * from './stock/usage-tolerance';
export * from './stock/usage-check-report';
export * from './stock/count-workflow';
export * from './stock/count-expiry';
export * from './commissary/outcome';
export * from './commissary/transfer';
export * from './commissary/discrepancy';
export * from './commissary/auto-order';
export * from './commissary/messages';
// T-172 / DEF-136 — the branch order's two sides, built 2026-09-03.
export * from './commissary/orders';
export * from './commissary/fulfilment';
// T-171 / DEF-129 — the catalogue's writers, built 2026-09-03.
export * from './commissary/catalogue';
export * from './statutory-discounts';
// T-154 — the staff master record: positions, employments, the roster (Phase 4, lane B).
export * from './people';
// T-155 — the shift-day calendar and attendance policy (Phase 4, lane B).
export * from './attendance';
// T-181 — the Lane A publisher, transport-free (Phase 4, lane B).
export * from './sync';
// T-176 — production: slab -> slice, recipe -> batch, and the payroll lock.
export * from './production';
export * from './production/validate';
export * from './production/unit-conversion';
export * from './production/cook-usage-view';
// T-177 — POS item mapping and the daily usage pull.
export * from './pos/plan';
export * from './pos/depletion-source';
export { storeLowersStockToday, saleStockStatus, stockLoweringToday, type SaleStockStatus } from './pos/sale-usage';
// T-524 — the POS v2 domain (stands, orders, kitchen, per-line discounts, pay with a server recompute).
export * from './pos';
// T-210 — the daily sales pull, for the POS-day reconciliation report.
export * from './pos/v1-recheck';
export * from './pos/day-import-job';
export * from './pos/receipt-bridge-job';
export * from './pos/receipt-bridge-port';
export * from './pos/receipt-bridge-scrub';
// T-375 S1 - the POS v1 day feed: the bridge fetchers and the store link.
export * from './pos/v1-feed';
export * from './pos/store-link';
export * from './pos/v1-erp-feed';
export * from './pos/v1-erp-link';
// T-424 S5 - register a POS v2 tablet as an ERP terminal person (the manager-approval bucket owner).
export * from './pos/terminal-link';
export * from './pos/payment-options';
export * from './pos/reason-options';
export * from './pos/tenders';
export * from './pos/preflight';
export * from './pos-soak/soak-checks';
export * from './pos/store-mode';
export * from './pos/refill-timings';
export * from './stores/menu-setup';
export { packageCapExcess } from './pos/v1-derive';
export { normalizePosV1Alias, resolvePosV1Methods, type ResolvedMethods, type ResolverTender } from './pos/v1-methods';
// T-178 — order/channel wastage disposition.
export * from './wastage/orders';
export * from './wastage/settlement-match';
// T-222 — store creation and management.
export * from './stores/service';
export * from './stores/save-store'; // T-689 S2

// T-215 — expense budgets: the envelope, its cap, and the reissue schedule. Nothing posts.
export * from './budgets';
export * from './budgets/block';

// T-216 — recurring-expense templates AND the daily drafting job (Part 2). ⛔ It DRAFTS and never
// auto-pays — Ian, 6-7 Sep 2026: a pending supplier invoice and a draft expense, and nothing on the
// ledger until a person attaches the real bill and approves. The job holds no privilege of its own;
// it acts as the template's creator through the ordinary gates.
export * from './recurring-expenses';

// T-228 — standing up an organization: the one flow with no Actor, because there is no principal
// before the org exists. Its only caller is scripts/bootstrap-org.ts.
export * from './organizations';

// T-230 — sales-channel administration (DEF-207) and the per-channel wastage policy (bible §13
// row 180). ⚠️ Separate from `stores/service` on purpose: that module is `manage_stores`
// (admin-only), this one is `manage_store_settings` (manager ✅).
export * from './sales-channels';
export * from './store-channel-settlement';
export * from './documents';
export * from './kitchen';
export * from './dual-run';
// T-392 S5 - the disposition writer is exported HERE and never from dual-run/index.ts (the CLI has no classify subcommand, R10).
export { recordDualRunDisposition, isDispositionableLine, mayRecordDualRunDisposition } from './dual-run/dispositions';
export type { RecordDualRunDispositionInput } from './dual-run/dispositions';
export * from './dual-run/pack';

// T-401 S2 - the ERP menu and catalog master: categories, items, variants, option groups, depletion rules, and the
// append-only effective-dated offers (a store's price). Nothing reads it in production until the POS v2 carrier (P1).
export * from './menu';
export * from './store-copy'; // T-611: copy settings between stores (hours, prices, kitchen, discounts); lives outside menu/ because it also reaches pos/ (t401 I16)

// T-402 S3 - the R10 offline envelope: recordClientEvents (no caller until the POS v2 receipts spec, ADR-015 P2).
export * from './activity/client-events';

// T-436 - leave and absence tracking: requests, caps, the SIL balance, medical-certificate photos.
export * from './leave';

// T-455 S2 - the customer lobby: diner check-in, cashier moves, nightly expiry/purge. Callers arrive with S3 (customer server) and S5 (POS card).
export * from './lobby/checkin';
export * from './lobby/staff';
export * from './lobby/purge';
export * from './diner';
// T-729 - one-time promo and complaint vouchers.
export * from './vouchers';
// T-734 - loyalty (members, rewards, the points ledger, codes).
export * from './loyalty';
export * from './lobby/birthday';
export * from './lobby/claims';
// T-741 S1 - the ERP door for the store's lobby check-in record.
export * from './lobby/settings';
export { LobbyRefusal, LOBBY_REFUSAL_CODES, lobbyClosedCode } from './lobby/refusal';
export type { LobbyRefusalCode } from './lobby/refusal';
// T-398 S6 - the franchisor view of a franchisee: sales per day, stock on hand, and the franchisee-side access log. Callers arrive with the S6d screens.
export * from './franchise';
// T-693 - a licensee company: the dated percentage, the monthly fee draft and the sales view.
export * from './licence';
// T-511 S3 - settlement file readers (pure)
export * from './settlement-intake';
// T-511 S4 - ingest one settlement file into the staging tables (the upload screen's action calls this; the stage and match steps stay internal).
export { ingestSettlementFile } from './settlement-intake/ingest';
export type { IngestInput, IngestResult } from './settlement-intake/ingest';
export { ingestSettlementUpload } from './settlement-intake/ingest-many';
export type { RunInTx, UploadMemberResult } from './settlement-intake/ingest-many';
// T-511 S5b - the review stage: re-read a stored file, a staged day as a settlement input, the company-wide Grab loan check, the day blockers, and the review list / detail / decisions.
export { readStoredUpload } from './settlement-intake/stored-upload';
export type { StoredUpload } from './settlement-intake/stored-upload';
export { lineToSettlementInput } from './settlement-intake/settlement-input';
export type { StagedSettlementInput } from './settlement-intake/settlement-input';
export { checkLoanDay, loanCheckForViewer } from './settlement-intake/loan-check';
export type { LoanCheckResult, LoanCheckStatus, LoanCheckViewerView } from './settlement-intake/loan-check';
export { loanDockPanel, recordLoanDockStatement, reverseLoanDockStatement } from './settlement-intake/loan-dock';
export type { LoanDockOffer, LoanDockRecorded, RecordLoanDockResult } from './settlement-intake/loan-dock';
export { approveDay } from './settlement-intake/approve';
export type { ApproveDayResult } from './settlement-intake/approve';
export { dayBlockers } from './settlement-intake/day-checks';
export type { DayBlocker, DayBlockersResult } from './settlement-intake/day-checks';
export { bookPeriodCharge, getReviewDayDetail, listActiveReviewDays, listBookedReviewDays, listPeriodCharges, listReviewDays, overrideLoanAllocation, rejectDay, reopenDay } from './settlement-intake/review';
export type { BookedReviewPage, PandagoOnlyInvoice, PeriodChargeState, PeriodChargeView, ReviewDayDetail, SettlementReviewRow, ReviewFilters, ReviewList, ReviewLoanLine, ReviewOrder } from './settlement-intake/review';
// T-512 (T-511 S5c) - the business rules an admin may change: the closed registry, the pure rule book, and the reader / writer (server-only; the client-safe leaf stays business-rules/index.ts).
export { RULE_REGISTRY, isBusinessRuleKey } from './business-rules/registry';
export type { BusinessRuleKey, RuleDefinition } from './business-rules/registry';
export { buildRuleBook } from './business-rules/book';
export type { RuleBook, RuleValue } from './business-rules/book';
export { listBusinessRules, loadRuleBook, ruleValue, setBusinessRule, readStaffPageStates, listStaffPageSwitches, setStaffPageVisible } from './business-rules/rules';
export type { BusinessRuleChange, BusinessRuleItem, SetBusinessRuleInput, StaffPageSwitchState } from './business-rules/rules';
export { STAFF_PAGE_SWITCHES, STAFF_PAGE_RULE_KEYS, canSeeStaffPage, hiddenRoutesForRole, normaliseStaffPageState, staffPageAudience, staffPageSwitchForRoute, staffRouteVisible } from './business-rules/staff-pages';
export type { StaffPageAudience, StaffPageState, StaffPageSwitch } from './business-rules/staff-pages';
export { readPartySizeMax, readPosRules, readReceiptLookupDays } from './business-rules/pos-rules';

// T-640 - the AI hub: keys, models, caps and switches (Settings > AI hub), the Test call, and the one door every AI feature calls.
export * from './ai';
export * from './social'; // T-654
export * from './ask-erp'; // T-641
export * from './items/ticks'; // T-696: the three ticks of "Items at this store"
export * from './menu/add-from-stock'; // T-696 R4b: add one ticked stock item to the menu (set_menu_price at the store)
// T-779 / WO-15: shift checklists (templates, due list, submit, send back, resubmit, accept).
export * from './checklists';
export * from './site'; // T-778 WO-3: public website read-only stores, shop menu, package price feed, and quote
