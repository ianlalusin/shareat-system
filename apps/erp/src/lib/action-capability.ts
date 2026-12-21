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
  'ap/actions.ts:createSupplierAction': 'approve_supplier',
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
} as const satisfies Readonly<Record<string, ActionRequirement>>;

export type ActionKey = keyof typeof ACTION_CAPABILITY;
