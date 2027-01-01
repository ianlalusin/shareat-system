/**
 * T-227 — **a domain function that authorizes presumes a human, and nothing was checking that a
 * human could reach it.**
 *
 * `docs/tasks/227-caller-and-nav-guards.md`. Seven times now this project has shipped a service
 * that is written, gated, tested and callable by nobody: DEF-082, DEF-099, DEF-133, DEF-137,
 * DEF-157, DEF-174, DEF-186 — and then DEF-190, where `1210 Accounts receivable` turned out to have
 * a raising path, a reporting path and **no clearing path a human can reach.** Every one passed the
 * suite, because a function with a test and no caller passes its test.
 *
 * ## Why the population is `(tx, …, actor: Actor, …)` and not "every export"
 *
 * There are ~400 exports under `packages/domain/src` and ~157 have no `apps/` caller. **Reporting
 * 157 is reporting noise** — `compareQuantity` is arithmetic, `postEntry` is plumbing, and
 * `commitCountSession` only looks uncalled because `/inventory/counts` calls a wrapper named
 * `commitCount`. A guard that fires 157 times fires zero times.
 *
 * The repo's own layering already draws the line (bible §4.3; §13 row 138 — *"it always took
 * `(tx, actor, …)` and never asked where the actor came from"*). An `actor` parameter means the
 * function **authorizes**, and a function that authorizes is a user-initiated act. 214 exports are
 * shaped that way; 30 had no `apps/` caller when this guard was written. That is a list a person
 * can read, which is the whole difference between a guard and a wall of text.
 *
 * ⚠️ **Stated limit:** a state-moving function with no `actor` is out of this guard's population.
 * Those are either called by one that does take an actor, or are scheduler entry points with their
 * own registration guard. If a defect ever escapes through that gap, widen the rule here and say so.
 *
 * ## The exemption list is a confession, not a config knob
 *
 * Two rules, both enforced below: an uncalled action with no entry fails, **and an entry whose
 * export now HAS a caller also fails** — that row must be deleted. The second is what stops the list
 * calcifying, and it is the pattern `tests/unit/no-client-supplied-actor.test.ts` already uses.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appProductionSource, codeOnly, isCalledInSource, trackedFiles } from './lib/document-facts';

const repoRoot = path.resolve(__dirname, '../..');
const DOMAIN_ROOT = 'packages/domain/src/';

// ⛔ T-317: `trackedFiles`, `codeOnly` and `appProductionSource` moved to `./lib/document-facts` so
// guard 1's `STALE-IF-REACHABLE` marker can reuse this exact reachability resolution instead of
// writing a second one (invariant 6). Behaviour unchanged — same git command, same comment
// stripping, same `apps/**` filter; only the definitions relocated. `read`/`isTest` stay here:
// `actionShapedExports` below is specific to this guard's domain-export population, not to
// reachability itself.

const read = (repoRelative: string) => codeOnly(readFileSync(path.join(repoRoot, repoRelative), 'utf8'));
const isTest = (f: string) => /\.test\.tsx?$/.test(f) || f.includes('/tests/');

/** The parameter list, by balancing parentheses — a regex cannot survive a nested generic. */
function paramsFrom(src: string, openParenIndex: number): string {
  let depth = 0;
  for (let i = openParenIndex; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(openParenIndex + 1, i);
  }
  return '';
}

/** name → declaring file, for every export shaped `(tx: Tx…, …, actor: Actor, …)`. */
function actionShapedExports(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of trackedFiles()) {
    if (!file.startsWith(DOMAIN_ROOT) || !file.endsWith('.ts') || isTest(file)) continue;
    const src = read(file);
    for (const m of src.matchAll(/^export (?:async )?function ([A-Za-z0-9_]+)\s*(?:<[^>]*>)?\s*\(/gm)) {
      const params = paramsFrom(src, m.index! + m[0].length - 1);
      if (!/^_?(tx|trx)\s*:/.test(params.split(',')[0]?.trim() ?? '')) continue;
      if (!/(^|,)\s*_?actor\s*:\s*Actor\b/.test(params)) continue;
      if (!found.has(m[1]!)) found.set(m[1]!, file);
    }
  }
  return found;
}

/**
 * ⛔ **Every reason must say which of four things it is, and name the other half:**
 *
 *   1. *internal* — another domain function calls it; **name that function and its file**.
 *   2. *wrapper*  — an app action calls it under a different name; **name the wrapper**.
 *   3. *job*      — a scheduler, cron or script calls it; **name the job**.
 *   4. *unwired*  — nothing calls it and that is a gap; **cite the task or defect that owns it**.
 *
 * ⚠️ Kind 4 is not an excuse, it is a register. Thirty entries were written here on 2026-09-06 and
 * twenty-two were kind 4 — the measured size of the "built, tested, unreachable" debt, stated once
 * so it can be paid down and counted rather than rediscovered a screen at a time. **Four were paid
 * off the same day** by T-226, and the stale-exemption rule below is what forced their rows out.
 */
