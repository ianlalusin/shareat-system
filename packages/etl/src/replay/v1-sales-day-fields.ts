/**
 * T-725 R0 - what each field of a v1 ERP `stores/{id}/salesDays/{date}` document becomes in v2.
 * docs/tasks/725-replay-harness.md ("the point is to find gaps").
 *
 * PURE: no imports. This file lives in packages/etl because it names the v1 wire fields exactly as they are on the wire, several of which
 * `docs/GLOSSARY.md` bans from v2 code (tests/unit/glossary-trap-names.test.ts exempts packages/etl for this reason). The domain reads it by relative path,
 * as dual-run does, because `@shareat/etl` depends on `@shareat/domain`.
 *
 * Every field the live v1 ERP holds (756 documents, 14 Dec 2026) is listed. A field that is not listed refuses the day ("unknown field"), so a new v1 field
 * can never be dropped by accident. A field with NO value (null, 0, '', [], an object of empty things) is never a problem: nothing is lost by not carrying it.
 *
 * Dispositions:
 *   mapped   - becomes a v2 sales-day figure, tender or channel row, through the POS day-feed import (`importSalesDay`) and the T-707 platform pull.
 *   derived  - v1 computed it from other fields, or it is a v1 artefact (always null, a duplicate of the total); v2 derives or does not need it.
 *   audit    - provenance (who, when, which v1 state). v2 keeps it in the audit row the replay writes with the day, not in a sales-day column.
 *   no_home  - v1 holds a real value and v2's sales day has no place for it yet. The day is REFUSED with the field named (that is the harness doing its job).
 *              `later` names the replay kind that will give it a home (R1 = the money kinds), or is empty when v2 has no home planned.
 */

export type FieldDisposition = 'mapped' | 'derived' | 'audit' | 'no_home';

export interface FieldRule {
  readonly disposition: FieldDisposition;
  /** One plain line: where it goes, or why it is not carried. */
  readonly note: string;
  /** no_home only: the replay kind that will carry it. */
  readonly later?: string;
}

const m = (note: string): FieldRule => ({ disposition: 'mapped', note });
const d = (note: string): FieldRule => ({ disposition: 'derived', note });
const a = (note: string): FieldRule => ({ disposition: 'audit', note });
const n = (note: string, later = ''): FieldRule => ({ disposition: 'no_home', note, ...(later ? { later } : {}) });

const ALWAYS_NULL = 'a v1 artefact, always null in the live data (T-707 ignores it)';
const REMIT = 'remittance of the day: v2 keeps it on the remittance documents, not on the sales day';
const SHORT = 'a cash shortage charged to staff: v2 keeps it on the staff-charge documents, not on the sales day';
const LATER_REMIT = 'R1 cash_remittance';
const LATER_SHORT = 'R1 staff_charge';

