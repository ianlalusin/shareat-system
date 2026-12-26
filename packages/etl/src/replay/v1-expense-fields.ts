/**
 * T-732 R1b S2 - what each field of a v1 ERP `stores/{id}/expenses/{id}` document (`ExpenseV2Plain`) becomes in v2.
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 2 - expense", field table).
 *
 * PURE: no imports. Same rule as v1-receipt-fields.ts: a field NOT in the table refuses the record ("unknown v1 field <name>"), so a new v1 field is never silently dropped.
 * Names are cited to packages/etl/src/convert.ts (`ExpenseDoc`, a copy of what v1 holds), scripts/lib/v1-expense-export.ts and docs/discovery/01-data-model.md; rows marked TO CONFIRM are
 * the planner's best reading and are the only lines the S0 census may rename.
 *
 * Classes (T-726 four-class rule): own = v2 stores it, the kind lands it · check = another v2 kind owns the fact, saved in `v1_checks` · kept = no v2 column, stays in the replay record.
 */
export type ExpenseDisposition = 'own' | 'check' | 'kept';

export interface ExpenseFieldRule {
  readonly disposition: ExpenseDisposition;
  readonly note: string;
  /** check only: the replay kind that owns the fact. */
  readonly by?: string;
}

const own = (note: string): ExpenseFieldRule => ({ disposition: 'own', note });
const kept = (note: string): ExpenseFieldRule => ({ disposition: 'kept', note });
const check = (by: string, note: string): ExpenseFieldRule => ({ disposition: 'check', note, by });

const OWED = 'v2 reads what is owed from its own ledger';
const VAT = 'VAT sits on the invoice in v2';
const WHO = 'who recorded / changed it in v1, and when: kept as text in the replay audit row; `created_by` is the replay actor (T-725 rule 3)';

export const V1_EXPENSE_FIELDS: Readonly<Record<string, ExpenseFieldRule>> = {
  id: kept('the document id; the replay keys on the v1 path'),
  storeId: kept('the v1 store id; mapped to the v2 store through the store link'),
  dayKey: own('business_date - but v2 takes it from the invoice date; a different dayKey refuses'),
  totalAmount: own('total_amount = the sum of the payments, computed by v2; a v1 total that differs from its payments refuses'),
  payments: own('expense_payments (method, amount, money account / cash request / person); other and ar_collection are retired methods'),
  supplierId: own('the supplier; must equal the invoice supplier. A channel-settlement expense holds an AR customer id here'),
  supplierName: kept('the supplier name as text'),
  receiptId: own('supplier_invoice_id through the replayed invoice link; absent refuses "no supplier invoice" and is listed on the Gaps tab'),
  expenseEntryGroup: own('the category group (COGS/OPEX/CAPEX/PERSONAL); OTHERS has no v2 group and refuses'),
  category: own('category_id by exact name; no match refuses'),
  subCategory: kept('no v2 column on the expense'),
  expenseEntryId: kept('the v1 chart entry id'),
  particulars: own('particulars (required)'),
  assetId: check('asset', 'CAPEX: v2 capitalises at approval itself; v1 asset id saved for the later asset kind to match (TO CONFIRM)'),
  deliveryId: check('delivery', 'v2 links a delivery to an expense itself when the delivery kind lands (R3)'),
  ownerId: own('PERSONAL spending: v2 needs an owner; none linked today, so it lands as a draft (TO CONFIRM)'),
  cashRequestIds: own('the cash requests the spend drew on (R2): not replayed yet = waits'),
  cashRequestId: own('legacy singular cash request id (R2)'),
  channelSettlementId: check('channel_settlement', 'a channel-settlement expense belongs to that kind (R1c) (TO CONFIRM)'),
  settlementId: check('channel_settlement', 'a channel-settlement expense belongs to that kind (R1c) (TO CONFIRM)'),
  receiptPhotoUrl: kept('pre-T-130 per-expense photo; v2 keeps the proof on the invoice'),
  receiptPhotoPath: kept('pre-T-130 per-expense photo; v2 keeps the proof on the invoice'),
  recurring: kept('system flag on recurring expenses (TO CONFIRM)'),
  recurringExpenseId: kept('the recurring job record that made it (TO CONFIRM)'),
  isSystem: kept('system-made flag (TO CONFIRM)'),
  source: kept('how v1 made it (TO CONFIRM)'),
  status: own('posted lands (posted if its invoice is verified, else a draft); voided is refused "voided in v1"'),
  deleted: kept('v1 soft delete: refused "voided in v1"'),
  isDeleted: kept('v1 soft delete: refused "voided in v1"'),
  voidedAt: kept(WHO),
  voidedBy: kept(WHO),
  voidedByUid: kept(WHO),
  voidReason: kept('the v1 void reason'),
  createdAt: kept(WHO),
  createdBy: kept(WHO),
  createdByUid: kept(WHO),
  updatedAt: kept(WHO),
  updatedBy: kept(WHO),
  updatedByUid: kept(WHO),
  localActorId: kept(WHO),
  localActorName: kept(WHO),
  staffName: kept(WHO),
  localActorPosition: kept(WHO),
  apStatus: kept(OWED),
  creditAmount: kept(OWED),
  paidAmount: kept(OWED),
  outstandingAmount: kept(OWED),
  paidAt: kept(OWED),
  createdVia: kept('which v1 flow made it'),
  platform: kept('the delivery platform of a channel fee'),
  projectionState: kept('v1 bookkeeping'),
  refundOf: kept('the reference a channel refund returns'),
  budgetId: kept('the v1 budget'),
  sourceId: kept('the v1 record that made it'),
  sourceType: kept('the v1 record that made it'),
  sourcePeriod: kept('the v1 record that made it'),
  vatType: kept(VAT),
  vatRate: kept(VAT),
  vatAmount: kept(VAT),
  vatExclusiveAmount: kept(VAT),
};

