/**
 * T-732 R1b S3 - what each field of a v1 ERP supplier payment (`stores/{s}/suppliers/{sid}/payments/{pid}`, mirrored into the collection group `paymentsIndex`) becomes in v2.
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 3 - supplier_payment", field table).
 *
 * PURE: no imports. Same rule as v1-expense-fields.ts: a field NOT in the table refuses the record ("unknown v1 field <name>"). Names are cited to docs/tasks/130-accounts-payable.md:116-120
 * (`payment.actions.ts`), 03-business-logic.md:40,267 and 13-capabilities-financial.md:73-74; rows marked TO CONFIRM are the planner's best reading, the only lines the S0 census may rename.
 */
export type PaymentDisposition = 'own' | 'check' | 'kept';

export interface PaymentFieldRule {
  readonly disposition: PaymentDisposition;
  readonly note: string;
  /** check only: the replay kind that owns the fact. */
  readonly by?: string;
}

const own = (note: string): PaymentFieldRule => ({ disposition: 'own', note });
const kept = (note: string): PaymentFieldRule => ({ disposition: 'kept', note });
const check = (by: string, note: string): PaymentFieldRule => ({ disposition: 'check', note, by });

const WHO = 'who recorded / changed it in v1, and when: kept as text in the replay audit row; `created_by` is the replay actor (T-725 rule 3)';

export const V1_PAYMENT_FIELDS: Readonly<Record<string, PaymentFieldRule>> = {
  id: kept('the document id; the replay keys on the v1 path and derives the v2 payment id from it'),
  paymentId: kept('the document id (TO CONFIRM)'),
  storeId: kept('the v1 store id; mapped through the store link'),
  supplierId: own('the supplier (the path names it too); unlinked refuses'),
  supplierName: kept('the supplier name as text'),
  dayKey: own('business_date (the indexed field of paymentsIndex)'),
  amount: own('amount = the TOTAL handed over (allocated + unallocated)'),
  allocations: own('allocations[{ apId = an expense id, amountApplied }] through the replayed expense links'),
  unallocated: own('the part not allocated; v2 derives amount - allocated and the two must agree (TO CONFIRM name)'),
  unallocatedAmount: own('the part not allocated; v2 derives amount - allocated and the two must agree (TO CONFIRM name)'),
  accountId: own('moneyAccountId via the money_account link; the cashier till / office safe when absent or "office"'),
  accountName: kept('the account name as text'),
  method: kept('how v1 labelled the funding (cash / online); v2 reads the account itself'),
  cashRequestId: own('cashRequestId (R2); not replayed yet waits'),
  paymentSource: own('where the money left: cashier = the till, office = the office cash, online = the linked account'),
  paymentMethodCode: own('cash or e_wallet: only confirms paymentSource'),
  accountLabel: kept('the account name as text'),
  allocatedAmount: kept('must equal the sum of the allocations'),
  appliedAt: kept(WHO),
  appliedBy: kept(WHO),
  paymentDate: kept('the same day as dayKey, as a time'),
  isVoided: kept('v1 void flag: refused "voided in v1"'),
  reference: own('referenceNo (TO CONFIRM name)'),
  referenceNo: own('referenceNo (TO CONFIRM name)'),
  note: own('notes (TO CONFIRM name)'),
  notes: own('notes (TO CONFIRM name)'),
  status: own('voided is refused "voided in v1"'),
  voided: kept('v1 void flag: refused "voided in v1"'),
  deleted: kept('v1 soft delete: refused "voided in v1"'),
  isDeleted: kept('v1 soft delete: refused "voided in v1"'),
  voidedAt: kept(WHO),
  voidedBy: kept(WHO),
  voidedByUid: kept(WHO),
  voidReason: kept('the v1 void reason'),
  mirrorId: check('ar_collection', 'the branch->commissary mirror document `bpay_<pid>` (R1c)'),
  mirrorPaymentId: check('ar_collection', 'the branch->commissary mirror document `bpay_<pid>` (R1c)'),
  counterpartyStoreId: check('ar_collection', 'the commissary side of a mirrored payment (R1c)'),
  createdAt: kept(WHO),
  createdBy: kept(WHO),
  createdByUid: kept(WHO),
  updatedAt: kept(WHO),
  updatedBy: kept(WHO),
  updatedByUid: kept(WHO),
  localActorId: kept(WHO),
  localActorName: kept(WHO),
  staffName: kept(WHO),
};

/** A field of one `allocations[]` row. */
export const V1_PAYMENT_ALLOCATION_FIELDS: readonly string[] = ['id', 'apId', 'expenseId', 'amountApplied', 'amount', 'supplierId', 'receiptId', 'reference', 'note'];

function empty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0 || !Number.isFinite(v);
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'boolean') return v === false;
  if (Array.isArray(v)) return v.every(empty);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(empty);
  return false;
}

export interface PaymentVerdict {
  readonly status: string;
  readonly voided: boolean;
  readonly voidReason: string | null;
  readonly unknown: readonly string[];
  readonly checks: Readonly<Record<string, unknown>>;
  readonly kept: Readonly<Record<string, unknown>>;
}

/** Sorts a v1 payment's fields into the verdict. Pure. Only fields with a value are judged. */
export function classifyPayment(doc: Readonly<Record<string, unknown>>): PaymentVerdict {
  const unknown: string[] = [];
  const checks: Record<string, unknown> = {};
  const kept: Record<string, unknown> = {};
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (empty(value)) continue;
    const rule = Object.hasOwn(V1_PAYMENT_FIELDS, field) ? V1_PAYMENT_FIELDS[field] : undefined;
    if (!rule) {
      unknown.push(field);
      continue;
    }
    if (rule.disposition === 'check') checks[field] = value;
    else if (rule.disposition === 'kept') kept[field] = value;
  }
  const allocations = doc['allocations'];
  if (Array.isArray(allocations)) {
    for (const a of allocations) {
      if (!a || typeof a !== 'object') continue;
      for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
        if (!empty(v) && !V1_PAYMENT_ALLOCATION_FIELDS.includes(k) && !unknown.includes(`allocations.${k}`)) unknown.push(`allocations.${k}`);
      }
    }
  }
  const status = typeof doc['status'] === 'string' ? (doc['status'] as string) : '';
  const voided = status === 'voided' || doc['isVoided'] === true || doc['voided'] === true || doc['deleted'] === true || doc['isDeleted'] === true;
  const reason = doc['voidReason'];
  return { status, voided, voidReason: typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null, unknown, checks, kept };
}
