/**
 * Single declarative map of ERP Server Actions -> capability required to SHOW the action button/form.
 *
 * Mirrors `route-capability.ts`:
 * - Presentation ONLY: `authorize()` inside every domain service remains the real security gate.
 * - `'admin-pin'` means the control may stay visible to staff ONLY because the Server Action verifies
 *   an administrator PIN before performing any change (pinned by `tests/unit/action-capability-coverage.test.ts`).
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
  'ap/actions.ts:voidInvoiceAction': 'admin-pin',
  'ap/actions.ts:voidPaymentAction': 'admin-pin',
  'ap/actions.ts:createSupplierAction': 'approve_supplier',
  'ap/actions.ts:editSupplierAction': 'approve_supplier',
  'ap/actions.ts:recordPaymentAction': 'record_ap_payment',
  'ap/actions.ts:autoAllocatePaymentAction': 'record_ap_payment',
  'ap/actions.ts:recordInvoiceExpenseAction': { allOf: ['create_expense', 'approve_expense'] },

  'expenses/actions.ts:approveExpenseAction': 'approve_expense',
  'expenses/actions.ts:updateDraftAction': ['edit_own_expense', 'edit_any_expense'],
  'expenses/actions.ts:deleteDraftAction': ['edit_own_expense', 'edit_any_expense'],
  'expenses/actions.ts:voidExpenseAction': 'admin-pin',

  'cash-requests/actions.ts:createRequestAction': 'create_expense',
  'cash-requests/actions.ts:cancelAction': 'create_expense',
  'cash-requests/actions.ts:decideAction': 'approve_expense',
  'cash-requests/actions.ts:releaseAction': 'approve_expense',
  'cash-requests/actions.ts:settleAction': 'approve_expense',
} as const satisfies Readonly<Record<string, ActionRequirement>>;

export type ActionKey = keyof typeof ACTION_CAPABILITY;