/** A payment-level field of a v1 expense `payments[]` row (convert.ts `ExpensePaymentSplit`). */
export const V1_EXPENSE_PAYMENT_FIELDS: readonly string[] = ['method', 'amount', 'accountId', 'cashRequestId', 'cashRequestIds', 'otherType', 'staffId', 'staffName', 'accountName', 'account', 'reference', 'referenceNo', 'note'];

/** The v1 methods v2 still has. `other` and `ar_collection` are retired (bible row 277, migration 0182). */
export const LIVE_METHODS: readonly string[] = ['cash', 'online', 'credit', 'reimbursable'];

/** The three kinds of v1 `other` row that v1 wrote ITSELF (row 277: depreciation 297, amortization 23, disposal 2). v2's own jobs re-make them. */
export function systemOtherKind(otherType: unknown): 'depreciation' | 'amortization' | 'disposal' | null {
  if (typeof otherType !== 'string') return null;
  const t = otherType.trim().toLowerCase();
  if (t.startsWith('depreciation')) return 'depreciation';
  if (t.startsWith('amortization') || t.startsWith('amortisation')) return 'amortization';
  if (t.startsWith('disposal')) return 'disposal';
  return null;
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

export interface ExpenseVerdict {
  readonly status: string;
  readonly voided: boolean;
  readonly voidReason: string | null;
  /** Top-level fields v1 holds with a value that the table does not know at all, and unknown fields inside a payments[] row (`payments.<name>`). */
  readonly unknown: readonly string[];
  readonly checks: Readonly<Record<string, unknown>>;
  readonly kept: Readonly<Record<string, unknown>>;
}

/** Sorts a v1 expense's fields into the verdict. Pure. Only fields with a value are judged. */
export function classifyExpense(doc: Readonly<Record<string, unknown>>): ExpenseVerdict {
  const unknown: string[] = [];
  const checks: Record<string, unknown> = {};
  const kept: Record<string, unknown> = {};
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (empty(value)) continue;
    const rule = Object.hasOwn(V1_EXPENSE_FIELDS, field) ? V1_EXPENSE_FIELDS[field] : undefined;
    if (!rule) {
      unknown.push(field);
      continue;
    }
    if (rule.disposition === 'check') checks[field] = value;
    else if (rule.disposition === 'kept') kept[field] = value;
  }
  const payments = doc['payments'];
  if (Array.isArray(payments)) {
    for (const p of payments) {
      if (!p || typeof p !== 'object') continue;
      for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
        if (!empty(v) && !V1_EXPENSE_PAYMENT_FIELDS.includes(k) && !unknown.includes(`payments.${k}`)) unknown.push(`payments.${k}`);
      }
    }
  }
  const status = typeof doc['status'] === 'string' ? (doc['status'] as string) : '';
  const voided = status === 'voided' || doc['deleted'] === true || doc['isDeleted'] === true;
  const reason = doc['voidReason'];
  return { status, voided, voidReason: typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null, unknown, checks, kept };
}