const EXEMPT: Record<string, string> = {
  checkVoucher:
    'UNWIRED — T-801 Part A: written, gated and tested; its screen is T-801 Part B (docs/tasks/801-voucher-kinds-and-terms.md section 6).',
  removeVoucher:
    'UNWIRED — T-801 Part A: written, gated and tested; its screen is T-801 Part B (docs/tasks/801-voucher-kinds-and-terms.md section 6).',
  listVoucherTermsTemplates:
    'UNWIRED — T-801 Part A: written, gated and tested; its screen is T-801 Part B (docs/tasks/801-voucher-kinds-and-terms.md section 6).',
  saveVoucherTermsTemplate:
    'UNWIRED — T-801 Part A: written, gated and tested; its screen is T-801 Part B (docs/tasks/801-voucher-kinds-and-terms.md section 6).',
  retireVoucherTermsTemplate:
    'UNWIRED — T-801 Part A: written, gated and tested; its screen is T-801 Part B (docs/tasks/801-voucher-kinds-and-terms.md section 6).',
  updateVoucherBatchTerms:
    'UNWIRED — T-801 Part A: written, gated and tested; its screen is T-801 Part B (docs/tasks/801-voucher-kinds-and-terms.md section 6).',
  auditFreed:
    'INTERNAL — T-801: free.ts, bill.ts and redeem.ts write the voucher.freed row with it inside their own transaction; not in the domain barrel.',
  settleVoucherForSale:
    'INTERNAL — T-801: completeSale (packages/domain/src/pos/sale.ts) calls it inside the sale transaction; not in the domain barrel and not a screen action of its own.',
  linkRequester:
    'JOB — T-777 S6: the script scripts/replay-requesters.ts calls it (Ian runs it once before the January replay of cash requests); no screen on purpose (7 askers, once)',
  v1FundingAccount:
    'INTERNAL — T-777 S7: the v1 replay kinds (packages/domain/src/replay/supplier-payment.ts and staff-advance.ts) call it while landing a record; it only reads, and is not a screen action of its own. Not in the domain barrel.',
  createDeliveryDocument:
    'INTERNAL — T-785: `recordGoodsPurchase` (packages/domain/src/deliveries/purchase.ts) calls it in the one save; the New delivery and /expenses/new screens call `createDeliveryAction`.',
  linkBillToDelivery:
    'INTERNAL — T-785: `recordGoodsPurchase` and `addBillToDelivery` call it in their own transaction; the delivery screens call `createDeliveryAction` / `addBillAction`.',
  commitCount:
    'INTERNAL — T-783: `saveAllCount` (packages/domain/src/stock/count-workflow.ts) calls it in the same transaction as the zeros; the count screen calls `saveAllCountAction`. The separate Commit button is gone.',
  recordOpeningCount:
    'INTERNAL — T-783: `saveOpeningBox` (packages/domain/src/cutover/index.ts) calls it for a row with a quantity; the opening count screen calls `saveOpeningBoxAction`.',
  ensureBuiltInCategory:
    'INTERNAL — Ian 15 Dec (PR #510): `createMenuItem` (packages/domain/src/menu/catalog.ts) calls it to file a package or refill under its built-in category in the same transaction; the + Item screen and the v1 replay call `createMenuItem`. Not in the domain barrel.',
  resolveWastagesBySettlement:
    'INTERNAL — T-716: `approveDay` (packages/domain/src/settlement-intake/approve.ts) calls it right after the day is booked, in the same transaction; the settlement review screen (/channel-settlements/review) calls `approveDay`. Deliberately not in the domain barrel, so no screen can mark a wastage paid by the platform (guard: tests/unit/t716-platform-paid-only-by-settlement.test.ts).',
  removeLoyaltyReward:
    'INTERNAL — T-734 S4: `removeLoyaltyRewardFromBill` (packages/domain/src/pos/loyalty-bill.ts) calls it inside the bill transaction; the till screen calls that through `removeLoyaltyRewardAction`. Not in the domain barrel.',
  removeLoyaltyCard:
    'INTERNAL — T-734 S4: `removeLoyaltyCardFromBill` (packages/domain/src/pos/loyalty-bill.ts) calls it inside the bill transaction; the till screen calls that through `removeLoyaltyCardAction`. Not in the domain barrel.',
  resolveLateWastage:
    "INTERNAL — T-716: `recordOrderWastage` (packages/domain/src/wastage/orders.ts) calls it inside its own transaction when the order's channel settlement is already booked; the wastage screens call `recordOrderWastage`, so it is not a screen action of its own. Not in the domain barrel.",
  reopenWastagesOfVoidedSettlement:
    'INTERNAL — T-716: `voidChannelSettlement` (packages/domain/src/channel-settlements/index.ts) calls it in the void transaction; the settlement screen calls `voidChannelSettlement`. Not in the domain barrel.',
  applyV1Platform:
    "INTERNAL — T-707: `importSalesDay` / `reimportSalesDay` (sales-days/import.ts) call it in their own transaction after the POS part is written, and the writer it calls (`writePlatformRows`) has the caller's authorize() before it; the screens call importSalesDayAction and reimportSalesDayAction, so this is not a screen action of its own.",
  assertHoldsStore:
    'INTERNAL — T-696 R9: the guard setItemTickAtStore and the other tick writers (packages/domain/src/items/ticks.ts) call inside their own transaction; the screen /items/at-store calls setItemTickAction, so it is not a screen action of its own.',
  recordSalaryAdvanceAgreement:
    'INTERNAL — T-678: `recordSalaryAdvance` (packages/domain/src/salary-advance) calls it in the same transaction as the disbursement; the screen /salary-advances calls `recordSalaryAdvance`, so this is not a screen action of its own.',
  cancelSalaryAdvanceAgreement:
    'INTERNAL — T-678: `voidSalaryAdvance` (packages/domain/src/salary-advance) calls it in the same transaction as the reversal; the screen /salary-advances calls `voidSalaryAdvance`, so this is not a screen action of its own.',
  saveRunAdvanceAmounts:
    'INTERNAL — T-678: `postPayRun` (packages/domain/src/payroll) calls it right after it inserts the run; the screen /payroll calls `postPayRun`, so this is not a screen action of its own.',
  addItemAlias:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  changeItemBaseUnit:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  removeItemAlias:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  renameItem:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  setItemBarcode:
    'INTERNAL — T-728 S2: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction.',
  setItemExpenseCategory:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  setItemVariantOf:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  updateItem:
    'INTERNAL — T-689 S1: saveItem (packages/domain/src/items/save-item.ts), the one save behind the Edit item button of the item page (saveItemAction in apps/erp/src/app/items/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  setAssetInService:
    'INTERNAL — T-689 S2: saveAsset (packages/domain/src/fixed-assets/save-asset.ts), the one save behind the Edit asset button (saveAssetAction in apps/erp/src/app/fixed-assets/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  updateAssetTerms:
    'INTERNAL — T-689 S2: saveAsset (packages/domain/src/fixed-assets/save-asset.ts), the one save behind the Edit asset button (saveAssetAction in apps/erp/src/app/fixed-assets/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  setStoreStockModel:
    'INTERNAL — T-689 S2: saveStore (packages/domain/src/stores/save-store.ts), the one save behind the Edit store button (saveStoreAction in apps/erp/src/app/admin/stores/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  updateStoreDetails:
    'INTERNAL — T-689 S2: saveStore (packages/domain/src/stores/save-store.ts), the one save behind the Edit store button (saveStoreAction in apps/erp/src/app/admin/stores/actions.ts), is its only caller; it diffs the form and calls this rule owner only for a changed field, in one transaction. The per-block actions that called it were deleted.',
  lowerStockForSale:
    'INTERNAL — T-673 S1: completeSale (the POS sale, reached by the tablet inbox) is its only caller, in the same transaction as the sale, after record_sale was authorized there; it is deliberately not exported from the domain barrel, so no screen can call it.',
  acknowledgeFaceNotice:
    'UNWIRED — T-659 S1 is the server side only (docs: shareat-coord/specs/659-face-clock-in.md); the enrolment screen (store tablet in face mode, or the ERP staff page) arrives with S2. Remove this row when that screen calls it.',
  enrolFace:
    'UNWIRED — T-659 S1 is the server side only (docs: shareat-coord/specs/659-face-clock-in.md); the enrolment screen (camera capture, challenge) arrives with S2. Remove this row when that screen calls it.',
  faceStatus:
    'UNWIRED — T-659 S1 is the server side only (docs: shareat-coord/specs/659-face-clock-in.md); the staff-page status line arrives with S2/S3. Remove this row when that screen calls it.',
  revokeFace:
    'UNWIRED — T-659 S1 is the server side only (docs: shareat-coord/specs/659-face-clock-in.md); the revoke button on the staff page arrives with S3. Remove this row when that screen calls it.',
  upsertPosStand:
    'JOB — T-533 S2: `loadStoreSetup` (packages/etl/src/pos-v2/load-store-setup.ts) calls it, run by the script scripts/pos-load-setup.ts (`npm run pos:load-setup`), a one-time operator load for Lipa. No ERP screen is planned for stands (row 371: a store keeps the fixed set v1 holds). Remove this row if a screen ever calls it.',
  listLobbyEntries:
    'UNWIRED — T-644 S1 lists through `listLobby` (it adds the lines and the pos_seen_at stamp), so this plain list has no screen. Remove this row if one ever calls it.',
  authorizeHub:
    'INTERNAL — T-640: the first statement of every hub function (`getAiHubView`, `saveProviderKey`, `removeProviderKey`, `activateAiModel`, `deactivateAiModel`, `moveAiModel`, `setAiModelOrder`, `saveAiSettings`, `setAiStoreSwitch` in packages/domain/src/ai/hub.ts, `testAiModel` in test-model.ts, and T-752 adds `listKnowledge`, `saveKnowledgeDraft`, `approveKnowledge`, `retireKnowledge` in knowledge.ts); each of those has an app action or page calling it. Shared across two files, so it must be exported from shared.ts, but it is not in the package barrel.',
  gatherApprovalFacts:
    'INTERNAL — T-475 S1 split approveExpense into facts + verdict; previewInvoiceDrafts (the AP verify preview) and approveExpense call it in the same file.',
  recordRemittanceEvent:
    'INTERNAL — `createRemittance` calls it (`remittance/index.ts:422`) in the same transaction, after its own rows (T-402 S3 C4); ' +
    'a separate file only so the action-coverage scan does not read the TYPE members in index.ts as audit actions.',
  runDualRun:
    'UNWIRED — T-392 S4: scripts/dual-run.ts `compare` is its caller (a job, run on the droplet); the on-screen report and disposition action are T-392 S5',
  setCustomerStatus:
    'UNWIRED — T-391 S4: scripts/master-data.ts apply (applyCustomers / applySuppliers) is its caller; no screen in S4',
  setSupplierCounterpartyStore:
    'UNWIRED — T-391 S4: scripts/master-data.ts apply (applyCustomers / applySuppliers) is its caller; no screen in S4',
  setItemPurchaseUnit:
    'UNWIRED — T-391 S3 item apply is its caller (the master-data load script); there is no screen for the buying unit yet, ' +
    'and the load is the only writer planned.',
  // ---- 1. internal: called by another domain function that is itself wired -------------------
  refuseIfWaitingForOthers:
    'INTERNAL — T-785: `addBillToDelivery` (deliveries/purchase.ts) and `linkBillToDelivery` (deliveries/billed-goods.ts) call it; the delivery screen calls `addBillAction`.',
  waitingForCount:
    'UNWIRED — T-785: the stockroom phone screen that calls it (and `putAway`) is WO-24, a later spec (docs/tasks/785-wo-23-put-in-room.md, "Not: the phone screen").',
  writeCharge:
    'INTERNAL — `addCharge` (pos/charges.ts, the till charge sheet) and `confirmDinerGriller` (diner/service-staff.ts, the POS From phones queue: confirmPhoneGrillerAction) both call it; it is the body of addCharge after the right and context checks, so a griller a diner asked for lands exactly as one a cashier adds (T-733).',
  serveLeftoverLines:
    'INTERNAL — `completeSale` calls it (`pos/sale.ts`, right after the table is marked paid; online and the inbox replay share that path), so a payment clears the table\x27s leftover ' +
    'tickets off the kitchen board (T-671 S4). The till reaches it by taking payment; the kitchen screen has its own Serve tap (`serveLine`).',
  recordCharge:
    'INTERNAL — `dispatchTradeOrder` calls it (`trade/index.ts:460`); dispatch IS the billing ' +
    'event. ⚠️ The LAST of DEF-190’s five still without a screen: a charge raised outside a trade ' +
    'order is T-226 §6, and it is blocked on Ian deciding which revenue account a manual credit ' +
    'sale credits — no wholesale-revenue account exists in the chart.',
  recordChargeWithCollection:
    'INTERNAL — `dispatchTradeOrder` calls it (`trade/index.ts:602`) when the buyer pays at dispatch (T-433 S1); ' +
    'dispatch is the billing event, not a separate human boundary.',
  writeToleranceVerified:
    'INTERNAL — `postUsage` calls it (`stock/usage-records.ts:298`) in the same transaction to record the manager’s reason for an out-of-band line.',
  capitalizeApprovedExpense:
    'INTERNAL — `approveExpense` calls it for a CAPEX category (`expenses/approve.ts:231`). It is ' +
    'deliberately not a human boundary: the caller is approving an expense, not managing assets.',
  retireAssetFromVoidedExpense:
    'INTERNAL — `voidExpense` calls it (`expenses/void.ts:68`) so voiding the expense retires the ' +
    'asset it created, in the same transaction.',
  writeChannels:
    'INTERNAL — `createSalesDay` calls it (`sales-days/create.ts:206`) to write the per-channel ' +
    'rows a sales day owns. Exported for its types, not as an entry point.',
  visibleStoreIds:
    'INTERNAL — `listReviewDays`, `listActiveReviewDays`, `listBookedReviewDays` and `listPeriodCharges` (all in `settlement-intake/review.ts`) call it (T-704 S1) to find the stores the person may review, with one permissions read. ' +
    'Exported only so apps/erp/tests/integration/t704-s1-callers.test.ts can compare it with the per-store loop it replaced; no screen calls it.',
  authorizeOtherStores:
    'INTERNAL — `voidCollection` (`ar/index.ts`), `reverseLoanEntry` (`loans/index.ts`) and `runVoidExpense` ' +
    '(`expenses/void.ts`) call it (T-369 S9 addendum A1, DEF-573) so undoing a cross-store posting needs ' +
    '`transfer_funds` at every other store the original touched. A gate inside the void, not a human boundary of its own.',
  prepareTransfer:
    'INTERNAL — `createMoneyTransfer` (`money-transfers/index.ts`) and `settleBetweenStores` ' +
    '(`money-transfers/settle.ts`) call it (T-369 S9, DEF-557): the shared half of a transfer (ends, office-only ' +
    'rule, both authorizes, amounts, draw check, fee and cash legs). Not a screen entry point.',
  writePlatformRows:
    'INTERNAL — T-504: `editSalesDay` (the one Save) calls it (`sales-days/edit.ts`) to write a ' +
    'the platform rows of a feed day under the day lock they already hold. Exported for sharing, not as an entry point.',
  writeTenders:
    'INTERNAL — `createSalesDay` and `editSalesDay` call it (`sales-days/create.ts`, `sales-days/edit.ts`) ' +
    'to write the per-wallet tender rows a sales day owns. Exported (T-369 S3) so the edit path shares the ' +
    'same validation, not as an entry point.',
  authorizeViewStoreless:
    'INTERNAL — `issueDocument` (`documents/issue.ts:34`) and `signDocument` (`documents/sign.ts:166`) call it (T-584) ' +
    'to gate a store-less document view by the `view_documents` capability. A gate inside those two, not a human boundary of its own.',

  canBypassBlock:
    'INTERNAL — `assertCanOpenDay` calls it (`sales-days/create-block.ts:124`) to decide whether an actor skips the ' +
    'create-block; re-exported from `sales-days/create.ts`. A gate inside the create/import paths, not a human boundary.',
  assertCanOpenDay:
    'INTERNAL — `createSalesDay` (`sales-days/create.ts:101`) and `importSalesDay` (`sales-days/import.ts:123`, `:155`) ' +
    'call it: the create-block moved out of create.ts (T-375 S3) so both paths share it. Not a screen entry point.',
  assertStoreTakesTypedDays:
    'INTERNAL — `createSalesDay` (`sales-days/create.ts:87`) and `editSalesDay` (`sales-days/edit.ts:45`) call it (T-375 S3, R13) ' +
    'to refuse typed figures on a store linked to POS. A gate inside those two, not a human boundary of its own.',

  // ---- T-550 / T-685: buildPlan, finalizeSections, upsertPosItemMap, requestMap and decideMapRequest were exempted here; T-685 deleted them with the v1 pull and item map ----
  getStoreChannelSettlementConfig:
    'UNWIRED — T-592 R4=A (Ian, 17 Nov 2026): the settlement wiring left the sales-channels page; nothing reads it, DB data and domain kept until a real reader (the wastage email) is built.',
  saveStoreChannelSettlement:
    'UNWIRED — T-592 R4=A (Ian, 17 Nov 2026): the settlement wiring left the sales-channels page; nothing reads it, DB data and domain kept until a real reader (the wastage email) is built.',
  setSalesChannelBankHints:
    'UNWIRED — T-592 R4=A (Ian, 17 Nov 2026): bank names left the sales-channels page; nothing reads them, DB data and domain kept until a real reader is built.',

  // ---- 4. unwired: nothing calls it, and that is the gap -------------------------------------
  //
  // ⭐ Four rows lived here for exactly one commit. `voidCollection`, `writeOffCharge`,
  // `recordCollection` and `voidCharge` were DEF-190's unreachable half; T-226 gave them
  // `/customers/[customerId]` and this test failed until the rows were deleted — which is the
  // stale-exemption rule doing its whole job, on the very next task after the guard shipped.
  gateLineAction:
    'INTERNAL — T-576. Called only by cancelLine (pos/order.ts) and addLineDiscount, removeLineDiscount and applyPresetToAllLines (pos/discounts.ts), which the POS inbox runs; it is the manager-PIN gate on a line action, not a screen action of its own.',
  recordOwnerSelfAgreement:
    'INTERNAL — T-519 R5. Called only by `recoverFromPay` in owners/index.ts, in the same transaction; it is not a screen action and never authorizes a human of its own.',
  reconcileSupplier:
    'UNWIRED — DEF-198. Its mirror `reconcileCustomer` IS wired; the supplier side of the same ' +
    'attestation is not, so `/ap/suppliers/[id]` cannot stamp a reconciliation anchor.',
  adjudicateRange:
    'UNWIRED — DEF-198. ⚠️ Its own doc says *"used by the review screen and the sweep"* and ' +
    'neither calls it. Attendance belongs to another session; reported, not touched (RULES §3.4a).',
  findPostedSettlementForChannelDay:
    'UNWIRED — DEF-198. `/channel-settlements` previews and records; nothing re-reads a POSTED ' +
    'settlement, so a settled channel-day cannot be reopened for inspection.',
  capitalizeFromExpense:
    'UNWIRED — DEF-198. Superseded in practice by `capitalizeApprovedExpense`, which ' +
    '`approveExpense` calls. Either give it a caller or retire it; two entry points to one act is ' +
    'how a rule comes to have two answers.',
  depreciateAsset:
    'UNWIRED — DEF-198. `/fixed-assets` runs `runDepreciation` org-wide; a single asset cannot be ' +
    'caught up on its own. ⚠️ `apps/erp/src/app/fixed-assets/actions.ts`’s own header claims ' +
    'to call `depreciateAsset` — a stale comment, corrected by this row rather than by editing an ' +
    'area this task does not own.',
  depreciationDrift:
    'UNWIRED — DEF-198. The should-versus-does reconciliation T-135 describes as an OIL finding. ' +
    'No detector reads it, so a depreciation outage stays invisible exactly as it did in v1.',
  declareSupplierItem:
    'UNWIRED — DEF-198. Which supplier sells which item has no screen, so the declaration ' +
    '`validateInvoiceLines` checks against can only be made by hand-run SQL.',
  undeclareSupplierItem: 'UNWIRED — DEF-198. The undo half of `declareSupplierItem`, same gap.',
  pendingItemRequests:
    'UNWIRED — DEF-198. `/items` wires `approveItemRequest` and `rejectItemRequest` but reads its ' +
    'queue through `itemsRepo`, so this gated read has no caller.',
  setCostBasisItem:
    'UNWIRED — DEF-198. The cost-basis link (price a sliced item off its source slab) is where the COST comes from, ' +
    'not the price rule `setItemPricing` now sets on /items/[id] (T-638); it needs its own item picker and can only be set by hand.',
  setTillFloat:
    'UNWIRED — DEF-198. `/till` wires open / close / count / charge-shortage; the float the count ' +
    'is judged against is not settable, so it is whatever it was seeded as.',
  previewDrawingClose:
    'UNWIRED — DEF-198. The dry run bible §13 row 160 asks for before `closeDrawingMonth` LOCKS ' +
    'the month for an owner. `/owners` calls the close directly, so the lock lands unpreviewed.',
  reverseOwnerEntry:
    'UNWIRED — DEF-198. A wrong contribution or drawing cannot be reversed from any screen, and ' +
    'the ledger is append-only, so there is no other correction path.',
  undoWriteOff:
    'UNWIRED — DEF-198. `/prepaid` wires `writeOffPrepaidItem` and not its undo, so a mistaken ' +
    'write-off is final.',
  addUsageLine:
    'UNWIRED — DEF-198. `/inventory/usage` saves a whole draft through `saveUsageDraft`; the ' +
    'per-line editors have no caller.',
  removeUsageLine: 'UNWIRED — DEF-198. The removal half of `addUsageLine`, same gap.',
  confirmTradeOrder:
    'UNWIRED — DEF-198. `/trade/orders` creates and dispatches; the draft -> confirmed transition ' +
    'in between has no screen, so `confirmTradeOrder`’s status gate can never fire.',
  closeYear:
    'UNWIRED — T-274 (`docs/tasks/274-adr-006-year-close-entry.md`). ADR-006\'s year-close journal ' +
    'entry, computed and posted through the existing `postEntry`. A screen or Server Action to ' +
    'reach it is explicitly scoped as a SECOND slice by the task\'s own briefing — building one now ' +
    'would be scope creep this task was told not to take. The first real year-close is Dec 2027 ' +
    '(ADR-006 intro), so nothing is on fire; delete this row when the screen lands.',

  fillOtherChannel:
    'INTERNAL — T-797: `setMenuOffer` (packages/domain/src/menu/pricing.ts) and `keepMenuPrice` (menu/kept-price.ts) call it in their own ' +
    'transaction after their own authorize(); it copies a first price to the other channel and is not a screen action.',

  // ---- T-289 — position access defaults: the spine ------------------------------------------
  reconcilePositionGrants:
    'INTERNAL — never reachable from a screen BY DESIGN. `createEmployment`, `endEmployment` and ' +
    '`setEmploymentPositions` (packages/domain/src/people/index.ts) call it at the five moments a ' +
    'human is present; `tests/unit/position-defaults-callers.test.ts` is the closed-importer guard ' +
    'that keeps it that way (T-289 §C11). Permanent — do not delete this row when T-290 lands.',
  assertNotOutranked:
    'INTERNAL — T-754: the rank rule, moved unchanged out of changeStatus into `people/rank.ts`. `changeStatus` (`people/account-status.ts`, behind activateAccount, suspendAccount and reinstateAccount), ' +
    '`createEmployment` and `renamePerson` (`people/index.ts`) call it in their own transaction after their own authorize(); it is not a screen action and is not in the domain barrel (only its display twin `canActOnRank` is).',
  // `setPositionDefault` and `retireStorePosition` carried UNWIRED rows here between T-289 and
  // T-290; T-290 (`apps/erp/src/app/admin/access-defaults/actions.ts`) is their caller, and this
  // guard's third `it` is what forced the rows out the moment that became true.

  // ---- T-434 — staff signature (packages/domain/src/files/signature.ts) --------------------
  assertMayLearnSignatureAbsent:
    'INTERNAL — `currentSignatureFile` (`people/staff-media.ts`), reached from ' +
    '`signatureForPrint`, calls it when the person has no signature, so a non-viewer cannot tell "none" from "has one".',
  auditSignatureChange:
    'INTERNAL — `setStaffSignature` and `removeStaffSignature` (`people/staff-media.ts`) call it in the same ' +
    'transaction to audit every signature change.',
  mayViewSignature:
    'INTERNAL — `signatureLinkGrant` and `signatureBytes` (`files/signature.ts`) and `staffMediaView` (`people/staff-media.ts`) call it; ' +
    'it is the single read rule for signatures, never a screen action.',
  signatureBytes:
    'INTERNAL — `signatureForPrint` (`people/staff-media.ts`) is its only caller, for the print path.',
  signatureLinkGrant:
    'INTERNAL — `authorizeFileRead` (`files/index.ts`) calls it to ' +
    'authorize the 60-second link (the route signs it after commit, DEF-554).',
  signatureForPrint:
    'UNWIRED — RESERVED: print routes for payslips/forms come later (T-434 spec: prints out of scope).',

  // ---- T-336 — per-position access defaults at store creation -------------------------------
  seedStoreAccessDefaults:
    'INTERNAL — `createStore` calls it (`stores/service.ts` step 2c) to seed the ruled defaults ' +
    'on a brand-new store; there is no human boundary because there is nothing yet for a human to ' +
    'act on. `tests/unit/t336-canonical-position-defaults.test.ts`\'s U3 is the closed-caller-list ' +
    'guard that keeps it that way; it also owns the one required barrel re-export (§7:135).',

  // ---- T-511 S6b — the platform sales correction ---------------------------------------------
  correctPlatformSales:
    'INTERNAL — `approveDay` (`settlement-intake/approve.ts`) calls it: the correction posts first and the settlement second, in ONE transaction (design decision 17, BOSS ruling 7). ' +
    'The screen reaches it through the Approve button (`approveDayAction`), never directly (S7b, 11 Nov 2026).',
  correctPlatformSalesOnClock:
    'WRAPPER — the test seam of `correctPlatformSales`, the production entry point which calls this with the Manila clock; only the integration tests pass another clock (a sales day in the fixture calendar). ' +
    'It is not on the barrel, so no app can date an entry in the future.',

  // ---- T-511 S6c — the platform charge with no sales day -------------------------------------
  postPlatformCharge:
    'INTERNAL — `bookPeriodCharge` (`settlement-intake/review.ts`) calls it, after the uploader rule, and posts the weekly fee and any uncategorised charge of the invoice once, before the payout that nets them. ' +
    'The screen reaches it through "Book this charge" (`bookChargeAction`), never directly (S7b, 11 Nov 2026).',
  postPlatformChargeOnClock:
    'WRAPPER — the test seam of `postPlatformCharge`, the production entry point which calls this with the Manila clock; only the integration tests pass another clock (a charge in the fixture calendar). ' +
    'It is not on the barrel, so no app can date an entry in the future.',

  authorizeWith:
    'INTERNAL — the gate with a sentence of the settlement review screen own: `rejectDay`, `reopenDay`, `overrideLoanAllocation`, `bookPeriodCharge` (review.ts) and `approveDay` (approve.ts) call it; it is exported only so approve.ts shares it (S7a).',

  // ---- T-511 S5b — the settlement review stage ---------------------------------------------
  loanCheckForDay:
    'INTERNAL — `dayBlockers`, `dayBlockersForLines` and `getReviewDayDetail` / `listReviewDays` (`settlement-intake/review.ts`) call it; the screens read the loan check through ' +
    'them, never directly (BOSS approved this row, 5 Nov 2026).',
  dayBlockersForLines:
    'INTERNAL — `listReviewDays` (`settlement-intake/review.ts`) calls it to work out the blockers of the whole day table in a fixed number of reads; the screen calls ' +
    '`listReviewDays` (T-511 S5b FIX 1, builder 3, 5 Nov 2026). BOSS approved 6 Nov',
  listReviewDays:
    'INTERNAL — T-699: the whole-table reader (every line, the full derivation per day). The review screen now reads `listActiveReviewDays` and `listBookedReviewDays`; this one stays as ' +
    'the oracle the T-699 equivalence test and the T-511 S5b/S7b review tests compare against (BOSS spec 699, 11 Dec 2026).',
  // ---- T-524 / T-525 — the POS v2 domain and its three doors. The tablet events reach the T-524 writes through the inbox; the rest wait for screens ----
  openStand:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  setSessionDetails:
    'INTERNAL — T-775: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table (session.details_set), one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  correctHeads:
    'INTERNAL — T-798: `decideChange` (packages/domain/src/pos/change-requests.ts) calls it to apply an approved guest-count request; the till has no direct correction.',
  cancelLine:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  addLineDiscount:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  removeLineDiscount:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  applyPresetToAllLines:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  voidUnpaidSession:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction (an offline void needs approve_pos_correction on the actor, an online one a manager PIN); the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  completeSale:
    'INTERNAL — T-525: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table, one event per transaction (the server recomputes the bill); the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  createReservation:
    'INTERNAL — T-628: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table (`reservation.created`), one event per transaction, so a booking works offline; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  takeDeposit:
    'INTERNAL — T-628: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table (`deposit.taken`), one event per transaction, so a deposit works offline; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  seatReservation:
    'INTERNAL — T-628: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table (`reservation.seated`), one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  setReservationStatus:
    'INTERNAL — T-628: `applyPosEvents` (packages/domain/src/pos/inbox.ts) calls it from its kind table (`reservation.status_set`: cancelled / no_show), one event per transaction; the route /api/pos/events calls `applyPosEvents`, so this is not a screen action of its own.',
  postDepositsForZ:
    'INTERNAL — T-628: `writeZ` (packages/domain/src/pos/day-close.ts) calls it inside the close transaction, beside the sales day, as `postConversionsForZ` is called; the routes /api/pos/day-close call `closeDay` / `closeBacklog`, so this is not a screen action of its own.',
  listOpenStands:
    'INTERNAL — T-525: `readPosState` (packages/domain/src/pos/snapshot.ts) calls it for the state poll, each read only for a person who holds its capability; the route /api/pos/state calls `readPosState`, so this is not a screen action of its own.',
  listKitchenQueue:
    'INTERNAL — T-525: `readPosState` (packages/domain/src/pos/snapshot.ts) calls it for the state poll, each read only for a person who holds its capability; the route /api/pos/state calls `readPosState`, so this is not a screen action of its own.',
  listRefillableTables:
    'INTERNAL — T-529: `readPosState` (packages/domain/src/pos/snapshot.ts) calls it for the state poll (`refillTables`), only for a person who holds request_pos_refill or confirm_pos_heads; the route /api/pos/state calls `readPosState`, so this is not a screen action of its own.',
  listPendingChangeRequests:
    "INTERNAL — T-681 S3: `readPosState` (packages/domain/src/pos/snapshot.ts) calls it for the state poll (`changeRequests`: the cashier's full list for a person who holds record_sale, a bare {sessionId, kind} badge for one who only asks for refills); the route /api/pos/state calls `readPosState`, so this is not a screen action of its own.",
  listPendingChangeKinds:
    "INTERNAL — T-681 audit M5: `readPosState` (packages/domain/src/pos/snapshot.ts) calls it for the state poll (`changeRequests`) for a person who holds request_pos_refill but not record_sale: a bare {sessionId, kind} badge per waiting request, no names or values; the route /api/pos/state calls `readPosState`, so this is not a screen action of its own.",
  swapPackage:
    "INTERNAL — T-681 S4: `decideChange` (packages/domain/src/pos/change-requests.ts) calls it when a cashier approves a package change, inside the same transaction as the request's decision; the screen is the cashier's Approve button (decideChangeAction in apps/erp/src/app/pos/refills/actions.ts), so this is not a screen action of its own.",
  listRefillQueue:
    'INTERNAL — T-525: `readPosState` (packages/domain/src/pos/snapshot.ts) calls it for the state poll, each read only for a person who holds its capability; the route /api/pos/state calls `readPosState`, so this is not a screen action of its own.',
  verifyByReplay:
    'INTERNAL — T-732 S2: the `supplier_invoice` replay kind (packages/domain/src/replay/supplier-invoice.ts) calls it while landing a bill; Ian\x27s Verify-old-bills switch (`setVerifyOldBills`, the /replay page) gates it, and the replay actor alone can use it. Not a screen action of its own.',
  ingestSettlementFile:
    'INTERNAL — T-511 S8a: `ingestSettlementUpload` (packages/domain/src/settlement-intake/ingest-many.ts) calls it once per invoice, each in its own transaction, after its own capability check; the upload screen action calls `ingestSettlementUpload`, so this is no longer a screen action of its own.',
  readingFor:
    'INTERNAL — T-531: `xReading` (the X-reading: the Till page reads it on the server; the GET door was removed 17 Dec 2026) and `closeDay` / `closeBacklog` (packages/domain/src/pos/day-close.ts) call it after their own capability check; it is exported only so a test can read a window at a chosen time, so it is not a screen action of its own.',
  postConversionsForZ:
    'INTERNAL — T-534 S2: `closeDay` and `closeBacklog` (packages/domain/src/pos/day-close.ts) call it inside the close transaction for each Z of a LIVE store, after the capability check and the manager approval, to book the Converts of the Z; the routes POST /api/pos/day-close and /api/pos/day-close/backlog call those, so it is not a screen action of its own.',
  postSaleApprover:
    'INTERNAL — T-534 S4: `recordTenderCorrection` (the wrong-payment-method door, route POST /api/pos/tender-corrections) and `recordRefund` (the refund door, route POST /api/pos/refunds) call it after their own capability check, to resolve who approved: the signed-in holder of approve_pos_correction, or a manager\'s PIN; it is not a screen action of its own.',
  postSaleApproval:
    'INTERNAL — T-742: the same resolver as `postSaleApprover` (which wraps it) but it also returns the remote approval request it consumed; `recordRefund` (route POST /api/pos/refunds) and `refundDeposit` / `keepDeposit` (route POST /api/pos/deposits, via `closeReservation`) call it after their own capability check, so it is not a screen action of its own.',
  freeVouchersForLines:
    'INTERNAL — T-729 S1: `cancelLine` and `cancelLineRemaining` (via `cancelRemaining`, packages/domain/src/pos/order.ts) call it inside their own transaction when an unpaid bill drops a line that was redeemed with a voucher, to give the voucher back; the POS order screen and the kitchen action call those, so it is not a screen action of its own.',
  freeVouchersOfSession:
    'INTERNAL — T-729 S1: `voidUnpaidSession` (packages/domain/src/pos/sale.ts) calls it inside its own transaction when an unpaid table is voided, to give every voucher redeemed on it back; the offline inbox of the POS tablet (packages/domain/src/pos/inbox.ts, route POST /api/pos/*) runs `voidUnpaidSession` for a void-table event, so it is not a screen action of its own.',
  closeBillRequestsOfSession:
    'INTERNAL — T-738 S3: `completeSale` (outcome paid) and `voidUnpaidSession` (outcome voided) in packages/domain/src/pos/sale.ts call it inside their own transaction to end the table\'s open bill request after their own capability check; the POS pay screen and the table void (route POST /api/pos/*, the offline inbox) run those, so it is not a screen action of its own.',
issueLoyaltyCardCode:    'INTERNAL — T-758 (audit S-09): `issueCardCodeAtTill` in packages/domain/src/pos/loyalty-bill.ts calls it, and the POS action `issueCardCodeAction` (apps/erp/src/app/pos/loyalty/actions.ts, the loyalty dialog Card code button) calls that; the capability check (record_sale at the store, approve_pos_correction for an old card) is inside it.',
  lookupMembersForCashier:
    'UNWIRED — T-734 S1 (spec docs/tasks/734-loyalty-c8.md, slice S4): finds a loyalty member by phone or name for the cashier (phone shown masked). The domain half is built and tested (packages/domain/tests/integration/t734-loyalty-s1.test.ts); the other half is the POS /pos module and its offline inbox, which slice S4 adds. Until then no screen calls it, on purpose: nothing may sell with it before the POS refusal rules (offline, store switch) exist.',
  linkCardByCashier:
    'UNWIRED — T-734 S1 (spec docs/tasks/734-loyalty-c8.md, slice S4): a cashier links a member card to the open table (earn only). The domain half is built and tested (packages/domain/tests/integration/t734-loyalty-s1.test.ts); the other half is the POS /pos module and its offline inbox, which slice S4 adds. Until then no screen calls it, on purpose: nothing may sell with it before the POS refusal rules (offline, store switch) exist.',
  applyRedemptionCode:
    'UNWIRED — T-734 S1 (spec docs/tasks/734-loyalty-c8.md, slice S4): a cashier types the 6-character code a diner made on the bill and gets the discount in centavos. The domain half is built and tested (packages/domain/tests/integration/t734-loyalty-s1.test.ts); the other half is the POS /pos module and its offline inbox, which slice S4 adds. Until then no screen calls it, on purpose: nothing may sell with it before the POS refusal rules (offline, store switch) exist.',
  finalizeLoyaltyForSale:
    'UNWIRED — T-734 S1 (spec docs/tasks/734-loyalty-c8.md, slice S4): spends the applied code and earns points when the bill is paid. The domain half is built and tested (packages/domain/tests/integration/t734-loyalty-s1.test.ts); the other half is the POS /pos module and its offline inbox, which slice S4 adds. Until then no screen calls it, on purpose: nothing may sell with it before the POS refusal rules (offline, store switch) exist.',
  releaseLoyaltyForVoidedSession:
    'UNWIRED — T-734 S1 (spec docs/tasks/734-loyalty-c8.md, slice S4): gives the held points back when an unpaid table is voided. The domain half is built and tested (packages/domain/tests/integration/t734-loyalty-s1.test.ts); the other half is the POS /pos module and its offline inbox, which slice S4 adds. Until then no screen calls it, on purpose: nothing may sell with it before the POS refusal rules (offline, store switch) exist.',
  addStoreOpeningFigure:
    'UNWIRED — DEF-1086: domain half for entering a store-scoped opening figure after the company books are already open; the other half is the per-store opening UI on the opening-balances screen before the second store moves.',
  removeStoreOpeningFigure:
    'UNWIRED — DEF-1086: domain half for removing a draft store-scoped opening figure after the company books are already open; the other half is the per-store opening UI on the opening-balances screen before the second store moves.',
  valueStoreOpeningStock:
    'UNWIRED — DEF-1086: domain half for valuing a joining store\'s counted stock after the company books are already open; the other half is the per-store opening UI on the opening-balances screen before the second store moves.',
  postStoreOpeningBalances:
    'UNWIRED — DEF-1086: domain half for posting a joining store\'s balanced opening entries after the company books are already open; the other half is the per-store opening UI on the opening-balances screen before the second store moves.',
  reverseLoyaltyForRefund:
    'UNWIRED — T-734 S1 (spec docs/tasks/734-loyalty-c8.md, slice S4): takes back earned points (pro rata) and returns redeemed points after a refund. The domain half is built and tested (packages/domain/tests/integration/t734-loyalty-s1.test.ts); the other half is the POS /pos module and its offline inbox, which slice S4 adds. Until then no screen calls it, on purpose: nothing may sell with it before the POS refusal rules (offline, store switch) exist.',
  deriveSalesDayFromZ:
    'INTERNAL — T-531: `closeDay` and `closeBacklog` (packages/domain/src/pos/day-close.ts) call it inside the close transaction for each Z, after the capability check and the manager approval; the routes POST /api/pos/day-close and /api/pos/day-close/backlog call those, so it is not a screen action of its own.',
};

