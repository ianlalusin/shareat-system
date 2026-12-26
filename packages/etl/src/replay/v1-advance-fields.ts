/**
 * T-777 S7 - what each field of a v1 ERP salary advance record (`stores/{s}/salaryAdvances/{id}`) means to the replay. docs/tasks/777-wo-26-replay-salary-advances.md.
 *
 * PURE: no imports. Same rule as v1-payment-fields.ts: a field NOT in the table refuses the record ("unknown v1 field <name>").
 */
export type AdvanceDisposition = 'own' | 'kept';

export interface AdvanceFieldRule {
  readonly disposition: AdvanceDisposition;
  readonly note: string;
}

const own = (note: string): AdvanceFieldRule => ({ disposition: 'own', note });
const kept = (note: string): AdvanceFieldRule => ({ disposition: 'kept', note });
const WHO = 'who recorded / changed it in v1, and when: kept as text in the replay audit row';

export const V1_ADVANCE_FIELDS: Readonly<Record<string, AdvanceFieldRule>> = {
  id: kept('the document id; the replay keys on the v1 path'),
  storeId: kept('the v1 store id; mapped through the store link'),
  staffId: own('the person, through the person link'),
  staffName: kept('the name as text'),
  txType: own('salary_advance and charge = the advance kind, repayment = the repayment kind'),
  dayKey: own('the entry date'),
  txDate: kept('the same day as dayKey, as a time'),
  totalAmount: own('the amount'),
  payments: own('how the money moved: exactly one, none for a charge'),
  reason: own('the reason'),
  notes: own('the reason when there is none'),
  chargeCounterAccountId: own('a charge only: the income account (Staff charge recovery)'),
  cashRequestId: own('a cash request float: waits for the cash requests'),
  cashRequestIds: own('a cash request float: waits for the cash requests'),
  receiptId: kept('the v1 receipt a float advance was tagged to'),
  voided: kept('refused "voided in v1"'),
  voidedAt: kept(WHO),
  voidedByUid: kept(WHO),
  createdAt: kept(WHO),
  createdByUid: kept(WHO),
  updatedAt: kept(WHO),
  updatedByUid: kept(WHO),
  localActorId: kept(WHO),
  localActorName: kept(WHO),
  localActorPosition: kept(WHO),
};

/** A field of one `payments[]` row. */
export const V1_ADVANCE_PAYMENT_FIELDS: readonly string[] = ['method', 'amount', 'accountId', 'account', 'referenceNo', 'cashRequestId', 'otherType', 'notes'];

export interface AdvanceVerdict {
  readonly txType: string;
  readonly voided: boolean;
  readonly unknown: readonly string[];
  readonly kept: Readonly<Record<string, unknown>>;
  readonly paidFromFloat: boolean;
  /** The distinct cash requests the record or its payment names. */
  readonly cashRequestIds: readonly string[];
  /** The one payment's method and account, when there is one. */
  readonly method: string | null;
  readonly accountId: string | null;
  /** Why the record's shape cannot land, or null. */
  readonly problem: string | null;
}

function empty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0 || !Number.isFinite(v);
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'boolean') return v === false;
  if (Array.isArray(v)) return v.every(empty);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(empty);
  return false;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const centavos = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : Number.NaN);
const pesos = (c: number): string => `₱${(c / 100).toFixed(2)}`;

function shapeProblem(txType: string, totalAmount: unknown, payments: readonly Record<string, unknown>[]): string | null {
  if (txType !== 'salary_advance' && txType !== 'repayment' && txType !== 'charge') return `unknown v1 transaction type "${txType}"`;
  const total = centavos(totalAmount);
  if (!(total > 0)) return 'amount must be greater than zero';
  if (txType === 'charge') return payments.length === 0 ? null : 'a charge moves no money, but v1 holds a payment on it';
  if (payments.length === 0) return 'v1 holds no payment on it, so the replay cannot tell how the money moved';
  if (payments.length > 1) return `v1 holds ${payments.length} payments on it, and the replay lands exactly one`;
  const paid = centavos(payments[0]!['amount']);
  if (paid !== total) return `its payments add up to ${Number.isNaN(paid) ? 'no figure' : pesos(paid)} but the record says ${pesos(total)}`;
  return null;
}

/** Sorts a v1 record's fields into the verdict. Pure. Only fields with a value are judged. */
export function classifyAdvance(doc: Readonly<Record<string, unknown>>): AdvanceVerdict {
  const unknown: string[] = [];
  const keptFields: Record<string, unknown> = {};
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (empty(value)) continue;
    const rule = Object.hasOwn(V1_ADVANCE_FIELDS, field) ? V1_ADVANCE_FIELDS[field] : undefined;
    if (!rule) unknown.push(field);
    else if (rule.disposition === 'kept') keptFields[field] = value;
  }
  const raw = doc['payments'];
  const payments = (Array.isArray(raw) ? raw : []).map((p) => (p && typeof p === 'object' ? (p as Record<string, unknown>) : {}));
  for (const p of payments) {
    for (const [k, v] of Object.entries(p)) {
      if (!empty(v) && !V1_ADVANCE_PAYMENT_FIELDS.includes(k) && !unknown.includes(`payments.${k}`)) unknown.push(`payments.${k}`);
    }
  }
  const txType = text(doc['txType']) ?? '';
  const first = payments[0];
  return {
    txType,
    voided: doc['voided'] === true || !empty(doc['voidedAt']),
    unknown,
    kept: keptFields,
    cashRequestIds: [...new Set([doc['cashRequestId'], ...(Array.isArray(doc['cashRequestIds']) ? doc['cashRequestIds'] : []), ...payments.map((p) => p['cashRequestId'])].map(text).filter((x): x is string => x !== null))],
    paidFromFloat: !empty(doc['cashRequestId']) || !empty(doc['cashRequestIds']) || payments.some((p) => !empty(p['cashRequestId']) || text(p['accountId']) === 'staff'),
    method: text(first?.['method']),
    accountId: text(first?.['accountId']),
    problem: shapeProblem(txType, doc['totalAmount'], payments),
  };
}
