/** T-725 R0 - the registry of replay kinds. R1-R5 add one line each. */
import { expenseKind } from './expense';
import { remittanceKind } from './remittance';
import { salesDayKind } from './sales-day';
import { supplierInvoiceKind } from './supplier-invoice';
import { supplierPaymentKind } from './supplier-payment';
import type { ReplayKind } from './types';

export const REPLAY_KINDS: Readonly<Record<string, ReplayKind>> = {
  [salesDayKind.kind]: salesDayKind,
  [remittanceKind.kind]: remittanceKind,
  [supplierInvoiceKind.kind]: supplierInvoiceKind,
  [expenseKind.kind]: expenseKind,
  [supplierPaymentKind.kind]: supplierPaymentKind,
};

/** What a replay runs when no kind is chosen: sales days only. Remittances, supplier invoices and the other money kinds move money or post to the books, so they run only by an explicit choice (the ERP button never offers them until Ian approves). */
export const DEFAULT_REPLAY_KINDS: readonly string[] = [salesDayKind.kind];