/** Every top-level field of the v1 salesDay document, by name. */
export const V1_SALES_DAY_FIELDS: Readonly<Record<string, FieldRule>> = {
  // -- identity ---------------------------------------------------------------------------------------------------------------------------------------
  id: d('the document id is the date; the replay keys on the v1 path'),
  storeId: d('the v1 store id; mapped to the v2 store through the store link'),
  dayKey: d('a second copy of the date'),
  salesDate: d('a second copy of the date'),
  salesDateMs: d('a second copy of the date, as milliseconds'),
  status: a('the v1 status is kept in the replay audit row; the v2 day lands open (verify and remit state are R1)'),

  // -- revenue figures: the POS day-feed import writes them --------------------------------------------------------------------------------------------
  totalSales: m('total_sales (also the v1 amount the match compares)'),
  dineInSales: d('in the v1 ERP this is the sum of the remitted channels, never the unlimited-package sales (GLOSSARY); v2 takes the unli / a la carte split from the POS feed'),
  takeOutSales: d('a residual in v1 (GLOSSARY); v2 states a la carte sales from the POS feed'),
  deliverySales: d('on a v1 day document it only repeats the total (GLOSSARY)'),
  totalSessions: d('a POS count; v2 reads it from the stored POS feed, not from a sales-day column'),
  seniorDiscount: m('senior_discount'),
  pwdDiscount: m('pwd_discount'),
  otherDiscount: m('other_discount'),
  comps: m('comps'),
  totalDiscounts: d('the sum of the discounts'),

  // -- tender side ---------------------------------------------------------------------------------------------------------------------------------------
  cashPayments: m('cash_collected'),
  eWalletPayments: m('online_collected'),
  creditSales: m('credit_sales'),
  creditCardPayments: d('always 0 in v1: card tenders are captured through the online accounts (GLOSSARY)'),
  otherPayments: n('other payment methods: v2 has no other-tender column on the sales day'),
  otherPaymentSales: n('other payment methods: v2 has no other-tender column on the sales day'),
  otherPaymentBreakdown: n('other payment methods: v2 has no other-tender rows on the sales day'),
  onlineBreakdown: m('the per-wallet tender rows'),
  posOnlineByAccount: d('the POS half of onlineBreakdown (null in the live data)'),
  addOnOnlineByAccount: d('the typed half of onlineBreakdown (null in the live data)'),
  channelCash: d('cash per remitted channel (null in the live data)'),
  expectedOnlineBreakdown: d('onlineBreakdown less deductions plus additions: v2 computes the expected remittance itself'),

  // -- channels -----------------------------------------------------------------------------------------------------------------------------------------
  salesChannelBreakdown: m('the sales-day channel rows (remitted channel from the POS feed, Grab and Foodpanda from the T-707 pull)'),
  noSalesChannelIds: m('the "no sales" mark on a platform channel (T-707)'),
  remittedSalesChannelBreakdown: d('the remitted part of salesChannelBreakdown'),
  foodpandaSales: d(ALWAYS_NULL),
  grabSales: d(ALWAYS_NULL),
  otherSales: d(ALWAYS_NULL),
  posSourced: m('pos_sourced'),
  posSourcedAt: m('pos_sourced_at'),
  branchSalesByOrder: n('branch sales mirrored from commissary orders: v2 books branch sales through the commissary documents', 'R3 branch_orders'),

  // -- remittance ---------------------------------------------------------------------------------------------------------------------------------------
  actualRemittanceCash: n(REMIT, LATER_REMIT),
  actualRemittanceOnline: n(REMIT, LATER_REMIT),
  actualOnlineBreakdown: n(REMIT, LATER_REMIT),
  remittanceRefNo: n(REMIT, LATER_REMIT),
  remittanceDiscrepancyCash: n(REMIT, LATER_REMIT),
  remittanceDiscrepancyOnline: n(REMIT, LATER_REMIT),
  remittedAt: n(REMIT, LATER_REMIT),
  remittedByUid: n(REMIT, LATER_REMIT),
  cashDestAccountId: n(REMIT, LATER_REMIT),
  cashDestAccountLabel: n(REMIT, LATER_REMIT),
  onlineDestAccountId: n(REMIT, LATER_REMIT),
  onlineDestAccountLabel: n(REMIT, LATER_REMIT),
  computedRemittanceCash: d('what v1 expected to be remitted; v2 computes the expected remittance itself'),
  computedRemittanceOnline: d('what v1 expected to be remitted; v2 computes the expected remittance itself'),
  coverageEvents: n('sales-day cash used in place to fund a cash request: v2 has no such link on the sales day', LATER_REMIT),
  coveredCash: n('sales-day cash used in place to fund a cash request: v2 has no such link on the sales day', LATER_REMIT),
  coveredOnline: n('reserved in v1 for a later slice', LATER_REMIT),
  less: n('till deductions (expenses, advances, remittance) kept on the v1 day: v2 keeps each on its own document', LATER_REMIT),
  plus: n('till additions (collections, opening budget, vendor refunds) kept on the v1 day: v2 keeps each on its own document', LATER_REMIT),
  summary: d('the cashier remittance, online remittance and service-charge total v1 computed from the day'),
  expectedCash: n('the v1 till expectation: v2 computes it from the till documents', LATER_REMIT),
  actualCash: n('the v1 till count: v2 keeps it on the till count document', LATER_REMIT),
  openingBudget: n('the v1 till float: v2 keeps it on the till documents', LATER_REMIT),

  // -- shortage charges ------------------------------------------------------------------------------------------------------------------------------------
  shortageChargeStatus: n(SHORT, LATER_SHORT),
  shortageChargedToStaffId: n(SHORT, LATER_SHORT),
  shortageChargedToStaffName: n(SHORT, LATER_SHORT),
  shortageChargeAmount: n(SHORT, LATER_SHORT),
  shortageChargedAt: n(SHORT, LATER_SHORT),
  shortageChargedByUid: n(SHORT, LATER_SHORT),
  shortageCharges: n(SHORT, LATER_SHORT),
  shortageChargeVoidReason: n(SHORT, LATER_SHORT),
  shortageChargeVoidedAt: n(SHORT, LATER_SHORT),
  shortageChargeVoidedByUid: n(SHORT, LATER_SHORT),

  // -- notes, adjustments, flags, VAT: nothing in v2's sales day holds them yet ---------------------------------------------------------------------------
  reportNotes: n("the reporter's note: v2's sales day has no note field"),
  notes: n("the reporter's note: v2's sales day has no note field"),
  hasAdjustments: n('an admin correction made after verify: v2 corrects through sales-day corrections, not replayed yet', 'R1 sales_day_correction'),
  adjustmentCount: n('an admin correction made after verify: v2 corrects through sales-day corrections, not replayed yet', 'R1 sales_day_correction'),
  lastAdjustedAt: n('an admin correction made after verify: v2 corrects through sales-day corrections, not replayed yet', 'R1 sales_day_correction'),
  lastAdjustmentReason: n('an admin correction made after verify: v2 corrects through sales-day corrections, not replayed yet', 'R1 sales_day_correction'),
  preAdjustmentSnapshot: n('the figures before an admin correction: v2 corrects through sales-day corrections, not replayed yet', 'R1 sales_day_correction'),
  flaggedAt: n('a verifier flag on the day: v2 has no flag on the sales day'),
  flaggedByUid: n('a verifier flag on the day: v2 has no flag on the sales day'),
  flagReason: n('a verifier flag on the day: v2 has no flag on the sales day'),
  vatableSales: n('a VAT breakdown typed on the day: v2 derives VAT from the POS feed'),
  vatExemptSales: n('a VAT breakdown typed on the day: v2 derives VAT from the POS feed'),
  zeroRatedSales: n('a VAT breakdown typed on the day: v2 derives VAT from the POS feed'),
  outputVatAmount: n('a VAT breakdown typed on the day: v2 derives VAT from the POS feed'),

  // -- provenance (who and when): kept as text in the replay audit row ---------------------------------------------------------------------------------------
  signoff: a('the four sign-off names, as text'),
  submittedAt: a('when v1 submitted the day'),
  submittedByUid: a('who submitted in v1'),
  submittedByName: a('who submitted in v1, as text'),
  verifiedAt: a('when v1 verified the day'),
  verifiedByUid: a('who verified in v1'),
  reconciledAt: a('when v1 reconciled the day'),
  reconciledByUid: a('who reconciled in v1'),
  openedAt: a('when v1 opened the day'),
  openedByUid: a('who opened the day in v1'),
  openedByLocalUserId: a('the shared-device user who opened the day in v1'),
  openedByRole: a('the role of whoever opened the day in v1'),
  closedAt: a('v1 close stamp (null in the live data)'),
  closedByUid: a('v1 close user (null in the live data)'),
  createdAt: a('v1 creation stamp'),
  createdByUid: a('who created the day in v1'),
  updatedAt: a('v1 last-update stamp'),
  // voidedAt / voidedByUid / voidReason are read by `classifySalesDay` itself: a voided v1 day is refused before any field is judged.
  voidedAt: a('read by the replay: a voided v1 day is refused as voided'),
  voidedByUid: a('read by the replay: a voided v1 day is refused as voided'),
  voidReason: a('read by the replay: a voided v1 day is refused as voided'),
};

