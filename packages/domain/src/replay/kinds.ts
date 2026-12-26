/** T-725 R0 - the registry of replay kinds. R1-R5 add one line each. */
import { cashRequestKind } from './cash-request';
import { cashTransferKind } from './cash-transfer';
import { expenseKind } from './expense';
import { advanceKind, advanceRepaymentKind } from './staff-advance';
import { remittanceKind } from './remittance';
import { salesDayKind } from './sales-day';
import { supplierInvoiceKind } from './supplier-invoice';
import { supplierPaymentKind } from './supplier-payment';
import { LOYALTY_KINDS } from './loyalty';
import type { AnyReplayKind } from './types';

/** Every kind the harness knows. A command runs only the kinds it is told to (DEFAULT_REPLAY_KINDS is just sales days): the loyalty kinds (T-734 S5, org-wide) run by explicit choice. */
export const REPLAY_KINDS: Readonly<Record<string, AnyReplayKind>> = {
  [salesDayKind.kind]: salesDayKind,
  [remittanceKind.kind]: remittanceKind,
  [supplierInvoiceKind.kind]: supplierInvoiceKind,
  [cashRequestKind.kind]: cashRequestKind,
  [expenseKind.kind]: expenseKind,
  [supplierPaymentKind.kind]: supplierPaymentKind,
  [advanceKind.kind]: advanceKind,
  [advanceRepaymentKind.kind]: advanceRepaymentKind,
  [cashTransferKind.kind]: cashTransferKind,
  ...LOYALTY_KINDS,
};

/** What a replay runs when no kind is chosen: sales days only. Remittances, supplier invoices and the other money kinds move money or post to the books, so they run only by an explicit choice (the ERP button never offers them until Ian approves). */
export const DEFAULT_REPLAY_KINDS: readonly string[] = [salesDayKind.kind];
