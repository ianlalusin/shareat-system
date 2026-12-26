/**
 * T-732 R1b S1 - what each field of a v1 ERP `stores/{id}/receipts/{id}` document (`ReceiptPlain`: a SUPPLIER INVOICE, never a sales receipt - docs/GLOSSARY.md) becomes in v2.
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 1 - supplier_invoice", field table).
 *
 * PURE: no imports, like v1-sales-day-fields.ts (it names v1 wire fields exactly as they are on the wire).
 *
 * ⚠️ TO CONFIRM by S0 census: the v1 repo was NOT readable when this table was written. A name is listed here only where a discovery doc, an earlier spec that read v1, or v1 code already
 * copied into this repo evidences it (cited per row); the rows marked TO CONFIRM are the planner's best reading and are the ONLY lines the S0 census may need to rename. They sit in this ONE
 * table so closing them is a one-file change. A field NOT in the table refuses the record ("unknown v1 field <name>"), so a wrong guess is loud, never a silent drop.
 *
 * Classes (T-726 four-class rule):  own = v2 stores it, the kind lands it · check = another v2 kind owns the fact, saved in `v1_checks` · kept = no v2 column, stays in the replay record.
 * A field with NO value (null, 0, '', [], an object of empties) is never a problem.
 */
export type ReceiptDisposition = 'own' | 'check' | 'kept' | 'dropped';

export interface ReceiptFieldRule {
  readonly disposition: ReceiptDisposition;
  readonly note: string;
  /** check only: the replay kind that owns the fact. */
  readonly by?: string;
}

const own = (note: string): ReceiptFieldRule => ({ disposition: 'own', note });
const kept = (note: string): ReceiptFieldRule => ({ disposition: 'kept', note });
const check = (by: string, note: string): ReceiptFieldRule => ({ disposition: 'check', note, by });

/** Known, and never stored anywhere: not kept, not checked (a URL that carries a download token, v1's machine reading of the photo). */
const dropped = (note: string): ReceiptFieldRule => ({ disposition: 'dropped', note });
const WHO = 'who made / verified it in v1, and when: kept as text in the replay audit row; `created_by` is the replay actor (T-725 rule 3)';

/** The v1 fields that can carry the proof photo (the name is TO CONFIRM by S0 census; v2 task 130:268 calls it `receipt_photo_url`, "relocated" from v1's `expenses.receiptPhotoUrl`). The first one with a value is the photo. */
export const V1_RECEIPT_PHOTO_FIELDS: readonly string[] = ['proofPath', 'receiptPhotoUrl', 'receiptPhotoPath', 'receiptPhoto', 'photoUrl', 'photoPath']; // TO CONFIRM by S0 census

/** Every top-level field of the v1 receipt document, by name. */
export const V1_RECEIPT_FIELDS: Readonly<Record<string, ReceiptFieldRule>> = {
  // -- identity (docs/tasks/130-accounts-payable.md:48-49) ------------------------------------------------------------------------------------------------
  id: kept('the document id; the replay keys on the v1 path'),
  storeId: kept('the v1 store id; mapped to the v2 store through the store link'),
  supplierId: own('supplier_invoices.supplier_id through the v1 master link (entity supplier); unlinked = refused'),
  supplierName: kept('the supplier name as text (TO CONFIRM by S0 census); only used in the refusal sentence'),
  receiptNo: own('invoice_no (nullable); a duplicate is only a WARNING saved on the link'),
  receiptDate: own('invoice_date; also forces every linked expense business date (receipt-date authority)'),
  totalAmount: own('total_amount (> 0)'),
  dueDate: own('due_date (TO CONFIRM by S0 census: the v1 field name); absent = the supplier terms, as recordInvoice already does'),
  deliveryFee: own('delivery_fee (TO CONFIRM by S0 census: v1 has none known)'),
  otherFees: own('other_fees (TO CONFIRM by S0 census: v1 has none known)'),
  notes: own('notes (TO CONFIRM by S0 census)'),
  isOfficialReceipt: own('is_official_receipt (TO CONFIRM by S0 census: v1 may not have it); absent = the supplier default'),

  // -- VAT (docs/tasks/130: VAT is real and active on v1's receipt) ---------------------------------------------------------------------------------------
  vatType: own('vat_type'),
  vatAmount: own('vat_amount'),
  vatExclusiveAmount: kept('v2 derives it (total minus VAT) and refuses a contradicting figure, so the replay never passes it'),
  vatRate: kept('v2 stores no VAT rate and refuses one that is sent (ap/index.ts: "A VAT rate isn\'t recorded on a bill")'),

  // -- state (docs/discovery/01-data-model.md:201; bible row 170) -----------------------------------------------------------------------------------------
  status: own('pending lands pending; verified lands PENDING too (no replay self-verify path: open question 1) with the v1 status saved in v1_checks; voided is refused "voided in v1"'),
  rejectionReason: kept('written only by the void path (bible row 170)'),
  voidReason: kept('the v1 void reason (TO CONFIRM by S0 census)'),
  recordingStatus: check('expense', 'v1 caches it; v2 stores none (docs/tasks/130 "not stored")'),
  recordedAmount: check('expense', 'compared with the sum of the replayed non-voided expenses on the invoice'),
  unrecordedAmount: check('expense', 'v1 cache; derived from recordedAmount'),

  // -- the proof photo (docs/tasks/130:74,172,268) --------------------------------------------------------------------------------------------------------
  ...Object.fromEntries(V1_RECEIPT_PHOTO_FIELDS.map((f) => [f, own('the proof photo: copied through the upload broker into supplier_invoices.receipt_file_id (never the v1 URL)')])),

  proofUrl: dropped('the same photo as proofPath, with a download token'),
  aiCheck: dropped("v1's machine reading of the photo"),
  proofHash: kept('the v1 hash of the photo'),
  supplierNameSnapshot: kept('the supplier name as text, as v1 held it at the time; used in the refusal sentence'),
  expenseCount: kept('a v1 count of the expenses on the invoice'),
  salaryAdvanceCount: kept('a v1 count of the salary advances on the invoice'),
  localActorId: kept(WHO),
  localActorName: kept(WHO),
  localActorPosition: kept(WHO),
  submittedAt: kept(WHO),
  submittedByUid: kept(WHO),
  reviewedAt: kept(WHO),
  reviewedByUid: kept(WHO),

  // -- provenance: who and when (TO CONFIRM by S0 census) -------------------------------------------------------------------------------------------------
  createdBy: kept(WHO),
  createdByUid: kept(WHO),
  createdByName: kept(WHO),
  createdAt: kept(WHO),
  updatedAt: kept(WHO),
  updatedBy: kept(WHO),
  updatedByUid: kept(WHO),
  verifiedBy: kept(WHO),
  verifiedByUid: kept(WHO),
  verifiedByName: kept(WHO),
  verifiedAt: kept(WHO),
  voidedAt: kept(WHO),
  voidedBy: kept(WHO),
  voidedByUid: kept(WHO),
};