describe('T-227 — every action-shaped domain export is reachable from a screen', () => {
  const actions = actionShapedExports();
  const appSource = appProductionSource();
  const called = (name: string) => isCalledInSource(appSource, name);

  it('⭐ finds the domain actions and the app source at all (DEF-179 — a scan of nothing passes)', () => {
    // Floors, not ceremony: each collapses to zero if the enumeration breaks — a wrong root, a
    // failed `git ls-files`, a CRLF split that matches nothing.
    expect(actions.size).toBeGreaterThan(150);
    expect(appSource.length).toBeGreaterThan(100_000);
    // ⛔ And the guard must be able to SEE a caller, or "uncalled" would mean "unscanned" and the
    // exemption list would silently have to hold all 214.
    expect([...actions.keys()].filter(called).length).toBeGreaterThan(100);
  });

  it('⛔ every action-shaped export has an apps/ caller or a written exemption', () => {
    const orphans = [...actions]
      .filter(([name]) => !called(name) && EXEMPT[name] === undefined)
      .map(
        ([name, file]) =>
          `${name} (${file}) authorizes, so it presumes a human — and no file under apps/ calls it. ` +
          'Give it a screen, or add an EXEMPT entry naming which of the four kinds it is ' +
          '(internal / wrapper / job / unwired) and the other half.',
      )
      .sort();
    expect(orphans).toEqual([]);
  });

  it('⛔ no exemption outlives its reason — an entry whose export IS called must be deleted', () => {
    // Bible §13 row 138: an exemption matching nothing makes the rule look narrower than it is.
    const stale = Object.keys(EXEMPT)
      .map((name) => {
        if (!actions.has(name)) {
          return `${name} — exempted but no longer an action-shaped domain export. Delete the row.`;
        }
        if (called(name)) {
          return `${name} — exempted as having no caller, and apps/ now calls it. Delete the row; ` +
            'that is the whole point of the exemption being a confession rather than a setting.';
        }
        return null;
      })
      .filter((m): m is string => m !== null)
      .sort();
    expect(stale).toEqual([]);
  });

  it('⚠️ every exemption reason names its kind and says something', () => {
    const KINDS = /^(INTERNAL|WRAPPER|JOB|UNWIRED) —/;
    const weak = Object.entries(EXEMPT)
      .filter(([, reason]) => !KINDS.test(reason) || reason.trim().length < 60)
      .map(([name]) => `${name} — the reason must open with INTERNAL/WRAPPER/JOB/UNWIRED and say why`)
      .sort();
    expect(weak).toEqual([]);
  });
});