/**
 * Keys v1 wrote with a dot inside the NAME (`branchSalesByOrder.<orderId>`, `salesChannelBreakdown.branch_sales`): Firestore dotted-path artefacts that the
 * live data holds as stray top-level fields. They carry the same no-home content as their parent.
 */
const DOTTED_PARENT = new Set(['branchSalesByOrder', 'salesChannelBreakdown']);

/** True when the value carries nothing: null, undefined, 0, '', false, an empty array, or an object whose values are all empty. Never throws. */
export function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0 || !Number.isFinite(v);
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'boolean') return v === false;
  if (Array.isArray(v)) return v.every(isEmptyValue);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(isEmptyValue);
  return false;
}

/** The rule for a top-level field name, or undefined when v1 holds a field this table does not know. */
export function ruleFor(field: string): FieldRule | undefined {
  const direct = V1_SALES_DAY_FIELDS[field];
  if (direct) return direct;
  const dot = field.indexOf('.');
  if (dot > 0) {
    const parent = field.slice(0, dot);
    if (DOTTED_PARENT.has(parent)) {
      const base = V1_SALES_DAY_FIELDS[parent];
      // A dotted channel key under salesChannelBreakdown (e.g. branch_sales) is a channel the replay cannot place: it has no home.
      return parent === 'salesChannelBreakdown' ? n('a stray dotted channel key under salesChannelBreakdown: a channel total v1 typed that no v2 channel holds') : base;
    }
  }
  return undefined;
}

