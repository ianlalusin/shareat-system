/**
 * Single declarative map of ERP Server Actions -> capability required to SHOW the action button/form.
 *
 * Mirrors `route-capability.ts`:
 * - Presentation ONLY: `authorize()` inside every domain service remains the real security gate.
 * - A destructive action's entry is the capability the domain's `loadDestructiveTarget` requires at the record's store BEFORE
 *   it asks for the administrator PIN (the PIN is a second factor on top, pinned by `PIN_VERIFIED_ACTIONS` in
 *   `tests/unit/action-capability-coverage.test.ts`). `'admin-pin'` stays in the type for a control with NO capability
 *   precondition; none today.
 * - `null` means explicitly open to any viewer who passed the route gate.
 * - Keyed by `<relative-actions-file>:<ActionName>` so same-named actions across folders never collide.
 */
import type { Capability } from '@shareat/auth';

export type ActionRequirement = Capability | readonly Capability[] | { readonly allOf: readonly Capability[] } | 'admin-pin' | null;

export const ACTION_CAPABILITY = {
  // PR 1 — AP, Suppliers, Expenses & Cash Requests
  'ap/actions.ts:recordInvoiceAction': 'record_supplier_invoice',
  'ap/actions.ts:setInvoiceLinesAction': 'record_supplier_invoice',
  'ap/actions.ts:verifyInvoiceAction': 'verify_supplier_invoice',
  'ap/actions.ts:voidInvoiceAction': 'void_supplier_invoice',
  'ap/actions.ts:voidPaymentAction': 'record_ap_payment',
  'ap/actions.ts:createSupplierAction': ['create_supplier', 'approve_supplier'],
  'ap/actions.ts:editSupplierAction': 'approve_supplier',
  'ap/actions.ts:recordPaymentAction': 'record_ap_payment',
  'ap/actions.ts:autoAllocatePaymentAction': 'record_ap_payment',
  'ap/actions.ts:recordInvoiceExpenseAction': { allOf: ['create_expense', 'approve_expense'] },

  'expenses/actions.ts:approveExpenseAction': 'approve_expense',
  // Draft edit/delete is NOT mapped: the capability depends on the edit window, so the page asks the domain's `editCapabilityFor`.
  'expenses/actions.ts:voidExpenseAction': 'void_expense',

  'cash-requests/actions.ts:createRequestAction': 'create_expense',
  'cash-requests/actions.ts:cancelAction': 'create_expense',
  'cash-requests/actions.ts:decideAction': 'approve_expense',
  'cash-requests/actions.ts:releaseAction': 'approve_expense',
  'cash-requests/actions.ts:settleAction': 'approve_expense',

  // PR 2 — Finance & Period Close
  'findings/actions.ts:acknowledgeFindingAction': 'close_period',
  'findings/actions.ts:closePeriodAction': 'close_period',
  'findings/actions.ts:createMissingClosedPeriodAction': 'create_missing_period',
  'findings/actions.ts:bookMissedMonthAction': 'book_missed_month',

  'fixed-assets/actions.ts:createAssetAction': 'manage_fixed_assets',
  'fixed-assets/actions.ts:saveAssetAction': 'manage_fixed_assets',
  'fixed-assets/actions.ts:runDepreciationAction': 'run_depreciation',
  'fixed-assets/actions.ts:disposeAssetAction': 'manage_fixed_assets',

  'liabilities/actions.ts:createLiabilityAction': 'approve_expense',
  'liabilities/actions.ts:chargeAction': 'approve_expense',
  'liabilities/actions.ts:payAction': 'approve_expense',
  'liabilities/actions.ts:retireAction': 'approve_expense',
  'liabilities/actions.ts:reverseAction': 'approve_expense',

  'loans/actions.ts:createLoanAction': 'manage_chart_of_accounts',
  'loans/actions.ts:disburseLoanAction': 'record_ap_payment',
  'loans/actions.ts:recordPaymentAction': 'record_ap_payment',
  'loans/actions.ts:reverseEntryAction': 'record_ap_payment',

  'money-accounts/actions.ts:copyV1AccountsAction': 'manage_chart_of_accounts',
  'money-accounts/actions.ts:createMoneyAccountAction': 'manage_chart_of_accounts',
  'money-accounts/actions.ts:renameMoneyAccountAction': 'manage_chart_of_accounts',
  'money-accounts/actions.ts:retireMoneyAccountAction': 'manage_chart_of_accounts',

  'owners/actions.ts:createOwnerAction': 'manage_chart_of_accounts',
  'owners/actions.ts:contributionAction': 'transfer_funds',
  'owners/actions.ts:drawingAction': 'transfer_funds',
  'owners/actions.ts:settleAction': ['transfer_funds', 'approve_expense'],
  'owners/actions.ts:settleCash': 'transfer_funds',
  'owners/actions.ts:settleApprove': 'approve_expense',
  'owners/actions.ts:closeMonthAction': 'approve_expense',

  'prepaid/actions.ts:createPrepaidItemAction': 'manage_prepaid_items',
  'prepaid/actions.ts:confirmTermAction': 'manage_prepaid_items',
  'prepaid/actions.ts:amortiseAction': 'run_amortisation',
  'prepaid/actions.ts:reverseMonthAction': 'run_amortisation',
  'prepaid/actions.ts:writeOffAction': 'manage_prepaid_items',

  'service-charge/actions.ts:distributeAction': 'approve_expense',

  'statutory-discounts/actions.ts:recordStatutoryDiscountAction': 'record_statutory_discount',
  'statutory-discounts/actions.ts:voidStatutoryDiscountAction': 'void_statutory_discount',

  'till/actions.ts:openShiftAction': 'record_till_count',
  'till/actions.ts:recordCountAction': 'record_till_count',
  'till/actions.ts:closeShiftAction': 'record_till_count',
  'till/actions.ts:chargeShortageAction': 'resolve_till_variance',

  // PR 3 — Operations, Commissary, Inventory & Trade
  'commissary/catalogue/actions.ts:upsertLinkAction': 'manage_commissary_offerings',
  'commissary/catalogue/actions.ts:upsertOfferingAction': 'manage_commissary_offerings',
  'commissary/catalogue/actions.ts:upsertMapAction': 'manage_commissary_map',
  'commissary/catalogue/actions.ts:removeMapAction': 'manage_commissary_map',

  'commissary/discrepancies/actions.ts:resolveDiscrepancyAction': 'resolve_trade_discrepancy',
  'commissary/discrepancies/actions.ts:deferDiscrepancyAction': 'resolve_trade_discrepancy',

  'customers/actions.ts:voidCollectionAction': 'admin-pin',
  'customers/actions.ts:voidChargeAction': 'admin-pin',
  'customers/actions.ts:writeOffChargeAction': 'admin-pin',

  'inventory/production/actions.ts:voidProductionAction': 'void_production',
  'inventory/returns/actions.ts:voidReturnAction': 'void_supplier_return',
  'inventory/transfers/actions.ts:voidTransferAction': 'void_transfer',
  'inventory/usage/actions.ts:voidUsageAction': 'void_usage_record',

  'trade/orders/actions.ts:postFranchiseCreditAction': 'resolve_trade_discrepancy',
  'trade/orders/actions.ts:voidOrderAction': ['approve_buyer', 'dispatch_branch_order'],
  'trade/returns/actions.ts:voidReturnAction': 'admin-pin',

  'checklists/actions.ts:submitChecklistAction': 'submit_checklist',
  'checklists/actions.ts:resubmitChecklistAction': 'submit_checklist',
  'checklists/actions.ts:sendBackChecklistAction': 'review_checklist',
  'checklists/actions.ts:acceptChecklistAction': 'review_checklist',
  'settings/checklists/actions.ts:saveChecklistAction': 'manage_checklists',
  'settings/online-ordering/actions.ts:setOnlineSettingsAction': 'manage_online_ordering',
  'wastage/actions.ts:recordOrderWastageAction': 'record_order_wastage',
  'wastage/actions.ts:disputeOrderWastageAction': 'resolve_order_wastage',
  'wastage/actions.ts:resolveOrderWastageAction': 'resolve_order_wastage',
  'wastage/actions.ts:reverseAutoChargeAction': 'reverse_auto_charge',

  // PR 4 — People, Attendance, Settings & Sales Days
  'attendance/lane/actions.ts:retryEventAction': 'manage_attendance',
  'attendance/lane/actions.ts:discardEventAction': 'provision_clock_terminal',
  'attendance/terminals/actions.ts:provisionTerminalAction': 'provision_clock_terminal',
  'attendance/terminals/actions.ts:mintTerminalTokenAction': 'provision_clock_terminal',
  'attendance/terminals/actions.ts:revokeTerminalAction': 'provision_clock_terminal',
  'attendance/[dayId]/actions.ts:voidDayAction': 'manage_attendance',

  'payroll/actions.ts:setPayRateAction': 'set_pay_rate',
  'payroll/actions.ts:voidPayRunAction': 'run_payroll',
  'payroll/separations/actions.ts:postSeparationAction': 'run_payroll',
  'payroll/separations/actions.ts:voidSeparationAction': 'run_payroll',
  'payroll/statutory-payments/actions.ts:voidStatutoryPaymentAction': 'remit_statutory',
  'payroll/thirteenth-month/actions.ts:void13thMonthRunAction': 'run_payroll',

  'remittance/actions.ts:setCashPolicyAction': 'set_cash_policy',
  'remittance/actions.ts:reverseRemittanceAction': 'accept_remittance',

  'sales-days/actions.ts:importSalesDayAction': 'submit_sales_day',
  'sales-days/actions.ts:createSalesDayAction': 'submit_sales_day',
  'sales-days/actions.ts:voidSalesDayAction': 'void_sales_day',

  'settings/attendance/actions.ts:updateAttendanceConfigAction': 'manage_store_settings',
  'settings/attendance/actions.ts:addLeaveTypeAction': 'manage_users',
  'settings/attendance/actions.ts:setLeaveTypeActiveAction': 'manage_users',

  'staff/actions.ts:upsertStorePositionAction': 'manage_store_settings',
  'staff/actions.ts:issueAdminPinAction': 'manage_users',
  'staff/actions.ts:issuePinAction': 'enrol_staff',
  'staff/actions.ts:renamePersonAction': 'enrol_staff',
  'staff/actions.ts:setGovernmentIdsAction': 'enrol_staff',
  'staff/actions.ts:setPositionsAction': 'enrol_staff',
  'staff/actions.ts:setStaffPhotoAction': 'enrol_staff',
  'staff/actions.ts:removeStaffPhotoAction': 'enrol_staff',
  'staff/actions.ts:setStaffSignatureAction': 'enrol_staff',
  'staff/actions.ts:removeStaffSignatureAction': 'enrol_staff',
  'staff/actions.ts:endEmploymentAction': 'enrol_staff',

  'money-transfers/actions.ts:voidMoneyTransferAction': 'transfer_funds',
  'opening-balances/actions.ts:removeOpeningFigureAction': 'run_cutover',
  'opening-balances/actions.ts:postOpeningBalancesAction': 'run_cutover',
  'copy-from-store/actions.ts:copyFromStoreAction': ['manage_store_settings', 'set_menu_price'],

  // PR 5 — Final sweep: Commissary Orders, Customers, Trade Orders & Inventory
  'commissary/orders/actions.ts:createOrderAction': 'place_branch_order',
  'commissary/orders/[id]/actions.ts:postMessageAction': 'post_order_message',
  'commissary/orders/[id]/actions.ts:submitOrderAction': 'place_branch_order',
  'commissary/orders/[id]/actions.ts:acceptOrderAction': 'fulfil_branch_order',
  'commissary/orders/[id]/actions.ts:dispatchOrderAction': 'dispatch_branch_order',

  'customers/actions.ts:createCustomerAction': ['create_customer', 'manage_chart_of_accounts'],
  'daily-review/vendors/actions.ts:reviewAddedVendorAction': 'approve_supplier',
  'customers/actions.ts:reconcileCustomerAction': 'manage_chart_of_accounts',

  'trade/orders/actions.ts:setBirInvoiceNoAction': 'approve_buyer',

  'inventory/counts/actions.ts:openCountSessionAction': 'open_count_session',
  'inventory/counts/actions.ts:saveCountBoxAction': 'record_stock_movement',
  'inventory/counts/actions.ts:previewCountSaveAction': 'commit_count',
  'inventory/counts/actions.ts:saveAllCountAction': 'commit_count',
  'inventory/counts/actions.ts:cancelCountAction': 'commit_count',

  'inventory/deliveries/actions.ts:createDeliveryAction': 'receive_delivery',
  'inventory/deliveries/actions.ts:addBillAction': 'record_supplier_invoice',
  'inventory/deliveries/actions.ts:voidDeliveryAction': 'void_supplier_invoice',
  'inventory/deliveries/actions.ts:receiveDeliveryAction': 'receive_delivery',
  'inventory/deliveries/waiting-actions.ts:supplierOwesAction': 'commit_count',
  'inventory/deliveries/waiting-actions.ts:missingAction': 'commit_count',
  'inventory/deliveries/waiting-actions.ts:wrongEntryAction': 'commit_count',
  'inventory/deliveries/waiting-actions.ts:ignoreDifferenceAction': 'commit_count',

  'inventory/locations/actions.ts:createLocationAction': 'manage_locations',

  'inventory/low-stock/actions.ts:setThresholdAction': 'set_item_threshold',

  'inventory/production/actions.ts:saveProductionDraftAction': 'record_stock_movement',

  'inventory/returns/actions.ts:recordReturnAction': 'record_supplier_return',
  'inventory/returns/actions.ts:refundCreditAction': 'apply_supplier_credit',

  'inventory/transfers/actions.ts:createTransferAction': 'transfer_stock',

  'inventory/usage/actions.ts:postUsageAction': 'post_usage',

} as const satisfies Readonly<Record<string, ActionRequirement>>;

export type ActionKey = keyof typeof ACTION_CAPABILITY;
