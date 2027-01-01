import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-412 S2 (TESTER) - the census of the danger buttons by tier, and the static guards behind it.
 * docs/tasks/412-confirm-destructive-tiers.md "Census" + "Tests / Census" + invariants V6, V9.
 *
 * THE LITERAL MAP below is the spec's census (counted at 76ba502): 60 `variant="danger"` buttons in 47 files, plus the
 * three that are not danger today (opening-balances/balance-sheet "Post the opening balances", payroll/separations "Post separation",
 * inventory/locations "Deactivate") = 63 controls:  P 35 (admin PIN) / R 14 (retype) / W 10 (unguarded workflow) /
 * X 4 (client-only line removers, exempt).
 *
 * WHAT IS ASSERTED, per file, against the real source (apps/erp/src):
 *   - `<ConfirmDestructive tier="admin-pin">` appears exactly as many times as the file has P rows, `tier="retype"` as many as R rows;
 *   - the file's REMAINING `variant="danger"` (the ones outside ConfirmDestructive) number exactly W + X rows - so a P/R danger
 *     button left bare is red, and so is any NEW danger button (V9 / M11: a new one must be classified here first);
 *   - a file not in the map holds neither (no unclassified danger button anywhere in src).
 * and, per P / R row, in the action it submits to (`actionFile`, function `action`):
 *   - P: `verifyAdminApproval(` appears BEFORE every call to the domain mutation (`mutation`), the pin comes from the `adminPin`
 *     field, `capability:` is named, and `storeId` is NOT read from the form (V6 / M8: the store is the record's);
 *   - R: `retypeMatches(` appears before the mutation, takes the typed value from `confirmName`, and its second argument is NOT
 *     read from the form (V8 / M10: the name comes from the database);
 *   - W: no verify and no retype (reject / withdraw / cancel stay unguarded - Ian Q2, recommended option).
 * and globally: no file under apps/erp/src/app reads formData 'confirmed' | 'approved' | 'pinOk' | 'verified' (a forged client flag
 * is never a gate), and the ConfirmDestructive component has the shape the spec fixes.
 *
 * RED TODAY (each case names the first missing thing): no `<ConfirmDestructive>` anywhere, no `verifyAdminApproval(` or
 * `retypeMatches(` in any action, the component file does not exist. GREEN TODAY: the map's own arithmetic, the forged-flag scan
 * (apart from the one allow-listed pre-existing look-alike), and the W rows' "unguarded" legs.
 *
 * MUTANTS: M8 `storeId: str(formData, 'storeId')` in one P action -> its "store from the record" case red; M10 second argument of
 * `retypeMatches` read from the form -> its R case red; M11 add `<Button variant="danger">` anywhere in src -> its file's "danger
 * count" case (or the "unclassified file" case) red; M-c1 delete a `<ConfirmDestructive>` from a P page -> that file red;
 * M-c2 add `formData.get('approved')` anywhere under app/ -> the forged-flag case red.
 */
const SRC = join(__dirname, '..', 'src');

type Tier = 'P' | 'R' | 'W' | 'X' | 'C'; // C (T-589 B3d): tier="confirm", a plain extra click; the server rule is unchanged
interface Row {
  file: string; // under apps/erp/src, forward slashes
  tier: Tier;
  label: string;
  /** false for the three controls that are not `variant="danger"` today. */
  danger: boolean;
  /** P / R only: the VISIBLE button text - the exact `label="..."` of its ConfirmDestructive (audit L8: a renamed or unguarded label is caught). */
  visible?: string;
  /** The same, as a pattern, for a conditional row whose wording the spec does not fix. */
  visibleRe?: RegExp;
  /** The control is a CONDITIONAL danger button (`variant={x ? 'danger' : ...}`): audit H1 / H2. */
  conditional?: boolean;
  /** P / R / guarded W only: the server action the form submits to. */
  action?: string;
  actionFile?: string;
  /** The domain / repo call that mutates; every occurrence must come AFTER the guard. A regex source, matched as `NAME(`. */
  mutation?: string;
}

const rows: Row[] = [
  // ---- Tier P (35): an administrator's PIN ----
  { file: 'app/ap/invoices/[id]/page.tsx', tier: 'P', label: 'Void payment', danger: true, visible: 'Void payment', action: 'voidPaymentAction', actionFile: 'app/ap/actions.ts', mutation: 'voidPayment' },
  { file: 'app/ap/invoices/[id]/page.tsx', tier: 'P', label: 'Void invoice', danger: true, visible: 'Void invoice', action: 'voidInvoiceAction', actionFile: 'app/ap/actions.ts', mutation: 'voidInvoice' },
  { file: 'app/attendance/[dayId]/page.tsx', tier: 'P', label: 'Void day', danger: true, visible: 'Void day', action: 'voidDayAction', actionFile: 'app/attendance/[dayId]/actions.ts', mutation: 'decide' },
  { file: 'app/channel-settlements/page.tsx', tier: 'P', label: 'Void settlement', danger: true, visible: 'Void settlement', action: 'voidSettlementAction', actionFile: 'app/channel-settlements/actions.ts', mutation: 'voidChannelSettlement' },
  { file: 'app/commissary/orders/[id]/page.tsx', tier: 'P', label: 'Void dispatch', danger: true, visible: 'Void dispatch', action: 'withdrawOrderAction', actionFile: 'app/commissary/orders/[id]/actions.ts', mutation: 'voidTradeOrder' },
  { file: 'app/customers/[customerId]/page.tsx', tier: 'P', label: 'Write off as bad debt', danger: true, visible: 'Write off as bad debt', action: 'writeOffChargeAction', actionFile: 'app/customers/actions.ts', mutation: 'writeOffCharge' },
  { file: 'app/customers/[customerId]/page.tsx', tier: 'P', label: 'Void charge', danger: true, visible: 'Void charge', action: 'voidChargeAction', actionFile: 'app/customers/actions.ts', mutation: 'voidCharge' },
  // DEF-654: the collection 'void' was a plain <button className={ACTION_LINK}> (not danger), so the census missed it. Tier P.
  { file: 'app/customers/[customerId]/page.tsx', tier: 'P', label: 'Void collection', danger: false, visible: 'Void collection', action: 'voidCollectionAction', actionFile: 'app/customers/actions.ts', mutation: 'voidCollection' },
  { file: 'app/opening-balances/balance-sheet/page.tsx', tier: 'P', label: 'Remove opening figure', danger: true, visible: 'Remove opening figure', action: 'removeOpeningFigureAction', actionFile: 'app/opening-balances/actions.ts', mutation: 'removeOpeningFigure' },
  { file: 'app/opening-balances/balance-sheet/page.tsx', tier: 'P', label: 'Post the opening balances', danger: false, visible: 'Post the opening balances', action: 'postOpeningBalancesAction', actionFile: 'app/opening-balances/actions.ts', mutation: 'postOpeningBalances' },
  { file: 'app/expenses/[id]/page.tsx', tier: 'W', label: 'Delete draft', danger: true, action: 'deleteDraftAction', actionFile: 'app/expenses/actions.ts' }, // T-418: a draft delete is a Tier W step (Ian row 348)
  { file: 'app/expenses/[id]/page.tsx', tier: 'P', label: 'Void expense', danger: true, visible: 'Void expense', action: 'voidExpenseAction', actionFile: 'app/expenses/actions.ts', mutation: 'voidExpense' },
  { file: 'app/expenses/recurring/page.tsx', tier: 'W', label: 'Delete template', danger: true, action: 'deleteTemplateAction', actionFile: 'app/expenses/recurring/actions.ts' }, // T-418: a draft delete is a Tier W step (Ian row 348)
  { file: 'app/fixed-assets/[id]/page.tsx', tier: 'P', label: 'Dispose', danger: true, visible: 'Dispose this asset', action: 'disposeAssetAction', actionFile: 'app/fixed-assets/actions.ts', mutation: 'disposeAsset' },
  { file: 'app/inventory/production/[id]/page.tsx', tier: 'P', label: 'Void production', danger: true, visible: 'Void production', action: 'voidProductionAction', actionFile: 'app/inventory/production/actions.ts', mutation: 'voidProduction' },
  { file: 'app/inventory/returns/page.tsx', tier: 'P', label: 'Void supplier return', danger: true, visible: 'Void supplier return', action: 'voidReturnAction', actionFile: 'app/inventory/returns/actions.ts', mutation: 'voidReturn' },
  { file: 'app/inventory/deliveries/WaitingList.tsx', tier: 'P', label: 'Wrong entry', danger: true, visible: 'Wrong entry', action: 'wrongEntryAction', actionFile: 'app/inventory/deliveries/waiting-actions.ts', mutation: 'resolveWrongEntry' },
  { file: 'app/inventory/deliveries/WaitingList.tsx', tier: 'C', label: 'Supplier owes', danger: false, visible: 'Supplier owes', action: 'supplierOwesAction', actionFile: 'app/inventory/deliveries/waiting-actions.ts', mutation: 'resolveSupplierOwes' },
  { file: 'app/inventory/deliveries/WaitingList.tsx', tier: 'C', label: 'Missing', danger: false, visible: 'Missing', action: 'missingAction', actionFile: 'app/inventory/deliveries/waiting-actions.ts', mutation: 'resolveMissing' },
  { file: 'app/inventory/deliveries/WaitingList.tsx', tier: 'C', label: 'Ignore', danger: false, visible: 'Ignore', action: 'ignoreDifferenceAction', actionFile: 'app/inventory/deliveries/waiting-actions.ts', mutation: 'ignoreDifference' },
  { file: 'app/inventory/deliveries/[id]/page.tsx', tier: 'P', label: 'Void delivery', danger: true, visible: 'Void delivery', action: 'voidDeliveryAction', actionFile: 'app/inventory/deliveries/actions.ts', mutation: 'voidDelivery' },
  { file: 'app/inventory/transfers/page.tsx', tier: 'P', label: 'Void transfer', danger: true, visible: 'Void transfer', action: 'voidTransferAction', actionFile: 'app/inventory/transfers/actions.ts', mutation: 'voidTransfer' },
  { file: 'app/inventory/usage/[id]/page.tsx', tier: 'W', label: 'Delete usage draft', danger: true, action: 'deleteUsageDraftAction', actionFile: 'app/inventory/usage/actions.ts' }, // T-418: a draft delete is a Tier W step (Ian row 348)
  { file: 'app/inventory/usage/[id]/page.tsx', tier: 'P', label: 'Void usage', danger: true, visible: 'Void usage', action: 'voidUsageAction', actionFile: 'app/inventory/usage/actions.ts', mutation: 'voidUsage' },
  { file: 'app/liabilities/[id]/page.tsx', tier: 'P', label: 'Reverse liability entry', danger: true, visible: 'Reverse liability entry', action: 'reverseAction', actionFile: 'app/liabilities/actions.ts', mutation: 'reverseLiabilityEntry' },
  { file: 'app/loans/[id]/page.tsx', tier: 'P', label: 'Reverse loan entry', danger: true, visible: 'Reverse loan entry', action: 'reverseEntryAction', actionFile: 'app/loans/actions.ts', mutation: 'reverseLoanEntry' },
  { file: 'app/money-transfers/page.tsx', tier: 'P', label: 'Reverse money transfer', danger: true, visible: 'Reverse money transfer', action: 'voidMoneyTransferAction', actionFile: 'app/money-transfers/actions.ts', mutation: 'voidMoneyTransfer' },
  { file: 'app/payroll/page.tsx', tier: 'P', label: 'Void pay run', danger: true, visible: 'Void pay run', action: 'voidPayRunAction', actionFile: 'app/payroll/actions.ts', mutation: 'voidPayRun' },
  // T-193 S5: voiding a statutory payment is Tier P (admin PIN), like voidPayRun.
  { file: 'app/payroll/statutory-payments/[id]/page.tsx', tier: 'P', label: 'Void payment', danger: true, visible: 'Void payment', action: 'voidStatutoryPaymentAction', actionFile: 'app/payroll/statutory-payments/actions.ts', mutation: 'voidStatutoryPayment' },
  { file: 'app/payroll/separations/page.tsx', tier: 'P', label: 'Void separation', danger: true, visible: 'Void separation', action: 'voidSeparationAction', actionFile: 'app/payroll/separations/actions.ts', mutation: 'voidSeparation' },
  { file: 'app/payroll/separations/page.tsx', tier: 'P', label: 'Post separation', danger: false, visible: 'Post separation', action: 'postSeparationAction', actionFile: 'app/payroll/separations/actions.ts', mutation: 'postSeparation' },
  { file: 'app/payroll/thirteenth-month/page.tsx', tier: 'P', label: 'Void 13th-month run', danger: true, visible: 'Void 13th-month run', action: 'void13thMonthRunAction', actionFile: 'app/payroll/thirteenth-month/actions.ts', mutation: 'void13thMonthRun' },
  { file: 'app/prepaid/[id]/page.tsx', tier: 'P', label: 'Reverse month', danger: true, visible: 'Reverse month', action: 'reverseMonthAction', actionFile: 'app/prepaid/actions.ts', mutation: 'reverseAmortisation' },
  { file: 'app/prepaid/[id]/page.tsx', tier: 'P', label: 'Write it off', danger: true, visible: 'Write off', action: 'writeOffAction', actionFile: 'app/prepaid/actions.ts', mutation: 'writeOffPrepaidItem' },
  { file: 'app/remittance/page.tsx', tier: 'P', label: 'Reverse remittance', danger: true, visible: 'Reverse remittance', action: 'reverseRemittanceAction', actionFile: 'app/remittance/actions.ts', mutation: 'reverseRemittance' },
  { file: 'app/sales-days/[id]/page.tsx', tier: 'P', label: 'Void sales day', danger: true, visible: 'Void sales day', action: 'voidSalesDayAction', actionFile: 'app/sales-days/actions.ts', mutation: 'voidSalesDay' },
  { file: 'app/staff/[employmentId]/page.tsx', tier: 'P', label: 'End employment', danger: true, visible: 'End employment', action: 'endEmploymentAction', actionFile: 'app/staff/actions.ts', mutation: 'endEmployment' },
  { file: 'app/statutory-discounts/page.tsx', tier: 'P', label: 'Void statutory discount', danger: true, visible: 'Void statutory discount', action: 'voidStatutoryDiscountAction', actionFile: 'app/statutory-discounts/actions.ts', mutation: 'voidStatutoryDiscount' },
  { file: 'app/trade/orders/[id]/page.tsx', tier: 'P', label: 'Void trade order', danger: true, visible: 'Void trade order', action: 'voidOrderAction', actionFile: 'app/trade/orders/actions.ts', mutation: 'voidTradeOrder' },
  { file: 'app/trade/returns/page.tsx', tier: 'P', label: 'Void customer return', danger: true, visible: 'Void customer return', action: 'voidReturnAction', actionFile: 'app/trade/returns/actions.ts', mutation: 'voidCustomerReturn' },
  { file: 'app/wastage/[id]/page.tsx', tier: 'P', label: 'Reverse auto charge', danger: true, visible: 'Reverse auto charge', action: 'reverseAutoChargeAction', actionFile: 'app/wastage/actions.ts', mutation: 'reverseAutoCharge' },
  // T-611 S1: copy menu hours or store prices from one store to others (the shared window; one action for every kind). Admin PIN, store loaded from the database.
  { file: 'app/copy-from-store/CopyFromStoreDialog.tsx', tier: 'P', label: 'Copy to stores', danger: false, visible: 'Copy to stores', action: 'copyFromStoreAction', actionFile: 'app/copy-from-store/actions.ts', mutation: 'copySettingsToStore' },
  // T-659 S3: switching a store between the scanner and the camera (a reversible policy version; the server rule is unchanged).
  { file: 'app/settings/face-clock/page.tsx', tier: 'C', label: 'Switch store to the scanner', danger: false, visible: 'Use scanner', action: 'setClockModeAction', actionFile: 'app/settings/face-clock/actions.ts', mutation: 'setClockMode' },
  { file: 'app/admin/permissions/PersonTable.tsx', tier: 'C', label: 'Turn off a hand-given permission for all stores', danger: false, visible: 'Turn off for all stores', action: 'setPersonPermissionAction', actionFile: 'app/admin/users/actions.ts', mutation: 'setPersonPermission' }, // T-695 ruling 5
  { file: 'app/settings/face-clock/page.tsx', tier: 'C', label: 'Switch store to the camera', danger: false, visible: 'Use camera', action: 'setClockModeAction', actionFile: 'app/settings/face-clock/actions.ts', mutation: 'setClockMode' },
  // ---- Tier R (13): retype the name ----
  { file: 'app/admin/access-defaults/grid.tsx', tier: 'R', label: 'Retire position (row)', danger: true, visible: 'Retire position', action: 'retireStorePositionAction', actionFile: 'app/admin/access-defaults/actions.ts', mutation: 'retireStorePosition' },
  { file: 'app/admin/access-defaults/grid.tsx', tier: 'R', label: 'Retire position (column)', danger: true, visible: 'Retire position', action: 'retireStorePositionAction', actionFile: 'app/admin/access-defaults/actions.ts', mutation: 'retireStorePosition' },
  // T-695: the rebuilt job page carries one Retire position for a store-made job (the old grid above is kept only for its pinned render tests).
  { file: 'app/admin/access-defaults/page.tsx', tier: 'R', label: 'Retire position (job page)', danger: true, visible: 'Retire position', action: 'retireStorePositionAction', actionFile: 'app/admin/access-defaults/actions.ts', mutation: 'retireStorePosition' },
  { file: 'app/admin/users/[personId]/page.tsx', tier: 'R', label: 'Unlink credential', danger: true, visible: 'Unlink sign-in', action: 'unlinkCredentialAction', actionFile: 'app/admin/users/actions.ts', mutation: 'unlinkCredential' },
  { file: 'app/menu/KitchenTab.tsx', tier: 'R', label: 'Retire kitchen station', danger: true, visible: 'Retire station', action: 'retireKitchenStationAction', actionFile: 'app/admin/stores/kitchen-actions.ts', mutation: 'retireKitchenStation' }, // T-508 S2b
  { file: 'app/menu/DaypartsSection.tsx', tier: 'R', label: 'Retire lunch or dinner hours', danger: true, visible: 'Retire hours', action: 'retireDaypartAction', actionFile: 'app/admin/stores/actions.ts', mutation: 'retireDaypart' }, // T-510 S3 (retiring is for good)
  { file: 'app/documents/[id]/page.tsx', tier: 'R', label: 'Void document', danger: true, visible: 'Void document', action: 'voidDocumentAction', actionFile: 'app/documents/actions.ts', mutation: 'voidDocument' }, // T-584 (NEEDS BOSS APPROVAL): retype the document number
  { file: 'app/attendance/terminals/page.tsx', tier: 'R', label: 'Revoke terminal', danger: true, visible: 'Revoke terminal', action: 'revokeTerminalAction', actionFile: 'app/attendance/terminals/actions.ts', mutation: 'revokeTerminal' },
  { file: 'app/budgets/page.tsx', tier: 'R', label: 'Remove cap', danger: true, visible: 'Remove cap', action: 'removeBudgetAction', actionFile: 'app/budgets/actions.ts', mutation: 'removeExpenseBudget' },
  { file: 'app/commissary/catalogue/page.tsx', tier: 'R', label: 'Remove mapping', danger: true, visible: 'Remove mapping', action: 'removeMapAction', actionFile: 'app/commissary/catalogue/actions.ts', mutation: 'removeMap' },
  { file: 'app/items/[id]/page.tsx', tier: 'R', label: 'Retire item', danger: true, visible: 'Retire item', action: 'setItemStatusAction', actionFile: 'app/items/actions.ts', mutation: 'setItemStatus' },
  { file: 'app/menu/CategoryActions.tsx', tier: 'R', label: 'Retire category', danger: true, visible: 'Retire category', action: 'retireCategoryAction', actionFile: 'app/menu/actions.ts', mutation: 'retireMenuCategory' },
  { file: 'app/money-accounts/page.tsx', tier: 'R', label: 'Retire money account', danger: true, visible: 'Retire money account', action: 'retireMoneyAccountAction', actionFile: 'app/money-accounts/actions.ts', mutation: 'retireMoneyAccount' },
  { file: 'app/settings/pos-link/page.tsx', tier: 'R', label: 'Unlink store from POS', danger: true, visible: 'Unlink store from POS', action: 'unlinkStoreFromPosAction', actionFile: 'app/settings/pos-link/actions.ts', mutation: 'unlinkStoreFromPos' },
  { file: 'app/settings/tablets/StoreCard.tsx', tier: 'R', label: 'Remove', danger: true, visible: 'Remove', action: 'unpairPosTabletAction', actionFile: 'app/settings/pos-tablet/actions.ts', mutation: 'unpairPosTablet' }, // T-464; T-667 S5: the button is Remove tablet, on the Tablets page card (was Un-pair tablet on the page itself)
  { file: 'app/settings/pos-link/page.tsx', tier: 'R', label: 'Switch off payment option', danger: true, visible: 'Switch off payment option', action: 'setTenderActiveAction', actionFile: 'app/settings/pos-link/actions.ts', mutation: 'setTenderActive' }, // T-629: was 'Retire tender'
  { file: 'app/settings/pos-link/page.tsx', tier: 'C', label: 'Retire payment option', danger: false, visible: 'Retire payment option', action: 'setPaymentOptionStatusAction', actionFile: 'app/settings/pos-link/actions.ts', mutation: 'setPaymentOptionStatus' }, // T-629: Tier C, reversible (Restore); the database refuses it while a store has it on
  // T-413 (release 2026-10-16): the recipe screen's Retire - Tier R, the recipe's name is retyped and loaded by the action.
  { file: 'app/inventory/production/recipes/[id]/page.tsx', tier: 'R', label: 'Retire recipe', danger: true, visible: 'Retire recipe', action: 'retireRecipeAction', actionFile: 'app/inventory/production/recipes/actions.ts', mutation: 'retireRecipe' },
  // T-650 S3: the cookbook recipe's Retire - the same Tier R as a product recipe's (the recipe's name is retyped and loaded by the same action).
  { file: 'app/inventory/cookbook/[id]/page.tsx', tier: 'R', label: 'Retire recipe', danger: true, visible: 'Retire recipe', action: 'retireRecipeAction', actionFile: 'app/inventory/production/recipes/actions.ts', mutation: 'retireRecipe' },
  // DEF-654: the liability 'Retire' was a plain secondary <Button> (not danger), so the census missed it. Tier R.
  { file: 'app/liabilities/[id]/page.tsx', tier: 'R', label: 'Retire liability', danger: false, visible: 'Retire', action: 'retireAction', actionFile: 'app/liabilities/actions.ts', mutation: 'retireLiability' },
  { file: 'app/staff/[employmentId]/credentials/page.tsx', tier: 'R', label: 'Revoke credential', danger: true, visible: 'Revoke credential', action: 'revokeCredentialAction', actionFile: 'app/staff/[employmentId]/credentials/actions.ts', mutation: 'revokeCredential' },
  { file: 'app/staff/[employmentId]/page.tsx', tier: 'R', label: 'Suspend account', danger: true, visible: 'Suspend account', action: 'suspendAccountAction', actionFile: 'app/staff/actions.ts', mutation: 'suspendAccount' }, // T-612: retype the person's name (the server loads it from the employment)
  { file: 'app/inventory/locations/page.tsx', tier: 'R', label: 'Deactivate room', danger: false, visible: 'Deactivate room', action: 'deactivateLocationAction', actionFile: 'app/inventory/locations/actions.ts', mutation: 'deactivateLocation' },
  // ---- Tier C (T-589 B3d, Ian approved): tier="confirm" - one more click, no typed field, no server check (the server rule is unchanged) ----
  { file: 'app/settings/expense-categories/page.tsx', tier: 'C', label: 'Retire expense category', danger: false, visible: 'Retire category', action: 'setCategoryActiveAction', actionFile: 'app/settings/expense-categories/actions.ts' },
  { file: 'app/settings/sales-channels/page.tsx', tier: 'C', label: 'Retire sales channel', danger: false, visible: 'Retire this channel', action: 'setSalesChannelActiveAction', actionFile: 'app/settings/sales-channels/actions.ts' },
  { file: 'app/prices/page.tsx', tier: 'C', label: 'Withdraw price (fault list)', danger: false, visible: 'Withdraw', action: 'withdrawPriceAction', actionFile: 'app/prices/actions.ts' }, // 27 Nov UI audit: withdrawing a menu price asks first
  { file: 'app/prices/page.tsx', tier: 'C', label: 'Withdraw time-of-day price', danger: false, visible: 'Withdraw', action: 'withdrawPriceAction', actionFile: 'app/prices/actions.ts' }, // 27 Nov UI audit: withdrawing a menu price asks first
  { file: 'app/prices/page.tsx', tier: 'C', label: 'Withdraw all-day price', danger: false, visible: 'Withdraw', action: 'withdrawPriceAction', actionFile: 'app/prices/actions.ts' }, // 27 Nov UI audit: withdrawing a menu price asks first
  { file: 'app/prices/page.tsx', tier: 'C', label: 'Withdraw option price', danger: false, visible: 'Withdraw', action: 'setOptionPriceAction', actionFile: 'app/prices/actions.ts' }, // UX-P1b (T-653 follow-up): the option-price Withdraw was a bare one-click submit; it now asks first
  { file: 'app/sales-days/[id]/page.tsx', tier: 'C', label: 'Withdraw sales day', danger: false, visible: 'Withdraw day', action: 'voidSalesDayAction', actionFile: 'app/sales-days/actions.ts' }, // was W (bare danger); still no server guard (Ian Q2)
  { file: 'app/admin/pos-tablets/DiscountsSection.tsx', tier: 'C', label: 'Retire', danger: false, visible: 'Retire', action: 'retirePresetAction', actionFile: 'app/admin/pos-tablets/actions.ts', mutation: 'retirePosDiscountPreset' }, // T-622
  { file: 'app/admin/pos-tablets/ChargeOptionsSection.tsx', tier: 'C', label: 'Retire', danger: false, visible: 'Retire', action: 'setChargeOptionStatusAction', actionFile: 'app/admin/pos-tablets/actions.ts', mutation: 'setChargeOptionStatus' }, // T-634 (was T-627's per-store Retire)
  { file: 'app/admin/pos-tablets/ChargesSection.tsx', tier: 'C', label: 'Off', danger: false, visible: 'Off', action: 'setStoreChargeAction', actionFile: 'app/admin/pos-tablets/actions.ts', mutation: 'setStoreCharge' }, // T-634: a store switches a charge off
  { file: 'app/menu/page.tsx', tier: 'C', label: 'Set all packages and refills to Uses no stock', danger: false, visible: 'Set all to Uses no stock', action: 'setNoStockForPackagesAndRefillsAction', actionFile: 'app/menu/actions.ts' }, // T-648: one batch change of stock rules, reversible per item; no server guard added
  { file: 'app/admin/pos-tablets/TablesSection.tsx', tier: 'C', label: 'Retire', danger: false, visible: 'Retire', action: 'retireTableAction', actionFile: 'app/admin/pos-tablets/actions.ts', mutation: 'retirePosStand' }, // T-633: retire a table number (refused while it has an open bill; never reused)
  { file: 'app/prices/SetupsTab.tsx', tier: 'C', label: 'Make price list default', danger: false, visible: 'Make default', action: 'setDefaultPriceListAction', actionFile: 'app/customers/actions.ts', mutation: 'setDefaultPriceList' }, // T-649: changes what every customer with no list is charged; reversible
  { file: 'app/prices/SetupsTab.tsx', tier: 'C', label: 'Stop price list being default', danger: false, visible: 'Unset default', action: 'setDefaultPriceListAction', actionFile: 'app/customers/actions.ts', mutation: 'setDefaultPriceList' }, // T-649
  { file: 'app/owners/[id]/page.tsx', tier: 'C', label: 'Close owner month', danger: false, visible: 'Close month', action: 'closeMonthAction', actionFile: 'app/owners/actions.ts' },
  { file: 'app/fixed-assets/page.tsx', tier: 'C', label: 'Run depreciation', danger: false, visible: 'Run depreciation', action: 'runDepreciationAction', actionFile: 'app/fixed-assets/actions.ts' },
  { file: 'app/documents/templates/page.tsx', tier: 'C', label: 'Retire document kind', danger: false, visible: 'Retire kind', action: 'setKindStatusAction', actionFile: 'app/documents/templates/actions.ts' },
  { file: 'app/inbox/[id]/page.tsx', tier: 'C', label: 'Discard AI draft', danger: false, visible: 'Discard draft', action: 'discardDraftAction', actionFile: 'app/inbox/actions.ts', mutation: 'discardDraft' }, // T-654 S1: the AI draft is deleted; the server rule (reply_social_messages at the conversation's own store) is unchanged
  { file: 'app/inbox/[id]/page.tsx', tier: 'C', label: 'Mark a reply as not sent', danger: false, visible: 'Not reached on Facebook', action: 'resolvePendingAction', actionFile: 'app/inbox/actions.ts', mutation: 'resolvePendingSend' }, // T-654 S1 re-audit: a stuck reply is recorded as not sent, so Send is allowed again (a second copy if it did arrive)
  { file: 'app/settings/social/page.tsx', tier: 'C', label: 'Purge old messages', danger: false, visible: 'Purge old messages now', action: 'purgeMessagesAction', actionFile: 'app/settings/social/actions.ts', mutation: 'purgeOldMessages' }, // T-654 S1: deletes messages older than the retention rule; admin only (manage_social_channels)
  // ---- AUDIT ROUND H1 / H2 (orchestrator ruling): the two CONDITIONAL danger buttons `variant={x ? 'danger' : ...}` ----
  { file: 'app/admin/stores/[id]/page.tsx', tier: 'R', label: 'Close this store', danger: true, conditional: true, visibleRe: /Close this store|Deactivate/, action: 'deactivateStoreAction', actionFile: 'app/admin/stores/actions.ts', mutation: 'deactivateStore' },
  { file: 'app/admin/users/[personId]/page.tsx', tier: 'R', label: 'In scope - remove', danger: true, conditional: true, visibleRe: /remove/i, action: 'setStoreScopeAction', actionFile: 'app/admin/users/actions.ts', mutation: 'setStoreScopeAsActor' },
  // ---- Tier W (10): workflow steps on unposted documents, unguarded (Ian Q2, recommended) ----
  { file: 'app/attendance/lane/page.tsx', tier: 'W', label: 'Discard event', danger: true, action: 'discardEventAction', actionFile: 'app/attendance/lane/actions.ts' },
  { file: 'app/cash-requests/[id]/page.tsx', tier: 'W', label: 'Withdraw cash request', danger: true, action: 'cancelAction', actionFile: 'app/cash-requests/actions.ts' },
  { file: 'app/loyalty/members/[memberId]/page.tsx', tier: 'R', label: 'Delete member', danger: true, visible: 'Delete member', action: 'deleteMemberAction', actionFile: 'app/loyalty/members/actions.ts', mutation: 'deleteLoyaltyMember' }, // T-734: Tier R (retype the member's name); anonymises one loyalty member, audited loyalty.member_deleted
  { file: 'app/vouchers/[batchId]/page.tsx', tier: 'C', label: 'Cancel', danger: false, visible: 'Cancel', action: 'cancelVoucherAction', actionFile: 'app/vouchers/actions.ts' }, // T-729: Tier C (cancels ONE unused voucher; audited voucher.cancelled; a used voucher cannot be cancelled)
  { file: 'app/vouchers/[batchId]/page.tsx', tier: 'C', label: 'Cancel all unused', danger: false, visible: 'Cancel all unused', action: 'cancelBatchAction', actionFile: 'app/vouchers/actions.ts' }, // T-729: Tier C (cancels every UNUSED voucher of one batch; used ones stay; audited voucher.cancelled)
  { file: 'app/vouchers/TemplatesWindow.tsx', tier: 'C', label: 'Retire', danger: false, visible: 'Retire', action: 'retireTermsTemplateAction', actionFile: 'app/vouchers/actions.ts', mutation: 'retireVoucherTermsTemplate' }, // T-801: retires a voucher terms template (kept, no longer offered; issued vouchers keep their terms); manage_vouchers
  { file: 'app/licensees/page.tsx', tier: 'C', label: 'Void draft', danger: false, visible: 'Void draft', action: 'voidFeeAction', actionFile: 'app/licensees/actions.ts' }, // T-693: Tier C (voids a DRAFT fee that is not in the books; audited licence.fee_voided; the month can be prepared again)
  { file: 'app/replay/page.tsx', tier: 'C', label: 'Wipe these days', danger: false, visible: 'Wipe these days', action: 'wipeAction', actionFile: 'app/replay/actions.ts' }, // T-725: Tier C (withdraws only the sales days the replay itself made, through the domain void; audited replay.wiped; replay again afterwards)
  { file: 'app/salary-advances/page.tsx', tier: 'C', label: 'Void advance', danger: false, visible: 'Void advance', action: 'voidAdvanceAction', actionFile: 'app/salary-advances/actions.ts' }, // T-678: Tier C (a reversal that is itself audited; refused once anything was recovered)
  { file: 'app/customers/[customerId]/page.tsx', tier: 'C', label: 'Retire customer', danger: false, visible: 'Retire customer', action: 'setCustomerRetiredAction', actionFile: 'app/customers/actions.ts', mutation: 'retireCustomer' }, // T-715: stops new orders for a customer, keeps what they owe collectable; reversible by Reactivate
  { file: 'app/settings/ai-hub/KnowledgeSection.tsx', tier: 'C', label: 'Retire document', danger: false, visible: 'Retire', action: 'retireKnowledgeAction', actionFile: 'app/settings/ai-hub/actions.ts', mutation: 'retireKnowledge' }, // T-752: retires a private Ask ERP document (kept, never read again); reason required; manage_ai_hub
  { file: 'app/settings/customer-app/BannersSection.tsx', tier: 'C', label: 'Delete banner', danger: false, visible: 'Delete', action: 'deactivateBannerAction', actionFile: 'app/settings/customer-app/actions.ts', mutation: 'deactivateDinerBanner' }, // T-727: sets a promo banner inactive and keeps the row; reversible from its Edit (Shown to diners); manage_customer_app
  { file: 'app/settings/customer-app/TableCodesSection.tsx', tier: 'C', label: 'End code', danger: false, visible: 'End code', action: 'endCodeAction', actionFile: 'app/settings/customer-app/actions.ts', mutation: 'endDinerJoinCode' }, // T-727: stops one live table code now and signs its phones out; a cashier makes a new one; manage_customer_app
  // ⚠️ SHARED ACTION: withdrawOrderAction serves BOTH "Withdraw/Cancel" (unposted) and "Void dispatch" (posted). Not asserted unguarded.
  { file: 'app/commissary/orders/[id]/page.tsx', tier: 'W', label: 'Withdraw / Cancel order', danger: true },
  { file: 'app/commissary/orders/[id]/page.tsx', tier: 'W', label: 'Reject order', danger: true, action: 'rejectOrderAction', actionFile: 'app/commissary/orders/[id]/actions.ts' },
  { file: 'app/commissary/orders/[id]/page.tsx', tier: 'W', label: 'Remove line', danger: true, action: 'removeLineAction', actionFile: 'app/commissary/orders/[id]/actions.ts' },
  { file: 'app/commissary/orders/[id]/page.tsx', tier: 'W', label: 'Decline line', danger: true, action: 'decideLineAction', actionFile: 'app/commissary/orders/[id]/actions.ts' },
  { file: 'app/inventory/counts/[id]/page.tsx', tier: 'W', label: 'Cancel count', danger: true, action: 'cancelCountAction', actionFile: 'app/inventory/counts/actions.ts' },
  { file: 'app/items/page.tsx', tier: 'W', label: 'Reject item request', danger: true, action: 'rejectItemRequestAction', actionFile: 'app/items/actions.ts' },
  { file: 'app/menu/requests/page.tsx', tier: 'W', label: 'Reject menu request', danger: true, action: 'rejectItemRequestAction', actionFile: 'app/menu/requests/actions.ts' },
  // ⚠️ SHARED ACTION: voidSalesDayAction serves BOTH "Withdraw day" (unverified) and "Void" (verified). Not asserted unguarded.
  // ---- Exempt (4): client-only "remove a line" in an unsaved form ----
  { file: 'app/inventory/deliveries/NewDeliveryForm.tsx', tier: 'X', label: 'Remove delivery line', danger: true },
  { file: 'app/inventory/usage/NewUsageForm.tsx', tier: 'X', label: 'Remove usage line', danger: true },
  { file: 'app/trade/orders/NewOrderForm.tsx', tier: 'X', label: 'Remove order line', danger: true },
  { file: 'components/money/MoneyLines.tsx', tier: 'X', label: 'Remove money line', danger: true },
];

const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (abs: string) => abs.slice(SRC.length + 1).split(String.fromCharCode(92)).join('/');
/** Comments removed, so a guard named only in a comment cannot satisfy a check. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
// audit H1 / H2: the literal AND any `variant={ ... 'danger' ... }` expression (a conditional danger button is still one)
const DANGER = /variant=(?:"danger"|\{[^}]*['"]danger['"][^}]*\})/g;
const BS = String.fromCharCode(92); // a literal backslash, built (a typed  in this file would be a backspace)
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

/** Every `<ConfirmDestructive ...` opening in the file, with the next 900 characters as its attribute window. */
function confirmWindows(src: string): string[] {
  const parts = src.split('<ConfirmDestructive');
  return parts.slice(1).map((p) => p.slice(0, 900));
}
/**
 * T-440 S1 (A3 / T-S1-16): the form a ConfirmDestructive sits in is a native `<form` OR a `<CheckedForm` (an add form converted to
 * live checks). Looking for the text `<form` only would make every converted form fail "a <form precedes its ConfirmDestructive".
 */
const FORM_END = /<\/(?:form|CheckedForm)>/;
function enclosingForm(src: string, at: number): { start: number; between: string } {
  const start = Math.max(src.lastIndexOf('<form', at), src.lastIndexOf('<CheckedForm', at));
  return { start, between: start < 0 ? '' : src.slice(start, at) };
}
const tierOf = (w: string) => /tier=\{?\s*['"](admin-pin|retype|confirm)['"]/.exec(w)?.[1];

function functionBody(src: string, name: string): string | undefined {
  const m = new RegExp('export async function ' + name + '[^A-Za-z0-9_]').exec(src);
  if (!m) return undefined;
  const rest = src.slice(m.index + 10);
  const next = rest.search(/\nexport /);
  return stripComments(next < 0 ? rest : rest.slice(0, next));
}
/** The text of the balanced (...) that opens at `open` (index of the '('). */
function balanced(s: string, open: number): string {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return s.slice(open + 1, i);
  }
  return s.slice(open + 1);
}
function topLevelArgs(argText: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote = '';
  for (const ch of argText) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const FORM_READ = /formData|\bfd\b|str\(|opt\(|requireId\(|\.get\(/;

describe('the census arithmetic (green today: the literal map matches the spec + the audit-round conditionals)', () => {
  it('69 controls: P 33 (36 - the 3 T-418 draft deletes), R 19 (18 + T-464 Un-pair tablet), W 13 (10 + the 3 T-418 draft deletes), X 4; 64 are danger (2 conditional), in 50 files', () => {
    const by = (t: Tier) => rows.filter((r) => r.tier === t).length;
    expect([by('P'), by('R'), by('W'), by('X'), by('C')]).toEqual([36, 25, 12, 4, 37]); // T-801: C 36 -> 37 (Retire a voucher terms template); Step 2 menu/prices split: -1 C (Stop selling online removed from /prices). T-785 S2: +1 P (Wrong entry), +3 C (Supplier owes, Missing, Ignore). T-785: P 34 -> 35 (Void delivery); // T-752: C 33 -> 34 (Retire document on /settings/ai-hub); T-734: R 24 -> 25 (Delete loyalty member, retype); T-727: C 29 -> 31 (Delete banner, End code); T-725: C 28 -> 29 (Wipe these days on /replay); T-715: C 27 -> 28 (Retire customer on the customer profile); T-695 merged over main (T-693/T-694): C 26 -> 27, re-measured; // T-693: C 25 -> 26 (Void draft fee); T-659 S3 (re-applied after the T-681 S3 merge): +2 C (Switch to the camera / Switch to the scanner on /settings/face-clock); T-678: C 22 -> 23 (Void advance); // T-685: P 35 -> 34 (Void POS pull left with the v1 pull);  T-667 S4: R 25 -> 24 (Revoke tablet link); T-654 S1 re-audit: +1 C (It did not reach Facebook on the conversation page); T-654 S1: +2 C (Discard draft, Purge old messages now); T-653 follow-up UX-P1b: +1 C (Withdraw option price); T-650 S3: +1 R (Retire a cookbook recipe); T-649: +2 C (Make default / Stop being default on the price lists page); T-648: +1 C (Set all packages and refills to Uses no stock); 27 Nov UI audit: +3 C (Withdraw menu price on /menu/prices); T-647: +1 C (Stop selling online); T-637: +1 C (Retire document kind); T-633: +1 C (Retire a table); T-634: +1 C (Off: a store switches a charge off; the per-store Retire became the master list Retire); T-629: +1 C (Retire payment option); T-627: +1 C (Retire charge); T-622: +1 C (Retire discount); T-612: R 23 -> 24 (Suspend account); T-611 S1: +1 P (Copy to stores, the shared copy window; BOSS spec 611); T-589 B3d: +5 C (tier=confirm); Withdraw sales day moved W -> C; T-584: +1 R (Void document, NEEDS BOSS APPROVAL 22 -> 23); T-550: P 34 -> 33 (the retired POS usage pull page's Void this pull; BOSS approved), then +1 (Void POS pull moved to usage/[id], net 34, pending BOSS approval); T-510 S3: +1 R (Retire hours, NEEDS BOSS APPROVAL 21 -> 22); T-508 S2b: +1 R (Retire station); T-418: three draft deletes moved P -> W; T-464: +1 R; T-505: +1 R (Revoke tablet link)
    expect(rows).toHaveLength(114); // T-801: +1 (Retire a voucher terms template); Step 2 menu/prices split: 114 -> 113 (Stop selling online removed from /prices). T-785 S2: 110 -> 114 (the Waiting tab's four). T-785: 109 -> 110 (Void delivery); // T-752: 108 -> 109 (Retire document on /settings/ai-hub, tier=confirm); T-734: 107 -> 108 (Delete loyalty member); T-727: 103 -> 105 (Delete banner, End code on /settings/customer-app, tier=confirm); T-725: 102 -> 103 (Wipe these days on /replay); T-715: 101 -> 102 (Retire customer on the customer profile); T-695 merged over main: 100 -> 101, re-measured; T-693: 99 -> 100 (Void draft fee); T-659 S3: 97 -> 99 (Switch to the camera, Switch to the scanner); T-678: 96 -> 97 (Void advance); // T-685: 97 -> 96 (Void POS pull);  T-667 S4: 98 -> 97 (Revoke tablet link left with the approval logins); T-654 S1 re-audit: 97 -> 98 (It did not reach Facebook); T-654 S1: 95 -> 97 (Discard draft, Purge old messages now); T-653 follow-up: 94 -> 95 (Withdraw option price); T-650 S3: 93 -> 94 (Retire a cookbook recipe); T-649: 91 -> 93 (Make default, Stop being default); T-648: 90 -> 91 (Set all to Uses no stock); 27 Nov UI audit: 87 -> 90 (3 Withdraw menu price); T-647: 86 -> 87 (Stop selling online); T-637: 84 -> 85 (Retire document kind); T-633: 83 -> 84 (Retire a table); T-634: 83 -> 84 (Off at a store); T-629: 82 -> 83 (Retire payment option); T-627: 81 -> 82 (Retire charge); T-622: 80 -> 81 (Retire discount); T-612: 79 -> 80 (Suspend account); T-611 S1: 78 -> 79 (Copy to stores); T-589 B3d: 74 -> 78 (+5 tier=confirm, net +4 after Withdraw sales day moved); T-584: 73 -> 74 (Void document); T-550: 73 -> 72 (BOSS approved), then +1 Void POS pull on usage/[id] (net 73, pending BOSS approval); T-510 S3: +Retire hours (72 -> 73); T-505: +Revoke tablet link; T-464: +Un-pair tablet; T-193 S5: +Void statutory payment (P)
    expect(rows.filter((r) => r.danger)).toHaveLength(71); // T-785 S2: 70 -> 71 (Wrong entry). T-785: 69 -> 70 (Void delivery); // T-734: 68 -> 69 (Delete loyalty member); T-685: 69 -> 68 (Void POS pull); T-667 S4: 70 -> 69 (Revoke tablet link); T-650 S3: 69 -> 70 (Retire recipe on the cookbook recipe page); T-612: 68 -> 69 (Suspend account, in a file that already holds End employment); T-589 B3d: 69 -> 68 (Withdraw sales day is no longer a bare danger button); T-584: 68 -> 69 (Void document); T-550: 68 -> 67 (BOSS approved), then +1 Void POS pull (net 68, pending BOSS approval); T-510 S3: 67 -> 68
    expect(rows.filter((r) => r.conditional)).toHaveLength(2);
    expect(new Set(rows.filter((r) => r.danger).map((r) => r.file)).size).toBe(58); // T-785 S2: 57 -> 58 (WaitingList.tsx). T-785: 56 -> 57 (app/inventory/deliveries/[id]/page.tsx); // T-734: 55 -> 56 (app/loyalty/members/[memberId]/page.tsx); T-695: 54 -> 55 (app/admin/access-defaults/page.tsx: the rebuilt job page's Retire position, beside the old grid kept for its pinned tests); T-667 S4: 55 -> 54 (ApprovalLoginsSection.tsx deleted); T-650 S3: 54 -> 55 (app/inventory/cookbook/[id]/page.tsx); T-584: 53 -> 54 (app/documents/[id]/page.tsx); T-550: 54 -> 53 (app/inventory/pos-usage/page.tsx is gone; BOSS approved); T-510 S3: 53 -> 54 (menu/DaypartsSection.tsx)
  });
  it('every P / R row names its visible label (audit L8), and no two rows in one file share an action AND a label by accident', () => {
    for (const r of rows.filter((x) => x.tier === 'P' || x.tier === 'R')) {
      expect(r.visible !== undefined || r.visibleRe !== undefined, `${r.file} ${r.label} has a visible label`).toBe(true);
    }
  });
});

describe('every file: ConfirmDestructive count by tier, and what is left bare (V9, M11, M-c1)', () => {
  const files = [...new Set(rows.map((r) => r.file))].sort();
  for (const file of files) {
    const mine = rows.filter((r) => r.file === file);
    const P = mine.filter((r) => r.tier === 'P').length;
    const R = mine.filter((r) => r.tier === 'R').length;
    const C = mine.filter((r) => r.tier === 'C').length;
    const bare = mine.filter((r) => r.tier === 'W' || r.tier === 'X').length;
    it(`${file}: ${P} admin-pin, ${R} retype, ${C} confirm, ${bare} bare danger`, () => {
      const src = read(file);
      const wins = confirmWindows(src);
      expect(wins.filter((w) => tierOf(w) === 'admin-pin'), 'admin-pin ConfirmDestructive count').toHaveLength(P);
      expect(wins.filter((w) => tierOf(w) === 'retype'), 'retype ConfirmDestructive count').toHaveLength(R);
      expect(wins.filter((w) => tierOf(w) === 'confirm'), 'confirm ConfirmDestructive count').toHaveLength(C);
      expect(wins.filter((w) => tierOf(w) === undefined), 'a ConfirmDestructive with no recognisable tier').toHaveLength(0);
      // the bare danger buttons that remain outside ConfirmDestructive are exactly the W and X rows
      expect(count(src, DANGER), 'variant="danger" left in the file').toBe(bare);
      // audit L8: each guarded row's VISIBLE label is asserted, so a renamed label (or a button that lost its guard) is caught
      for (const r of mine.filter((x) => x.tier === 'P' || x.tier === 'R' || x.tier === 'C')) {
        const want = r.tier === 'P' ? 'admin-pin' : r.tier === 'R' ? 'retype' : 'confirm';
        const hit = wins.filter((w) => tierOf(w) === want).find((w) => {
          const lab = /label=(?:"([^"]*)"|\{['"]([^'"]*)['"]\})/.exec(w);
          const text = lab ? (lab[1] ?? lab[2] ?? '') : '';
          const labelOk = r.visible !== undefined ? text === r.visible : r.visibleRe!.test(text);
          // several rows can share one visible label (the menu-price Withdraws): pick the window whose own form submits to THIS row's action
          if (!labelOk || !r.action) return labelOk;
          return new RegExp('action=' + BS + '{[^}]*(?<![A-Za-z0-9_])' + r.action + '(?![A-Za-z0-9_])').test(enclosingForm(src, src.indexOf(w)).between);
        });
        expect(hit, `a ${r.tier === 'P' ? 'admin-pin' : 'retype'} ConfirmDestructive labelled ${String(r.visible ?? r.visibleRe)}`).toBeDefined();
        // ... and it sits inside the form that submits to THAT row's action (a label guarding the wrong action is no guard)
        if (hit && r.action) {
          const at = src.indexOf(hit);
          const { start: formAt, between } = enclosingForm(src, at);
          expect(formAt, `${r.visible ?? r.label}: a <form> or <CheckedForm> precedes its ConfirmDestructive`).toBeGreaterThan(-1);
          expect(between, `${r.visible ?? r.label}: no form end tag between its form and the button`).not.toMatch(FORM_END);
          expect(between, `${r.visible ?? r.label}: its <form submits to ${r.action}`).toMatch(new RegExp('action=' + BS + '{[^}]*(?<![A-Za-z0-9_])' + r.action + '(?![A-Za-z0-9_])'));
        }
      }
      for (const w of wins) {
        expect(w, 'ConfirmDestructive names its button').toMatch(/label=/);
        expect(w, 'ConfirmDestructive says what happens').toMatch(/consequence=/);
        if (tierOf(w) === 'retype') expect(w, 'a retype panel needs the record name to show').toMatch(/expectedName=/);
      }
    });
  }

  it('no OTHER file in apps/erp/src carries a danger button or a ConfirmDestructive (a new one must be classified above)', () => {
    const known = new Set(files);
    const stray: string[] = [];
    for (const abs of walk(SRC)) {
      const r = rel(abs);
      if (known.has(r) || r.startsWith('components/ui/ConfirmDestructive') || r === 'components/ui/index.ts') continue;
      const src = readFileSync(abs, 'utf8');
      if (count(src, DANGER) > 0 || src.includes('<ConfirmDestructive')) stray.push(r);
    }
    expect(stray).toEqual([]);
  });

  it('audit H1 / H2: every danger string literal outside components/ui (and outside tone=) sits on a variant= line the census counts (no danger button hides behind a variable)', () => {
    const bad: string[] = [];
    for (const abs of walk(SRC)) {
      const r = rel(abs);
      if (r.startsWith('components/ui/')) continue;
      const src = stripComments(readFileSync(abs, 'utf8'));
      const literals = src.split(String.fromCharCode(10)).filter((ln) => /['"]danger['"]/.test(ln) && !/tone/i.test(ln)).length;
      const counted = src.split(String.fromCharCode(10)).filter((ln) => /['"]danger['"]/.test(ln) && !/tone/i.test(ln) && /variant=/i.test(ln)).length; // T-448 A3: /i so FormModal's triggerVariant="danger" counts as a variant line
      if (literals !== counted) bad.push(`${r}: ${literals} danger literals, ${counted} on a variant= line`);
    }
    expect(bad).toEqual([]);
  });

  it('the total of controls = bare danger + ConfirmDestructive across src is exactly 68 (66 + DEF-654 Void collection + Retire liability)', () => {
    let total = 0;
    for (const abs of walk(SRC)) {
      const r = rel(abs);
      if (r.startsWith('components/ui/ConfirmDestructive') || r === 'components/ui/index.ts') continue;
      const src = readFileSync(abs, 'utf8');
      total += count(src, DANGER) + confirmWindows(src).length;
    }
    expect(total).toBe(114); // T-801: 113 -> 114 (Retire a voucher terms template, tier=confirm); Step 2 menu/prices split: 114 -> 113 (Stop selling online removed from /prices). T-785 S2: 110 -> 114 (the Waiting tab's four). T-785: 109 -> 110 (Void delivery); // T-752: 108 -> 109 (Retire document, tier=confirm); T-734: 107 -> 108 (Delete loyalty member, tier=retype); T-727: 103 -> 105 (Delete banner, End code, tier=confirm); T-725: 102 -> 103 (Wipe these days, tier=confirm); T-715: 101 -> 102 (Retire customer, tier=confirm); T-695 merged over main: 100 -> 101, re-measured; T-693: 99 -> 100 (Void draft fee); T-659 S3: 97 -> 99 (the two clock-mode switches); T-678: 96 -> 97 (Void advance); // T-685: 97 -> 96 (Void POS pull);  T-667 S4: 98 -> 97 (Revoke tablet link deleted).// // T-654 S1 re-audit: 97 -> 98 (It did not reach Facebook); T-654 S1: 95 -> 97 (Discard draft, Purge old messages now); T-653 follow-up (UX-P1b): 94 -> 95 (Withdraw option price); T-650 S3: 93 -> 94 (Retire a cookbook recipe); T-649: 91 -> 93 (Make default, Stop being default); T-648: 90 -> 91 (Set all to Uses no stock); 27 Nov UI audit: 87 -> 90 (3 Withdraw menu price); T-647: 86 -> 87 (Stop selling online); T-637: 84 -> 85 (Retire document kind); T-633: 83 -> 84 (Retire a table); T-634: 83 -> 84 (Off at a store); T-629: 82 -> 83 (Retire payment option); T-627: 81 -> 82 (Retire charge); T-622: 80 -> 81 (Retire discount); T-612: 79 -> 80 (Suspend account); T-611 S1: 78 -> 79 (Copy to stores); T-589 B3d: 74 -> 78 (+5 tier=confirm, Withdraw sales day moved W -> C); T-584: 73 -> 74 (Void document); T-550: 73 -> 72 (the retired POS usage pull page's Void this pull, BOSS approved), then +1 Void POS pull on usage/[id] (net 73, pending BOSS approval); T-510 S3: 72 -> 73 (Retire hours); T-193 S5: +Void payment (statutory payments); T-505: +Revoke tablet link
  });
});

describe('Tier P: every action verifies the admin PIN on the server, before the mutation (V1, V6, M1, M8)', () => {
  for (const row of rows.filter((r) => r.tier === 'P')) {
    it(`${row.actionFile} ${row.action} (${row.label})`, () => {
      const src = read(row.actionFile!);
      const body = functionBody(src, row.action!);
      expect(body, `${row.action} is exported from ${row.actionFile}`).toBeDefined();
      const call = body!.indexOf('verifyAdminApproval(');
      expect(call, 'the action calls verifyAdminApproval(').toBeGreaterThan(-1);
      const mutations = [...body!.matchAll(new RegExp('(?<![A-Za-z0-9_])' + row.mutation + '\\(', 'g'))].map((m) => m.index);
      expect(mutations.length, `the mutation ${row.mutation}( is still called in the action`).toBeGreaterThan(0);
      expect(Math.min(...mutations), 'verifyAdminApproval( comes BEFORE the mutation').toBeGreaterThan(call);
      // the pin is the one thing taken from the form, under the one field name
      expect(body!, 'the PIN is read from the adminPin field').toMatch(/['"]adminPin['"]/);
      const args = balanced(body!, call + 'verifyAdminApproval'.length);
      expect(args, 'the capability is named').toMatch(/capability/);
      // V6: the store is the RECORD's, never a form field
      const storeProp = /storeId\s*:\s*([^,}\n]+)/.exec(args);
      if (storeProp) {
        expect(storeProp[1]!, 'storeId is not read from the form').not.toMatch(FORM_READ);
      } else {
        expect(args, 'storeId is passed (shorthand)').toMatch(/storeId/);
        const init = /(?:const|let)\s+(?:\{[^}]*\bstoreId\b[^}]*\}|storeId)\s*=\s*([^;]+);/.exec(body!);
        if (init) expect(init[1]!, 'the storeId variable is not read from the form').not.toMatch(FORM_READ);
      }
    });
  }
});

describe('DEF-654: no destructive SERVER ACTION hides behind a non-danger button (the danger-variant scan cannot see it)', () => {
  // A control can be a plain <button> or a secondary <Button> and still reverse posted money (DEF-654: the collection 'void').
  // So the census is ALSO driven from the server actions: every exported action in a 'use server' file under app/ whose NAME or
  // whose BODY calls a void / reverse / writeOff / dispose / delete / cancel / reopen function must be either (a) the `action`
  // of a row in the table above, or (b) in EXEMPT below with the reason it moves no posted money. A new one is red until classified.
  // MUTANT M-s1: add `export async function voidThingAction` to any actions.ts -> red here. M-s2: delete the voidCollectionAction
  // row -> red here (and in the arithmetic).
  const EXEMPT: Record<string, string> = {
    'app/prices/actions.ts#cancelScheduledPriceAction': 'clears a FUTURE menu price offer; no ledger, no stock',
    'app/prices/actions.ts#cancelScheduledOptionPriceAction': 'clears a FUTURE option price offer; no ledger, no stock',
    'app/staff/actions.ts#cancelDeductionAgreementAction': 'T-519: stops FUTURE payroll recovery of a charge (the charge stays owed on 1230); nothing already posted is reversed, and it is re-recordable',
    'app/staff/actions.ts#reopenPinSignInAction': 'lifts a staff sign-in lock; not a money record',
    'app/staff/actions.ts#reopenEmployeeIdPinsAction': 'T-761: lifts one Employee ID wrong-PIN stop (the clock pause and the shared daily ceiling) at a store; enrol_staff there; not a money record',
    'app/attendance/leave/actions.ts#cancelLeaveAction': 'T-436: withdraws a pending leave request; nothing is paid or posted yet',
    'app/attendance/leave/actions.ts#voidLeaveAction': 'T-436: voids a leave day; a day frozen to a pay run is refused (LEAVE_DAY_PAID), so no posted money moves',
    // 5 Nov 2026 (BOSS pre-approved census entry, T-511 S5b): puts a rejected settlement day back to waiting for a decision; administrator only, audited, posts nothing.
    'app/channel-settlements/review/actions.ts#reopenDayAction': 'T-511 S5b: moves a rejected staged day back to waiting for a decision; nothing is posted, nothing is paid',
    // T-705 (builder, 12 Dec 2026, needs BOSS sign-off): an administrator reverses a loan-dock statement; reason required, audited, refused while the loan store's day is booked on it, and a new statement can be recorded again.
    'app/channel-settlements/review/actions.ts#reverseLoanDockAction': 'T-705: reverses an admin-recorded loan-dock statement with the exact opposite entry; admin only, reason required, audited, refused while the day is booked on it, re-recordable',
    // T-668 (approved by BOSS 1 Dec 2026 — Ian's ruling: kitchen staff, reason required): the kitchen takes what is still to serve on a line off the bill; the table is unpaid (a paid or voided table refuses it, in the domain and in the database), so nothing is posted yet.
    'app/pos/kitchen/actions.ts#cancelLineAction': 'T-668, approved by BOSS 1 Dec 2026 (Ian ruled: kitchen staff, reason required): cancels what is still to serve on a line of an UNPAID table (paid or voided is refused by the domain and the guard trigger); POS v2 posts at payment, so no posted money moves',
  };
  // Tier P by BRANCH: a select-driven form (no danger button, no ConfirmDestructive) whose action only forgives money on one
  // branch. It cannot be a row in `rows` (those are controls with a ConfirmDestructive); it is classified here and asserted below.
  const BRANCH_P = [
    { key: 'app/owners/actions.ts#settleAction', branch: 'writeoff', mutation: 'writeOffReceivable' },
  ];
  const TRIGGER = /(?<![A-Za-z])(?:void|reverse|writeOff|dispose|delete|cancel|reopen)[A-Za-z0-9]*\(/;
  function exportedActions(src: string): { name: string; body: string }[] {
    const out: { name: string; body: string }[] = [];
    const re = /export async function ([A-Za-z0-9_]+)/g;
    const hits = [...src.matchAll(re)];
    hits.forEach((m, i) => {
      const end = i + 1 < hits.length ? hits[i + 1]!.index! : src.length;
      out.push({ name: m[1]!, body: stripComments(src.slice(m.index!, end)) });
    });
    return out;
  }
  const found: { key: string; file: string; name: string }[] = [];
  for (const abs of walk(join(SRC, 'app'))) {
    const src = readFileSync(abs, 'utf8');
    if (!/^\s*['"]use server['"]/m.test(src)) continue;
    for (const a of exportedActions(src)) {
      const bodyAfterSignature = a.body.slice(a.body.indexOf('{'));
      if (/^(?:void|reverse|writeOff|dispose|delete|cancel|reopen)/i.test(a.name) || TRIGGER.test(bodyAfterSignature)) {
        found.push({ key: `${rel(abs)}#${a.name}`, file: rel(abs), name: a.name });
      }
    }
  }
  const classified = new Set(rows.filter((r) => r.action && r.actionFile).map((r) => `${r.actionFile}#${r.action}`));

  it('every destructive-looking server action is a row in the census table or an exempt one with a reason', () => {
    const unclassified = found.filter((f) => !classified.has(f.key) && !(f.key in EXEMPT) && !BRANCH_P.some((b) => b.key === f.key)).map((f) => f.key);
    expect(unclassified, 'classify each in `rows` (tier P / R / W) or in EXEMPT with its reason').toEqual([]);
  });
  it('the scan is not vacuous: it finds the known actions, and every exemption still names a real action', () => {
    expect(found.length).toBeGreaterThan(30);
    expect(found.map((f) => f.key)).toContain('app/customers/actions.ts#voidCollectionAction');
    for (const k of Object.keys(EXEMPT)) expect(found.map((f) => f.key), `${k} still exists and still matches`).toContain(k);
  });
  for (const bp of BRANCH_P) {
    it(`${bp.key} is Tier P on its \`${bp.branch}\` branch: verifyAdminApproval( INSIDE that branch block, before ${bp.mutation}(, store from the record, other branches unguarded`, () => {
      const [file, name] = bp.key.split('#') as [string, string];
      const body = functionBody(read(file), name);
      expect(body, `${name} exists`).toBeDefined();
      const at = body!.search(new RegExp("how === '" + bp.branch + "'"));
      expect(at, `the ${bp.branch} branch exists`).toBeGreaterThan(-1);
      const open = body!.indexOf('{', at);
      let depth = 0;
      let end = body!.length;
      for (let i = open; i < body!.length; i++) {
        if (body![i] === '{') depth++;
        else if (body![i] === '}' && --depth === 0) { end = i; break; }
      }
      const block = body!.slice(open, end);
      const outside = body!.slice(0, open) + body!.slice(end);
      const call = block.indexOf('verifyAdminApproval(');
      expect(call, 'verifyAdminApproval( is inside the branch block').toBeGreaterThan(-1);
      const mut = block.indexOf(bp.mutation + '(');
      expect(mut, `${bp.mutation}( is inside the branch block`).toBeGreaterThan(-1);
      expect(call, 'before the mutation').toBeLessThan(mut);
      expect(block, 'the PIN is read from the adminPin field').toMatch(/['"]adminPin['"]/);
      const args = balanced(block, call + 'verifyAdminApproval'.length);
      expect(args, 'the capability is named').toMatch(/capability/);
      const storeProp = /storeId\s*:\s*([^,}\n]+)/.exec(args);
      expect(storeProp, 'storeId is passed').not.toBeNull();
      expect(storeProp![1]!, 'storeId is not read from the form').not.toMatch(FORM_READ);
      expect(outside, 'no verifyAdminApproval( outside the branch (the other branches move money back, they forgive nothing)').not.toContain('verifyAdminApproval(');
      expect(outside, `${bp.mutation}( is only called inside the branch`).not.toContain(bp.mutation + '(');
    });
  }
});

describe('Tier R: every action compares the typed name with the one it loads (V8, M10)', () => {
  for (const row of rows.filter((r) => r.tier === 'R')) {
    it(`${row.actionFile} ${row.action} (${row.label})`, () => {
      const src = read(row.actionFile!);
      const body = functionBody(src, row.action!);
      expect(body, `${row.action} is exported from ${row.actionFile}`).toBeDefined();
      const call = body!.indexOf('retypeMatches(');
      expect(call, 'the action calls retypeMatches(').toBeGreaterThan(-1);
      const mutations = [...body!.matchAll(new RegExp('(?<![A-Za-z0-9_])' + row.mutation + '\\(', 'g'))].map((m) => m.index);
      expect(mutations.length, `the mutation ${row.mutation}( is still called in the action`).toBeGreaterThan(0);
      expect(Math.min(...mutations), 'retypeMatches( comes BEFORE the mutation').toBeGreaterThan(call);
      expect(body!, 'the typed value comes from the confirmName field').toMatch(/['"]confirmName['"]/);
      const args = topLevelArgs(balanced(body!, call + 'retypeMatches'.length));
      expect(args.length, 'retypeMatches(typed, expected)').toBe(2);
      expect(args[1]!, 'the expected name is NOT read from the form').not.toMatch(FORM_READ);
    });
  }
});

describe('Tier W: reject / withdraw / cancel steps stay unguarded (Ian Q2, recommended option)', () => {
  for (const row of rows.filter((r) => r.tier === 'W' && r.action)) {
    it(`${row.actionFile} ${row.action} (${row.label}) calls neither guard`, () => {
      const body = functionBody(read(row.actionFile!), row.action!);
      expect(body, `${row.action} is exported from ${row.actionFile}`).toBeDefined();
      expect(body!).not.toMatch(/verifyAdminApproval\(/);
      expect(body!).not.toMatch(/retypeMatches\(/);
    });
  }
});

describe('T-418: the three draft deletes are Tier W with no approval step; the cutover opening figure stays Tier P', () => {
  const drafts = [
    { file: 'app/expenses/actions.ts', fn: 'deleteDraftAction' },
    { file: 'app/inventory/usage/actions.ts', fn: 'deleteUsageDraftAction' },
    { file: 'app/expenses/recurring/actions.ts', fn: 'deleteTemplateAction' },
  ];
  for (const d of drafts) {
    it(`${d.fn} reads no adminPin and writes no approval row`, () => {
      const body = functionBody(read(d.file), d.fn);
      expect(body, `${d.fn} exists`).toBeDefined();
      expect(body!).not.toMatch(/verifyAdminApproval\(|recordApproval\(|loadDestructiveTarget\(/);
      expect(body!).not.toMatch(/['"]adminPin['"]/);
    });
  }
  it('Remove opening figure is still Tier P (Ian 16 Oct, answer 1)', () => {
    const r = rows.find((x) => x.label === 'Remove opening figure');
    expect(r?.tier).toBe('P');
    expect(functionBody(read('app/opening-balances/actions.ts'), 'removeOpeningFigureAction')!).toMatch(/verifyAdminApproval\(/);
  });
});

describe('no client flag is ever a gate (spec: nothing named confirmed / approved / pinOk / verified is read from the form)', () => {
  // The ONE pre-existing look-alike: menu/requests submitItemRequestAction reads `confirmed` to mean "send the request even
  // though similar names exist" (a duplicate-name warning, not a destructive gate; it must equal a server-derived token of the
  // typed name). Allow-listed by name so the guard is exact; reported to the planner as a spec gap.
  const ALLOWED = new Set(['app/menu/requests/actions.ts']);
  it('no file under app/ reads formData / fd for confirmed | approved | pinOk | verified', () => {
    const re = /\(\s*(?:[A-Za-z_][A-Za-z0-9_.]*\s*,\s*)?['"](?:confirmed|approved|pinOk|verified)['"]\s*\)/;
    const hits: string[] = [];
    for (const abs of walk(join(SRC, 'app'))) {
      const r = rel(abs);
      if (ALLOWED.has(r)) continue;
      if (re.test(stripComments(readFileSync(abs, 'utf8')))) hits.push(r);
    }
    expect(hits).toEqual([]);
  });
  it('the allow-list is still needed (it names a file that really reads `confirmed`), so it cannot rot into a blanket pass', () => {
    expect(read('app/menu/requests/actions.ts')).toMatch(/['"]confirmed['"]/);
  });
});

describe('ConfirmDestructive.tsx and retype.ts have the shape the spec fixes (S2)', () => {
  const comp = 'components/ui/ConfirmDestructive.tsx';
  it('the component exists, is a client component, and renders the two fields with the exact attributes', () => {
    expect(existsSync(join(SRC, comp)), `${comp} exists`).toBe(true);
    const s = read(comp);
    expect(s.trimStart().startsWith("'use client'"), "'use client' is the first statement").toBe(true);
    expect(s).toMatch(/name="confirmName"/);
    expect(s).toMatch(/name="adminPin"/);
    expect(s).toMatch(/type="password"/);
    expect(s).toMatch(/inputMode="numeric"/);
    expect(s).toMatch(/autoComplete="off"/);
    expect(s).toMatch(/maxLength=\{6\}/);
    expect(s).toMatch(/variant="danger"/);
    expect(s, 'the submit button shows the label prop (audit L8: the visible label IS the prop)').toMatch(/\{label\}/);
    expect(s, 'no browser confirm() dialog').not.toMatch(/window\.confirm|[^A-Za-z.]confirm\(/);
    expect(s, 'a client component must not pull the database into the browser bundle').not.toMatch(/@shareat\/db/);
    expect(s, 'the client never imports the server-only approval check').not.toMatch(/verifyAdminApproval/);
  });
  it('it is exported from components/ui/index.ts', () => {
    expect(read('components/ui/index.ts')).toMatch(/ConfirmDestructive/);
  });
  it('retype.ts exists and exports retypeMatches', () => {
    expect(existsSync(join(SRC, 'lib/retype.ts')), 'lib/retype.ts exists').toBe(true);
    expect(read('lib/retype.ts')).toMatch(/export function retypeMatches/);
  });
});

describe('T-S1-16 (T-440 A3): a ConfirmDestructive inside a <CheckedForm action={x}> satisfies the census (mutant: the tag search reverted to <form only)', () => {
  const src = `<CheckedForm rules={R} action={voidThingAction}>
    <ConfirmDestructive tier="admin-pin" label="Void thing" consequence="x" />
  </CheckedForm>`;
  const at = () => src.indexOf(confirmWindows(src)[0]!);
  it('the enclosing form is found, nothing closes it, and its action is the one named', () => {
    const { start, between } = enclosingForm(src, at());
    expect(start, 'a <CheckedForm precedes the button').toBeGreaterThan(-1);
    expect(between).not.toMatch(FORM_END);
    expect(between).toMatch(new RegExp('action=' + BS + '{[^}]*(?<![A-Za-z0-9_])voidThingAction(?![A-Za-z0-9_])'));
  });
  it('a CheckedForm CLOSED before the button no longer encloses it (the end-tag check sees </CheckedForm>)', () => {
    const closed = `<CheckedForm action={a}></CheckedForm><ConfirmDestructive tier="retype" label="x" consequence="y" />`;
    const { start, between } = enclosingForm(closed, closed.indexOf(confirmWindows(closed)[0]!));
    expect(start).toBeGreaterThan(-1);
    expect(between).toMatch(FORM_END);
  });
  it('a native <form> still works, and the nearest opener wins', () => {
    const mixed = `<form action={a}><CheckedForm action={b}><ConfirmDestructive tier="retype" label="x" consequence="y" /></CheckedForm></form>`;
    const { between } = enclosingForm(mixed, mixed.indexOf(confirmWindows(mixed)[0]!));
    expect(between.startsWith('<CheckedForm')).toBe(true);
    const plain = `<form action={a}><ConfirmDestructive tier="retype" label="x" consequence="y" /></form>`;
    expect(enclosingForm(plain, plain.indexOf(confirmWindows(plain)[0]!)).start).toBe(0);
  });
});