export interface SalesDayVerdict {
  /** The v1 status as stored (`remitted`, `verified`, `voided`...), or '' when absent. */
  readonly status: string;
  /** True when the v1 day is voided: the replay refuses it as such before judging fields. */
  readonly voided: boolean;
  readonly voidReason: string | null;
  /** Fields v1 holds with a value that this table does not know at all. */
  readonly unknown: readonly string[];
  /** Fields with a value and no v2 home, in field order. */
  readonly noHome: readonly { readonly field: string; readonly note: string; readonly later: string }[];
  /** The provenance fields that carry a value, to be written into the replay audit row. */
  readonly audit: Readonly<Record<string, unknown>>;
}

/** Sorts a document's fields into the verdict. Pure. Only fields with a value are judged. */
export function classifySalesDay(doc: Readonly<Record<string, unknown>>): SalesDayVerdict {
  const unknown: string[] = [];
  const noHome: { field: string; note: string; later: string }[] = [];
  const audit: Record<string, unknown> = {};
  const status = typeof doc['status'] === 'string' ? (doc['status'] as string) : '';
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (isEmptyValue(value)) continue;
    const rule = ruleFor(field);
    if (!rule) {
      unknown.push(field);
      continue;
    }
    if (rule.disposition === 'no_home') noHome.push({ field, note: rule.note, later: rule.later ?? '' });
    else if (rule.disposition === 'audit') audit[field] = value;
  }
  const voidReason = typeof doc['voidReason'] === 'string' && doc['voidReason'].trim() !== '' ? (doc['voidReason'] as string) : null;
  return { status, voided: status === 'voided', voidReason, unknown, noHome, audit };
}

/** The fields a refusal names, plain: `no v2 home for remittanceRefNo, less, plus`. Groups by the replay kind that will carry them. */
export function noHomeSentence(verdict: SalesDayVerdict): string {
  const names = verdict.noHome.map((x) => x.field);
  const later = [...new Set(verdict.noHome.map((x) => x.later).filter((x) => x !== ''))];
  return `no v2 home for ${names.join(', ')}${later.length > 0 ? ` (planned: ${later.join('; ')})` : ''}`;
}