/**
 * T-375 S3 - the sales-day entry points, by name. `importSalesDay` is how a LINKED store gets a day and gains its
 * caller here (`importSalesDayAction`); `createSalesDay` and `editSalesDay` stay for UNLINKED stores and keep theirs.
 * Nothing in EXEMPT changes. Read from the file (not `git ls-files`) so an unstaged `import.ts` is still seen.
 */
describe('T-375 S3 - the day entry points keep or gain an apps/ caller', () => {
  const appSource = appProductionSource();
  const called = (name: string) => isCalledInSource(appSource, name);
  const importFile = path.join(repoRoot, 'packages/domain/src/sales-days/import.ts');

  it('importSalesDay is an actor-shaped export of sales-days/import.ts and an app action calls it', () => {
    expect(existsSync(importFile), 'packages/domain/src/sales-days/import.ts must exist').toBe(true);
    const src = codeOnly(readFileSync(importFile, 'utf8'));
    expect(/^export (?:async )?function importSalesDay\s*\(/m.test(src), 'importSalesDay must be exported from import.ts').toBe(true);
    expect(called('importSalesDay'), 'no file under apps/ calls importSalesDay').toBe(true);
    expect(EXEMPT.importSalesDay, 'importSalesDay needs no exemption: it has a caller').toBeUndefined();
  });

  it('control: createSalesDay and editSalesDay still have their callers', () => {
    expect(called('createSalesDay')).toBe(true);
    expect(called('editSalesDay')).toBe(true);
  });
});