/** True when the value carries nothing: null, undefined, 0, '', false, an empty array, or an object whose values are all empty. */
function empty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0 || !Number.isFinite(v);
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'boolean') return v === false;
  if (Array.isArray(v)) return v.every(empty);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(empty);
  return false;
}

export interface ReceiptVerdict {
  /** The v1 status as stored (`pending`, `verified`, `voided`...), or '' when absent. */
  readonly status: string;
  readonly voided: boolean;
  readonly voidReason: string | null;
  /** Fields v1 holds with a value that the table does not know at all. */
  readonly unknown: readonly string[];
  /** CHECKED-BY fields with a value: field -> the v1 value, saved in the link's `v1_checks`. */
  readonly checks: Readonly<Record<string, unknown>>;
  /** KEPT fields with a value: provenance for the audit row. */
  readonly kept: Readonly<Record<string, unknown>>;
  /** The v1 photo reference (a path or URL), or null. */
  readonly photoRef: string | null;
  /** Plain sentences for a receipt the replay must refuse though every field is known (two photo fields; a VAT amount with no VAT type). */
  readonly problems: readonly string[];
}

/** Sorts a v1 receipt's fields into the verdict. Pure. Only fields with a value are judged. */
export function classifyReceipt(doc: Readonly<Record<string, unknown>>): ReceiptVerdict {
  const unknown: string[] = [];
  const checks: Record<string, unknown> = {};
  const kept: Record<string, unknown> = {};
  let photoRef: string | null = null;
  const photoFields: string[] = [];
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (empty(value)) continue;
    const rule = Object.hasOwn(V1_RECEIPT_FIELDS, field) ? V1_RECEIPT_FIELDS[field] : undefined;
    if (!rule) {
      unknown.push(field);
      continue;
    }
    if (rule.disposition === 'check') checks[field] = value;
    else if (rule.disposition === 'kept') kept[field] = value;
    else if (V1_RECEIPT_PHOTO_FIELDS.includes(field) && typeof value === 'string') photoFields.push(field);
  }
  // The first field of the list with a value is the photo, so proofPath wins.
  for (const field of V1_RECEIPT_PHOTO_FIELDS) {
    if (photoRef === null && photoFields.includes(field)) photoRef = (doc[field] as string).trim();
  }
  const problems: string[] = [];
  if (photoFields.length > 1) problems.push(`two photo fields (${photoFields.join(', ')}): the replay will not pick one silently`);
  if (!empty(doc['vatAmount']) && empty(doc['vatType'])) problems.push('a VAT amount with no VAT type: v2 cannot say what the VAT was');
  const status = typeof doc['status'] === 'string' ? (doc['status'] as string) : '';
  const reason = (['voidReason', 'rejectionReason'] as const).map((f) => doc[f]).find((v) => typeof v === 'string' && v.trim() !== '');
  return { status, voided: status === 'voided', voidReason: typeof reason === 'string' ? reason.trim() : null, unknown, checks, kept, photoRef, problems };
}
