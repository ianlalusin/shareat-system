/**
 * Permanent guard for Action Capability Gates (`apps/erp/src/lib/action-capability.ts`).
 *
 * Guarantees:
 *  1. `ActionGate` renders children only when allowed (disappears completely when false — no placeholder).
 *  2. Every PIN-verified destructive action (`PIN_VERIFIED_ACTIONS`) really calls `verifyAdminApproval` in its body (comments stripped).
 *  3. Every PR 1, PR 2, PR 3, PR 4 & PR 5 page wraps each non-PIN action control in its capability guard (stops the `verifyFacts`-checked-elsewhere bug).
 *  4. `canAct` uses non-logging `can()` and fails closed on unknown keys.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ACTION_CAPABILITY } from '../../apps/erp/src/lib/action-capability';
import { ActionGate } from '../../apps/erp/src/components/ActionGate';

const ROOT = join(import.meta.dirname, '..', '..', 'apps', 'erp', 'src');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const PIN_VERIFIED_ACTIONS = ['ap/actions.ts:voidInvoiceAction', 'ap/actions.ts:voidPaymentAction', 'expenses/actions.ts:voidExpenseAction',
  'fixed-assets/actions.ts:disposeAssetAction', 'liabilities/actions.ts:reverseAction', 'loans/actions.ts:reverseEntryAction', 'prepaid/actions.ts:reverseMonthAction', 'prepaid/actions.ts:writeOffAction', 'statutory-discounts/actions.ts:voidStatutoryDiscountAction', 'wastage/actions.ts:reverseAutoChargeAction',
  'attendance/[dayId]/actions.ts:voidDayAction', 'payroll/actions.ts:voidPayRunAction', 'payroll/separations/actions.ts:postSeparationAction', 'payroll/separations/actions.ts:voidSeparationAction', 'payroll/statutory-payments/actions.ts:voidStatutoryPaymentAction', 'payroll/thirteenth-month/actions.ts:void13thMonthRunAction', 'remittance/actions.ts:reverseRemittanceAction', 'staff/actions.ts:endEmploymentAction', 'money-transfers/actions.ts:voidMoneyTransferAction', 'opening-balances/actions.ts:removeOpeningFigureAction', 'opening-balances/actions.ts:postOpeningBalancesAction', 'copy-from-store/actions.ts:copyFromStoreAction',
  'inventory/usage/actions.ts:voidUsageAction', 'inventory/production/actions.ts:voidProductionAction', 'inventory/transfers/actions.ts:voidTransferAction', 'inventory/returns/actions.ts:voidReturnAction', 'trade/orders/actions.ts:voidOrderAction'] as const;

// Map keys that name a branch of one Server Action (the owners SettleForm options), not an exported function.
const VIRTUAL_KEYS = new Set(['owners/actions.ts:settleCash', 'owners/actions.ts:settleApprove']);

function fnBody(key: string): string {
  const [relFile, fnName] = key.split(':');
  const src = read(`app/${relFile}`);
  const fnStart = src.indexOf(`export async function ${fnName}(`);
  if (fnStart < 0) throw new Error(`missing ${key}`);
  const nextFn = src.indexOf('\nexport ', fnStart + 10);
  return src.slice(fnStart, nextFn === -1 ? src.length : nextFn);
}

describe('ActionGate', () => {
  it('renders children when allowed and completely nothing when denied', () => {
    expect(renderToStaticMarkup(h(ActionGate, { allowed: true, children: h('button', null, 'Verify') }))).toBe('<button>Verify</button>');
    expect(renderToStaticMarkup(h(ActionGate, { allowed: false, children: h('button', null, 'Verify') }))).toBe('');
  });
});

describe('ACTION_CAPABILITY invariants', () => {
  it('every PIN-verified destructive action actually verifies admin approval on the server', () => {
    expect(PIN_VERIFIED_ACTIONS).toHaveLength(27);
    for (const key of PIN_VERIFIED_ACTIONS) {
      const body = fnBody(key).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
      expect(body, `${key} must call verifyAdminApproval`).toContain('verifyAdminApproval(');
    }
  });

  it('pins the capability each destructive / multi-capability control is shown for', () => {
    expect(ACTION_CAPABILITY['ap/actions.ts:verifyInvoiceAction']).toBe('verify_supplier_invoice');
    expect(ACTION_CAPABILITY['ap/actions.ts:recordInvoiceExpenseAction']).toEqual({ allOf: ['create_expense', 'approve_expense'] });
    expect(ACTION_CAPABILITY['cash-requests/actions.ts:decideAction']).toBe('approve_expense');
    expect(ACTION_CAPABILITY['ap/actions.ts:voidInvoiceAction']).toBe('void_supplier_invoice');
    expect(ACTION_CAPABILITY['ap/actions.ts:voidPaymentAction']).toBe('record_ap_payment');
    expect(ACTION_CAPABILITY['expenses/actions.ts:voidExpenseAction']).toBe('void_expense');
    expect(ACTION_CAPABILITY['fixed-assets/actions.ts:disposeAssetAction']).toBe('manage_fixed_assets');
    expect(ACTION_CAPABILITY['liabilities/actions.ts:reverseAction']).toBe('approve_expense');
    expect(ACTION_CAPABILITY['loans/actions.ts:reverseEntryAction']).toBe('record_ap_payment');
    expect(ACTION_CAPABILITY['prepaid/actions.ts:reverseMonthAction']).toBe('run_amortisation');
    expect(ACTION_CAPABILITY['prepaid/actions.ts:writeOffAction']).toBe('manage_prepaid_items');
    expect(ACTION_CAPABILITY['statutory-discounts/actions.ts:voidStatutoryDiscountAction']).toBe('void_statutory_discount');
    expect(ACTION_CAPABILITY['owners/actions.ts:settleCash']).toBe('transfer_funds');
    expect(ACTION_CAPABILITY['owners/actions.ts:settleApprove']).toBe('approve_expense');
    for (const dead of ['channel-settlements/actions.ts:setPayoutDestinationAction', 'channel-settlements/actions.ts:voidSettlementAction', 'loans/actions.ts:updateLoanRepaymentAmountAction']) expect(ACTION_CAPABILITY, dead).not.toHaveProperty(dead);
  });

  it('pins the pre-PIN capability each PIN control is shown for (PR 4)', () => {
    const want: Record<string, unknown> = {
      'attendance/[dayId]/actions.ts:voidDayAction': 'manage_attendance',
      'payroll/actions.ts:voidPayRunAction': 'run_payroll',
      'payroll/separations/actions.ts:postSeparationAction': 'run_payroll',
      'payroll/separations/actions.ts:voidSeparationAction': 'run_payroll',
      'payroll/statutory-payments/actions.ts:voidStatutoryPaymentAction': 'remit_statutory',
      'payroll/thirteenth-month/actions.ts:void13thMonthRunAction': 'run_payroll',
      'remittance/actions.ts:reverseRemittanceAction': 'accept_remittance',
      'staff/actions.ts:endEmploymentAction': 'enrol_staff',
      'money-transfers/actions.ts:voidMoneyTransferAction': 'transfer_funds',
      'opening-balances/actions.ts:removeOpeningFigureAction': 'run_cutover',
      'opening-balances/actions.ts:postOpeningBalancesAction': 'run_cutover',
      'settings/attendance/actions.ts:updateAttendanceConfigAction': 'manage_store_settings',
    };
    for (const [k, v] of Object.entries(want)) expect(ACTION_CAPABILITY[k as keyof typeof ACTION_CAPABILITY], k).toBe(v);
    expect(ACTION_CAPABILITY['copy-from-store/actions.ts:copyFromStoreAction']).toEqual(['manage_store_settings', 'set_menu_price']);
  });

  it('every map key names an existing exported function in its actions file', () => {
    for (const key of Object.keys(ACTION_CAPABILITY).filter((k) => !VIRTUAL_KEYS.has(k))) expect(() => fnBody(key), key).not.toThrow();
  });

  it('canAct helper uses non-logging can() and never calls authorize()', () => {
    const src = read('lib/action-access.ts').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    expect(src).toContain('can(tx, actor,');
    expect(src).not.toMatch(/\bauthorize\(/);
    expect(src).toContain('if (req === undefined) return false;');
  });
});

describe('PR 1 pages gate every non-PIN action control', () => {
  const PINNED: { page: string; mustContain: string[] }[] = [
    { page: 'app/ap/page.tsx', mustContain: ["actionsAllowed(actor, ['ap/actions.ts:recordInvoiceAction'], storeId)", "<ActionGate allowed={may['ap/actions.ts:recordInvoiceAction']}>"] },
    { page: 'app/ap/invoices/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'ap/actions.ts:setInvoiceLinesAction', invoice.storeId)", "canAct(tx, actor, 'ap/actions.ts:verifyInvoiceAction', invoice.storeId)", '{invoice.status === \'pending\' && may.editLines && (', "{invoice.status !== 'voided' && may.voidInvoice && (", '<ActionGate allowed={invoice.status === \'pending\' && may.verify}>'] },
    { page: 'app/ap/suppliers/page.tsx', mustContain: ["actionsAllowed(actor, ['ap/actions.ts:createSupplierAction'])", "<ActionGate allowed={may['ap/actions.ts:createSupplierAction']}>"] },
    { page: 'app/ap/suppliers/[id]/page.tsx', mustContain: ["'ap/actions.ts:editSupplierAction'", "'ap/actions.ts:recordPaymentAction'", "<ActionGate allowed={may['ap/actions.ts:editSupplierAction']}>", "{openItems.length > 0 && may['ap/actions.ts:recordPaymentAction'] && ("] },
    { page: 'app/expenses/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'expenses/actions.ts:approveExpenseAction', expense.storeId)", "editCapabilityFor(expense, actor)", "canAct(tx, actor, 'expenses/actions.ts:voidExpenseAction', expense.storeId)", '{isPosted && mayVoid && (', '<ActionGate allowed={may.editOrDelete}>', '<ActionGate allowed={may.approve}>', '{isDraft && may.editOrDelete && ('] },
    { page: 'app/cash-requests/page.tsx', mustContain: ["actionsAllowed(actor, ['cash-requests/actions.ts:createRequestAction'], storeId)", "actions={may['cash-requests/actions.ts:createRequestAction'] ?", '</FormModal> : undefined'] },
    { page: 'app/cash-requests/[id]/page.tsx', mustContain: ["'cash-requests/actions.ts:decideAction'", "'cash-requests/actions.ts:cancelAction'", "req.status === 'requested' && may['cash-requests/actions.ts:decideAction']", "req.status === 'approved' && may['cash-requests/actions.ts:releaseAction']", "req.status === 'released' && may['cash-requests/actions.ts:settleAction']", "(req.status === 'requested' || req.status === 'approved') && may['cash-requests/actions.ts:cancelAction']"] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});

describe('every *Action a pinned page imports is gated or explicitly allow-listed', () => {
  const ALLOW: Record<string, Record<string, string>> = {
    'app/ap/invoices/[id]/page.tsx': {
      recordInvoiceExpensesBatchAction: 'gated by canBatch (create_expense + approve_expense probed at the store)',
      voidPaymentAction: 'gated per payment by canVoid (record_ap_payment at the payment store + transfer_funds at the account store)',
    },
    'app/ap/suppliers/[id]/page.tsx': {
      autoAllocatePaymentAction: 'previewAction inside the Record payment modal, already gated by recordPaymentAction (same record_ap_payment)',
    },
  };
  const PAGES = ['app/ap/page.tsx', 'app/ap/invoices/[id]/page.tsx', 'app/ap/suppliers/page.tsx', 'app/ap/suppliers/[id]/page.tsx', 'app/expenses/[id]/page.tsx', 'app/cash-requests/page.tsx', 'app/cash-requests/[id]/page.tsx'];
  for (const page of PAGES) {
    it(page, () => {
      const src = read(page);
      const names = new Set<string>();
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']*actions)'/g)) {
        for (const n of m[1]!.split(',').map((x) => x.trim()).filter((x) => /Action$/.test(x))) names.add(n);
      }
      expect(names.size).toBeGreaterThan(0);
      for (const n of names) {
        if (ALLOW[page]?.[n]) continue;
        const gated = Object.keys(ACTION_CAPABILITY).some((k) => k.endsWith(`:${n}`) && src.includes(`'${k}'`));
        // Draft edit/delete are gated through the domain's window-aware editCapabilityFor, not the map.
        const viaEdit = (n === 'updateDraftAction' || n === 'deleteDraftAction') && src.includes('editCapabilityFor(expense, actor)');
        expect(gated || viaEdit, `${page}: ${n} is neither gated nor allow-listed`).toBe(true);
      }
    });
  }
});

describe('PR 2 pages gate every non-PIN action control', () => {
  const PINNED: { page: string; mustContain: string[] }[] = [
    { page: 'app/findings/page.tsx', mustContain: ["canAct(tx, actor, 'findings/actions.ts:closePeriodAction')", "canAct(tx, actor, 'findings/actions.ts:createMissingClosedPeriodAction')", "canAct(tx, actor, 'findings/actions.ts:bookMissedMonthAction')", "canAct(tx, actor, 'findings/actions.ts:acknowledgeFindingAction', sid || undefined)", '<ActionGate allowed={Boolean(readiness?.ready) && canClosePeriod}>', '<ActionGate allowed={canAcknowledge(f.storeId)}>'] },
    { page: 'app/fixed-assets/page.tsx', mustContain: ["'fixed-assets/actions.ts:createAssetAction'", "'fixed-assets/actions.ts:runDepreciationAction'", "actions={may['fixed-assets/actions.ts:createAssetAction'] ? (", ') : undefined}', "<ActionGate allowed={may['fixed-assets/actions.ts:runDepreciationAction']}>"] },
    { page: 'app/fixed-assets/[id]/page.tsx', mustContain: ["'fixed-assets/actions.ts:disposeAssetAction'], asset.storeId)", "may['fixed-assets/actions.ts:disposeAssetAction']", "<ActionGate allowed={isActive && may['fixed-assets/actions.ts:saveAssetAction']}>"] },
    { page: 'app/liabilities/page.tsx', mustContain: ["actionsAllowed(actor, ['liabilities/actions.ts:createLiabilityAction'], storeId)", "<ActionGate allowed={!storeId || may['liabilities/actions.ts:createLiabilityAction']}>"] },
    { page: 'app/liabilities/[id]/page.tsx', mustContain: ["'liabilities/actions.ts:chargeAction'", "'liabilities/actions.ts:payAction'", "'liabilities/actions.ts:retireAction'", "allowed={may['liabilities/actions.ts:reverseAction']}", "<ActionGate allowed={may['liabilities/actions.ts:chargeAction']}>", "<ActionGate allowed={may['liabilities/actions.ts:payAction']}>", "<ActionGate allowed={owing <= 0 && !liability.retiredAt && may['liabilities/actions.ts:retireAction']}>"] },
    { page: 'app/loans/page.tsx', mustContain: ["actionsAllowed(actor, ['loans/actions.ts:createLoanAction'])", "actions={may['loans/actions.ts:createLoanAction'] ? (", ') : undefined}'] },
    { page: 'app/loans/[id]/page.tsx', mustContain: ["'loans/actions.ts:recordPaymentAction'", "'loans/actions.ts:disburseLoanAction'", "may['loans/actions.ts:reverseEntryAction']", "<ActionGate allowed={owes && accounts.length > 0 && may['loans/actions.ts:recordPaymentAction']}>", "<ActionGate allowed={compare(undrawn, ZERO) > 0 && accounts.length > 0 && may['loans/actions.ts:disburseLoanAction']}>"] },
    { page: 'app/money-accounts/page.tsx', mustContain: ["'money-accounts/actions.ts:createMoneyAccountAction'", "'money-accounts/actions.ts:renameMoneyAccountAction'", "'money-accounts/actions.ts:retireMoneyAccountAction'", "actions={may['money-accounts/actions.ts:createMoneyAccountAction'] ? addAccountAction : undefined}", "<ActionGate allowed={a.isActive && a.isFoundation && may['money-accounts/actions.ts:renameMoneyAccountAction']}>", "<ActionGate allowed={a.isActive && !a.isFoundation && may['money-accounts/actions.ts:retireMoneyAccountAction']}>"] },
    { page: 'app/owners/page.tsx', mustContain: ["actionsAllowed(actor, ['owners/actions.ts:createOwnerAction'], storeId)", "actions={!storeId || may['owners/actions.ts:createOwnerAction'] ? (", ') : undefined}'] },
    { page: 'app/owners/[id]/page.tsx', mustContain: ["'owners/actions.ts:settleAction'", "'owners/actions.ts:drawingAction'", "'owners/actions.ts:contributionAction'", "'owners/actions.ts:closeMonthAction'", "<ActionGate allowed={owes && may['owners/actions.ts:settleAction']}>", "<ActionGate allowed={may['owners/actions.ts:drawingAction']}>", "<ActionGate allowed={may['owners/actions.ts:contributionAction']}>", "<ActionGate allowed={may['owners/actions.ts:closeMonthAction']}>", "canCash={may['owners/actions.ts:settleCash']}", "canApprove={may['owners/actions.ts:settleApprove']}"] },
    { page: 'app/prepaid/page.tsx', mustContain: ["actionsAllowed(actor, ['prepaid/actions.ts:createPrepaidItemAction'])", "actions={may['prepaid/actions.ts:createPrepaidItemAction'] ? (", ') : undefined}'] },
    { page: 'app/prepaid/[id]/page.tsx', mustContain: ["'prepaid/actions.ts:confirmTermAction'", "'prepaid/actions.ts:amortiseAction'", "may['prepaid/actions.ts:reverseMonthAction']", "may['prepaid/actions.ts:writeOffAction']", "<ActionGate allowed={may['prepaid/actions.ts:confirmTermAction']}>", "<ActionGate allowed={active && may['prepaid/actions.ts:amortiseAction']}>"] },
    { page: 'app/service-charge/page.tsx', mustContain: ["actionsAllowed(actor, ['service-charge/actions.ts:distributeAction'], storeId)", "<ActionGate allowed={hasFloat && may['service-charge/actions.ts:distributeAction']}>"] },
    { page: 'app/statutory-discounts/page.tsx', mustContain: ["actionsAllowed(actor, ['statutory-discounts/actions.ts:recordStatutoryDiscountAction'], storeId)", "actions={!storeId || may['statutory-discounts/actions.ts:recordStatutoryDiscountAction'] ? (", ') : undefined}', '!mayVoidAt.has(r.storeId) ? null'] },
    { page: 'app/till/page.tsx', mustContain: ["'till/actions.ts:openShiftAction'", "'till/actions.ts:recordCountAction'", "'till/actions.ts:closeShiftAction'", "'till/actions.ts:chargeShortageAction'", "<ActionGate allowed={may['till/actions.ts:openShiftAction']}>", '<ActionGate allowed={Boolean(nextMoment) && canRecordCount}>', '<ActionGate allowed={closeCounts.length > 0 && canCloseShift}>', '<ActionGate allowed={canChargeShortage}>'] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});

describe('PR 3 pages gate every non-PIN action control', () => {
  const PINNED: { page: string; mustContain: string[] }[] = [
    { page: 'app/commissary/catalogue/page.tsx', mustContain: ["canAct(tx, actor, 'commissary/catalogue/actions.ts:upsertOfferingAction', commissaryStoreId)", "canAct(tx, actor, 'commissary/catalogue/actions.ts:upsertMapAction', branchStoreId)", "canAct(tx, actor, 'commissary/catalogue/actions.ts:upsertLinkAction', commissaryStoreId)", "canAct(tx, actor, 'commissary/catalogue/actions.ts:removeMapAction', branchStoreId)", '<ActionGate allowed={allowedFirst.size > 0}>', '<ActionGate allowed={may.manageLinks}>', '<ActionGate allowed={Boolean(branchStoreId && mapSection) && may.manageMap}>', '<ActionGate allowed={may.removeMap}>'] },
    { page: 'app/commissary/discrepancies/page.tsx', mustContain: ["canAct(tx, actor, 'commissary/discrepancies/actions.ts:resolveDiscrepancyAction', storeId)", "can(tx, actor, 'charge_staff_for_discrepancy', { storeId })", "<ActionGate allowed={row.status !== 'resolved' && canResolve}>", '{canChargeStaff && <option value="charge">', '<ActionGate allowed={canResolve}>', '{canChargeStaff && ('] },
    { page: 'app/wastage/page.tsx', mustContain: ["canAct(tx, actor, 'wastage/actions.ts:recordOrderWastageAction', storeId)", 'canRecord ? <FormModal'] },
    { page: 'app/wastage/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'wastage/actions.ts:resolveOrderWastageAction', row.storeId)", "can(tx, actor, 'charge_staff_for_wastage', { storeId: row.storeId })", "<ActionGate allowed={row.status !== 'resolved' && canResolve}>", '{canChargeStaff && <option value="charged">', '{canChargeStaff && (', "canAct(tx, actor, 'wastage/actions.ts:reverseAutoChargeAction', row.storeId)", 'row.autoCharged && canReverseCharge && ('] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});

describe('PR 3 catalogue gate counts', () => {
  const src = read('app/commissary/catalogue/page.tsx');
  const count = (needle: string) => src.split(needle).length - 1;
  it('+ Offer item and the offering row action are each gated by manageOfferings (2 sites); link and remove use their own keys', () => {
    expect(count('<ActionGate allowed={may.manageOfferings}>')).toBe(2);
    expect(count('<ActionGate allowed={may.manageLinks}>')).toBe(1);
    expect(count('<ActionGate allowed={may.removeMap}>')).toBe(1);
  });
});

describe('PR 4 pages gate every non-PIN action control', () => {
  const PINNED: { page: string; mustContain: string[] }[] = [
    { page: 'app/attendance/lane/page.tsx', mustContain: ["'attendance/lane/actions.ts:discardEventAction', 'attendance/lane/actions.ts:retryEventAction'", '<ActionGate allowed={canDiscard}>', '{row.retryable && canRetry ? ('] },
    { page: 'app/attendance/terminals/page.tsx', mustContain: ["'attendance/terminals/actions.ts:provisionTerminalAction'", "'attendance/terminals/actions.ts:mintTerminalTokenAction'", "'attendance/terminals/actions.ts:revokeTerminalAction'", "<ActionGate allowed={may['attendance/terminals/actions.ts:provisionTerminalAction']}>", "<ActionGate allowed={may['attendance/terminals/actions.ts:mintTerminalTokenAction']}>", "<ActionGate allowed={may['attendance/terminals/actions.ts:revokeTerminalAction']}>"] },
    { page: 'app/payroll/page.tsx', mustContain: ["'payroll/actions.ts:setPayRateAction', 'payroll/actions.ts:voidPayRunAction'", "run.status === 'posted' && may['payroll/actions.ts:voidPayRunAction']", "<ActionGate allowed={may['payroll/actions.ts:setPayRateAction']}>"] },
    { page: 'app/remittance/page.tsx', mustContain: ["canAct(tx, actor, 'remittance/actions.ts:setCashPolicyAction', storeId)", '<ActionGate allowed={canSetCashPolicy}>', '{!canSetCashPolicy && <RecordSummary rows={cashPolicySummary(policy)} />}', "canAct(tx, actor, 'remittance/actions.ts:reverseRemittanceAction', storeId)", "r.status === 'posted' && canReverse"] },
    { page: 'app/settings/attendance/page.tsx', mustContain: ["canAct(tx, actor, 'settings/attendance/actions.ts:addLeaveTypeAction')", "canAct(tx, actor, 'settings/attendance/actions.ts:updateAttendanceConfigAction', storeId)", '!canEditPolicy ? (', '{canManageLeaveKinds && <option value="org">The whole business</option>}', '<ActionGate allowed={k.orgId !== null && canManageLeaveKinds}>', '<ActionGate allowed={canManageLeaveKinds}>'] },
    { page: 'app/staff/page.tsx', mustContain: ["canAct(tx, actor, 'staff/actions.ts:upsertStorePositionAction', storeId)", '<ActionGate allowed={canManagePositions}>'] },
    { page: 'app/staff/[employmentId]/page.tsx', mustContain: ["'staff/actions.ts:issuePinAction'", "'staff/actions.ts:issueAdminPinAction'", "const canPhoto = may['staff/actions.ts:setStaffPhotoAction'] && !detail.isSelf;", "const canSignature = may['staff/actions.ts:setStaffSignatureAction'] && !detail.isSelf;", "const canPin = may['staff/actions.ts:issuePinAction'] && (!roleOnly || ownManagerPin || mayAdminPin);", 'const editPositions = !isEnded && canPositions &&', 'const issuePinModal = isEnded || !canPin ? null :', '{isEnded || !canPhoto ? (', '{!isEnded && canSignature ? (', '<ActionGate allowed={!isEnded && canRemoveSignature && media.hasSignature}>', "may['staff/actions.ts:setGovernmentIdsAction']", "<ActionGate allowed={may['staff/actions.ts:endEmploymentAction']}>"] },
    { page: 'app/money-transfers/page.tsx', mustContain: ["canAct(tx, actor, 'money-transfers/actions.ts:voidMoneyTransferAction', sid)", "mayVoidAt.has(t.storeId)"] },
    { page: 'app/attendance/[dayId]/page.tsx', mustContain: ["'attendance/[dayId]/actions.ts:voidDayAction'", '<ActionGate allowed={canVoid}>'] },
    { page: 'app/payroll/separations/page.tsx', mustContain: ["may['payroll/separations/actions.ts:postSeparationAction']", "may['payroll/separations/actions.ts:voidSeparationAction']"] },
    { page: 'app/payroll/thirteenth-month/page.tsx', mustContain: ["may['payroll/thirteenth-month/actions.ts:void13thMonthRunAction']"] },
    { page: 'app/payroll/statutory-payments/[id]/page.tsx', mustContain: ["may['payroll/statutory-payments/actions.ts:voidStatutoryPaymentAction']"] },
    { page: 'app/opening-balances/balance-sheet/page.tsx', mustContain: ["<ActionGate allowed={may['opening-balances/actions.ts:removeOpeningFigureAction']}>", "<ActionGate allowed={may['opening-balances/actions.ts:postOpeningBalancesAction']}>"] },
    { page: 'app/staff/page.tsx', mustContain: ["canAct(tx, actor, 'staff/actions.ts:issueAdminPinAction')"] },
    { page: 'app/sales-days/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'sales-days/actions.ts:voidSalesDayAction', day.storeId)"] },
    { page: 'app/sales-days/new/page.tsx', mustContain: ["'sales-days/actions.ts:importSalesDayAction'", "'sales-days/actions.ts:createSalesDayAction'", "<ActionGate allowed={may['sales-days/actions.ts:importSalesDayAction']}>", "<ActionGate allowed={may['sales-days/actions.ts:createSalesDayAction']}>"] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});

describe('PR 5 pages gate every non-PIN action control', () => {
  const PINNED: { page: string; mustContain: string[] }[] = [
    { page: 'app/commissary/orders/page.tsx', mustContain: ["actionsAllowed(actor, ['commissary/orders/actions.ts:createOrderAction'], storeId)", '<ActionGate allowed={canPlaceOrder}>'] },
    { page: 'app/commissary/orders/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'commissary/orders/[id]/actions.ts:submitOrderAction', order.requestedByStoreId)", "canAct(tx, actor, 'commissary/orders/[id]/actions.ts:acceptOrderAction', order.storeId)", "canAct(tx, actor, 'commissary/orders/[id]/actions.ts:dispatchOrderAction', order.storeId)", "canAct(tx, actor, 'commissary/orders/[id]/actions.ts:postMessageAction'", '{draft && canBranchAct && (', '{stage === \'submitted\' && canCommissaryPack && (', '{stage === \'accepted\' && canCommissaryPack && (', '{stage === \'ready\' && canCommissaryDispatch && (', '<ActionGate allowed={(draft || stage === \'submitted\' || packing) && canWithdraw}>', '<ActionGate allowed={may.canPostMessage}>'] },
    { page: 'app/customers/page.tsx', mustContain: ["actionsAllowed(actor, ['customers/actions.ts:createCustomerAction', 'customers/actions.ts:reconcileCustomerAction'])", "<ActionGate allowed={may['customers/actions.ts:reconcileCustomerAction']}>", "actions={may['customers/actions.ts:createCustomerAction'] ? addCustomerModal : undefined}"] },
    { page: 'app/trade/orders/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'trade/orders/actions.ts:setBirInvoiceNoAction', order.storeId)", 'const canDispatch = (order.status === \'draft\' || order.status === \'confirmed\') && may.canDispatch;', 'const canReceive = order.status === \'dispatched\' && treatment !== \'inter_entity\' && may.canReceive;', '<ActionGate allowed={may.canSetBir}>'] },
    { page: 'app/inventory/counts/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/counts/actions.ts:openCountSessionAction'], storeId)", "locations.length > 0 && may['inventory/counts/actions.ts:openCountSessionAction'] ? ("] },
    { page: 'app/inventory/counts/[id]/page.tsx', mustContain: ["'inventory/counts/actions.ts:saveCountBoxAction'", "'inventory/counts/actions.ts:previewCountSaveAction'", "'inventory/counts/actions.ts:saveAllCountAction'", "'inventory/counts/actions.ts:cancelCountAction'", "may['inventory/counts/actions.ts:saveCountBoxAction']", "may['inventory/counts/actions.ts:previewCountSaveAction']", "may['inventory/counts/actions.ts:saveAllCountAction']", "may['inventory/counts/actions.ts:cancelCountAction']"] },
    { page: 'app/inventory/deliveries/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/deliveries/actions.ts:createDeliveryAction'], storeId)", "may['inventory/deliveries/actions.ts:createDeliveryAction'] ? ("] },
    { page: 'app/inventory/deliveries/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'inventory/deliveries/actions.ts:receiveDeliveryAction', doc.storeId)", "can(tx, actor, 'allow_over_receipt', { storeId: doc.storeId })", 'const canReceive = doc.status === \'draft\' && may.canReceiveDelivery;', '<ActionGate allowed={may.canOverReceipt}>'] },
    { page: 'app/inventory/locations/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/locations/actions.ts:createLocationAction'], storeId)", "locations.length > 0 && canManageLocations ? (", '<ActionGate allowed={canManageLocations}>'] },
    { page: 'app/inventory/low-stock/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/low-stock/actions.ts:setThresholdAction'], storeId)", '!canSetThreshold ? ('] },
    { page: 'app/inventory/production/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/production/actions.ts:saveProductionDraftAction'], storeId)", "locations.length > 0 && !cookNeedsRecipe && may['inventory/production/actions.ts:saveProductionDraftAction'] ? ("] },
    { page: 'app/inventory/production/[id]/page.tsx', mustContain: ["can(tx, actor, 'record_stock_movement', { storeId: record.storeId })", "can(tx, actor, 'post_production', { storeId: record.storeId, orgId: record.orgId })", "record.status === 'draft' && may.canRecord ? (", '{!record.confirmedAt && record.performedByPersonId !== actor.personId && may.canRecord && (', '{record.confirmedAt && may.canRecord && (', "<ActionGate allowed={record.status === 'draft' && may.canPost}>"] },
    { page: 'app/inventory/returns/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/returns/actions.ts:recordReturnAction', 'inventory/returns/actions.ts:refundCreditAction', 'inventory/returns/actions.ts:voidReturnAction'], storeId)", "<ActionGate allowed={may['inventory/returns/actions.ts:refundCreditAction']}>", "<ActionGate allowed={may['inventory/returns/actions.ts:recordReturnAction']}>"] },
    { page: 'app/inventory/transfers/page.tsx', mustContain: ["actionsAllowed(actor, ['inventory/transfers/actions.ts:createTransferAction', 'inventory/transfers/actions.ts:voidTransferAction'], storeId)", "locations.length >= 2 && canTransfer ? (", "canTransfer && t.status === 'draft'", "canTransfer && t.status === 'in_transit'"] },
    { page: 'app/inventory/usage/page.tsx', mustContain: ["can(tx, actor, 'record_stock_movement', { storeId })", "can(tx, actor, 'record_wastage', { storeId })", "locations.length > 0 && (canRecordUsage || canRecordWastage) ? (", 'canRecordUsage={canRecordUsage}', 'canRecordWastage={canRecordWastage}'] },
    { page: 'app/inventory/usage/[id]/page.tsx', mustContain: ["canAct(tx, actor, 'inventory/usage/actions.ts:postUsageAction', record.storeId)", "can(tx, actor, record.kind === 'wastage' ? 'record_wastage' : 'record_stock_movement', { storeId: record.storeId })", '<ActionGate allowed={canPost}>', '<ActionGate allowed={canDeleteDraft}>'] },
    { page: 'app/sales-days/[id]/page.tsx', mustContain: ["{day.status === 'open' && can.edit && ("] },
  ];

  for (const p of PINNED) {
    it(`${p.page} gates all non-PIN actions`, () => {
      const src = read(p.page);
      for (const s of p.mustContain) expect(src, `${p.page}: ${s}`).toContain(s);
    });
  }
});

describe('PR 5 audit fixes', () => {
  it('pins the pre-PIN capability each PR 5 PIN control is shown for', () => {
    const want: Record<string, unknown> = {
      'inventory/usage/actions.ts:voidUsageAction': 'void_usage_record',
      'inventory/production/actions.ts:voidProductionAction': 'void_production',
      'inventory/transfers/actions.ts:voidTransferAction': 'void_transfer',
      'inventory/returns/actions.ts:voidReturnAction': 'void_supplier_return',
      'trade/orders/actions.ts:voidOrderAction': ['approve_buyer', 'dispatch_branch_order'],
      'commissary/orders/[id]/actions.ts:dispatchOrderAction': 'dispatch_branch_order',
      'commissary/orders/[id]/actions.ts:acceptOrderAction': 'fulfil_branch_order',
      'commissary/orders/[id]/actions.ts:submitOrderAction': 'place_branch_order',
      'trade/orders/actions.ts:setBirInvoiceNoAction': 'approve_buyer',
    };
    for (const [k, v] of Object.entries(want)) expect(ACTION_CAPABILITY[k as keyof typeof ACTION_CAPABILITY], k).toEqual(v);
  });

  it('withdrawOrderAction is NOT in the map or the PIN list: its rule is two-store and the PIN applies only to a dispatched/received order', () => {
    expect(ACTION_CAPABILITY).not.toHaveProperty('commissary/orders/[id]/actions.ts:withdrawOrderAction');
    expect(PIN_VERIFIED_ACTIONS as readonly string[]).not.toContain('commissary/orders/[id]/actions.ts:withdrawOrderAction');
    const body = fnBody('commissary/orders/[id]/actions.ts:withdrawOrderAction').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    expect(body.replace(/\s+/g, ' ')).toContain('if (needsPin(target.status)) { approval = await verifyAdminApproval(');
    expect(body.split('verifyAdminApproval(')).toHaveLength(2);
  });

  it('commissary order page: Void dispatch needs dispatch_branch_order; Withdraw follows what the action allows; receiving is the branch side as before', () => {
    const src = read('app/commissary/orders/[id]/page.tsx');
    expect(src).toContain("const receiving = stage === 'dispatched' && branchSide && may.canReceive;");
    expect(src).toContain("{stage === 'dispatched' && canCommissaryDispatch && !receiving && (");
    expect(src).toContain('const canCommissaryDispatch = commissarySide && may.canDispatch;');
    expect(src).toContain('(may.canPlaceAtOrderStore || may.canFulfil || may.canDispatch)');
    expect(src).not.toContain('canReceiveOrder');
  });

  it('usage and production voids read their own map capability, not one another', () => {
    expect(read('app/inventory/usage/[id]/page.tsx')).toContain("canAct(tx, actor, 'inventory/usage/actions.ts:voidUsageAction', record.storeId)");
    expect(read('app/inventory/production/[id]/page.tsx')).toContain("canAct(tx, actor, 'inventory/production/actions.ts:voidProductionAction', record.storeId)");
    expect(read('app/inventory/transfers/page.tsx')).toContain('items: canVoidTransfer ? [');
    expect(read('app/inventory/returns/page.tsx')).toContain("items: may['inventory/returns/actions.ts:voidReturnAction'] ? [");
    expect(read('app/trade/orders/[id]/page.tsx')).toContain("canAct(tx, actor, 'trade/orders/actions.ts:voidOrderAction', order.storeId)");
  });

  it('no PR 5 map entry is dead: every page-gating key is read by some page', () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(join(ROOT, d), { withFileTypes: true })) { const rel = d + '/' + e.name; if (e.isDirectory()) walk(rel); else if (/\.tsx?$/.test(e.name) && rel !== 'lib/action-capability.ts') files.push(rel); } };
    walk('app'); walk('components');
    const all = files.map(read).join(' ');
    const PRE_EXISTING = /^(ap|channel-settlements|commissary\/discrepancies|customers\/actions\.ts:(void|writeOff)|trade\/orders\/actions\.ts:postFranchise|trade\/returns|wastage|settings\/attendance|copy-from-store)/;
    for (const k of Object.keys(ACTION_CAPABILITY)) {
      if (PRE_EXISTING.test(k) || VIRTUAL_KEYS.has(k)) continue;
      expect(all.includes("'" + k + "'"), k + ' is in the map but no page reads it').toBe(true);
    }
  });
});
