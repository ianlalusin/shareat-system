/**
 * T-725 R0 / T-726 R1a - what each field of a v1 ERP `stores/{id}/salesDays/{date}` document becomes in v2.
 * docs/tasks/726-replay-r1a-sales-day-complete.md ("The four classes"), which supersedes the refuse-everything rule of docs/tasks/725-replay-harness.md.
 *
 * PURE: no imports. This file lives in packages/etl because it names the v1 wire fields exactly as they are on the wire, several of which
 * `docs/GLOSSARY.md` bans from v2 code (tests/unit/glossary-trap-names.test.ts exempts packages/etl for this reason). The domain reads it by relative path,
 * as dual-run does, because `@shareat/etl` depends on `@shareat/domain`.
 *
 * Every field is in exactly ONE class. A field with NO value (null, 0, '', [], an object of empty things) is never a problem: nothing is lost by not carrying it.
 *   own     - the v2 sales day stores it (or derives it). The sales_day kind lands it; a mismatch with v2 is a refusal. (`mapped` and `derived` are both OWN.)
 *   check   - ANOTHER v2 record owns the fact (`by` names the replay kind). The day is NOT refused: v1's value is saved in the link's `v1_checks` and the match
 *             page compares it with v2's figure once that kind has landed (amber "waiting for <kind>" until then).
 *   kept    - a non-money fact with no v2 column: stays in the replay record; text facts are also written into the day's note.
 *   gap     - money v2 has no place for. Non-zero = the day is refused, naming the field and the amount; zero or absent lands.
 * A field NOT in this table refuses the day ("unknown v1 field <name>") so a new v1 field is never silently dropped.
 */

export type FieldDisposition = 'mapped' | 'derived' | 'kept' | 'check' | 'gap';

export interface FieldRule {
  readonly disposition: FieldDisposition;
  /** One plain line: where it goes, or why it is not carried. */
  readonly note: string;
  /** check only: the replay kind that owns the fact. */
  readonly by?: string;
  /** kept only: the value is text that is also written into the day's note. */
  readonly text?: true;
}

const m = (note: string): FieldRule => ({ disposition: 'mapped', note });
const d = (note: string): FieldRule => ({ disposition: 'derived', note });
const k = (note: string): FieldRule => ({ disposition: 'kept', note });
const kt = (note: string): FieldRule => ({ disposition: 'kept', note, text: true });
const c = (by: string, note: string): FieldRule => ({ disposition: 'check', note, by });
const g = (note: string): FieldRule => ({ disposition: 'gap', note });

const ALWAYS_NULL = 'a v1 artefact, always null in the live data (T-707 ignores it)';
const REMIT = 'the remittance of the day: checked against the v2 remittance';
const SHORT = 'a cash shortage charged to staff: checked against the v2 remittance variance';
const ADJ = 'an admin correction made after verify: the replay lands the CURRENT v1 figures; the history stays in the replay record';
const SUBTRACTION = "v1's own subtraction; the actual figures are what lands";
const VAT = 'a VAT breakdown typed on the day: v2 VAT is a label (bible row 75); kept in the replay record';

/** Every top-level field of the v1 salesDay document, by name. */
export const V1_SALES_DAY_FIELDS: Readonly<Record<string, FieldRule>> = {
  // -- identity ---------------------------------------------------------------------------------------------------------------------------------------
  id: d('the document id is the date; the replay keys on the v1 path'),
  storeId: d('the v1 store id; mapped to the v2 store through the store link'),
  dayKey: d('a second copy of the date'),
  salesDate: d('a second copy of the date'),
  salesDateMs: d('a second copy of the date, as milliseconds'),
  status: k('the v1 status is kept in the replay audit row; the v2 day lands open (verify and remit state belong to the remittance kind)'),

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

  // -- online remittance (OWN: compared with the day's tender rows per money account) --------------------------------------------------------------------
  actualRemittanceOnline: m("compared with the day's online tender rows"),
  actualOnlineBreakdown: m("compared per money account with the day's tender rows (an account with a v1 deduction is expected to differ: that part is checked by expense)"),
  onlineDestAccountId: m("the wallet the online money went to: a tender row's money account"),
  onlineDestAccountLabel: m('the wallet name as text'),

  // -- remittance (CHECKED BY the remittance kind) ------------------------------------------------------------------------------------------------------------
  actualRemittanceCash: c('remittance', REMIT),
  remittanceRefNo: c('remittance', REMIT),
  remittanceDiscrepancyCash: c('remittance', REMIT),
  remittedAt: c('remittance', REMIT),
  remittedByUid: c('remittance', REMIT),
  cashDestAccountId: c('remittance', REMIT),
  cashDestAccountLabel: c('remittance', REMIT),
  expectedCash: c('remittance', 'the v1 till expectation: compared with the landed remittance'),
  actualCash: c('remittance', 'the v1 till count: v1 compares it with actualRemittanceCash; compared with the landed remittance'),
  shortageChargeStatus: c('remittance', SHORT),
  shortageChargedToStaffId: c('remittance', SHORT),
  shortageChargedToStaffName: c('remittance', SHORT),
  shortageChargeAmount: c('remittance', SHORT),
  shortageChargedAt: c('remittance', SHORT),
  shortageChargedByUid: c('remittance', SHORT),
  shortageCharges: c('remittance', SHORT),
  shortageChargeVoidReason: c('remittance', SHORT),
  shortageChargeVoidedAt: c('remittance', SHORT),
  shortageChargeVoidedByUid: c('remittance', SHORT),
  coverageEvents: k('v1 day coverage of a cash request: dropped (777 section 10)'),
  coveredCash: k('v1 day coverage of a cash request: dropped (777 section 10)'),
  coveredOnline: k('reserved in v1 for a later slice; never populated'),

  computedRemittanceCash: k(SUBTRACTION),
  computedRemittanceOnline: k(SUBTRACTION),

  // -- gaps: money v2 has no place for (refused only when non-zero) -----------------------------------------------------------------------------------------
  remittanceDiscrepancyOnline: g('an online remittance discrepancy: v2 has no place for it'),
  otherPayments: g('other payment methods: v2 has no other-tender column on the sales day'),
  otherPaymentSales: g('other payment methods: v2 has no other-tender column on the sales day'),
  otherPaymentBreakdown: g('other payment methods: v2 has no other-tender rows on the sales day'),

  // -- till deductions and additions: read key by key (V1_NESTED_FIELDS) ---------------------------------------------------------------------------------------
  less: k('read key by key: see V1_NESTED_FIELDS'),
  plus: k('read key by key: see V1_NESTED_FIELDS'),
  summary: d('the cashier remittance, online remittance and service-charge total v1 computed from the day'),
  openingBudget: k('the v1 till float: v2 float is a drawer target, not a day fact'),
  branchSalesByOrder: k('the per-order split of branch sales; the total is the branch-sales channel'),

  // -- notes, adjustments, flags, VAT ---------------------------------------------------------------------------------------------------------------------------
  reportNotes: kt("the reporter's note: written into the day's note"),
  notes: kt("the reporter's note: written into the day's note"),
  hasAdjustments: k(ADJ),
  adjustmentCount: k(ADJ),
  lastAdjustedAt: k(ADJ),
  lastAdjustedByUid: k(ADJ),
  lastAdjustmentReason: k(ADJ),
  preAdjustmentSnapshot: k(ADJ),
  flaggedAt: k("a verifier flag: written into the day's note"),
  flaggedByUid: k("a verifier flag: written into the day's note"),
  flagReason: k("a verifier flag: written into the day's note"),
  vatableSales: k(VAT),
  vatExemptSales: k(VAT),
  zeroRatedSales: k(VAT),
  outputVatAmount: k(VAT),

  // -- provenance (who and when): kept as text in the replay audit row ---------------------------------------------------------------------------------------
  signoff: k('the four sign-off names, as text'),
  submittedAt: k('when v1 submitted the day'),
  submittedByUid: k('who submitted in v1'),
  submittedByName: k('who submitted in v1, as text'),
  verifiedAt: k('when v1 verified the day'),
  verifiedByUid: k('who verified in v1'),
  reconciledAt: k('when v1 reconciled the day'),
  reconciledByUid: k('who reconciled in v1'),
  openedAt: k('when v1 opened the day'),
  openedByUid: k('who opened the day in v1'),
  openedByLocalUserId: k('the shared-device user who opened the day in v1'),
  openedByRole: k('the role of whoever opened the day in v1'),
  closedAt: k('v1 close stamp (null in the live data)'),
  closedByUid: k('v1 close user (null in the live data)'),
  createdAt: k('v1 creation stamp'),
  createdByUid: k('who created the day in v1'),
  updatedAt: k('v1 last-update stamp'),
  // voidedAt / voidedByUid / voidReason are read by `classifySalesDay` itself: a voided v1 day is refused before any field is judged.
  voidedAt: k('read by the replay: a voided v1 day is refused as voided'),
  voidedByUid: k('read by the replay: a voided v1 day is refused as voided'),
  voidReason: k('read by the replay: a voided v1 day is refused as voided'),
};

/** The keys inside `less` and `plus` (the till deductions and additions v1 kept on the day), by `less.<key>` / `plus.<key>`. */
export const V1_NESTED_FIELDS: Readonly<Record<string, FieldRule>> = {
  'less.cashierExpense': c('expense', 'cash expenses paid from the till: checked against the v2 expenses (R1b)'),
  'less.onlineDeductionsByAccount': c('expense', 'online deductions per account: checked against the v2 expenses by money account (R1b)'),
  'less.apPaymentsCashier': c('supplier_payment', 'supplier payments from the till: checked against the v2 AP payments (R1b)'),
  'less.cashRequestReleasedCashier': c('cash_request', 'cash released on a cash request: checked against the v2 cash requests (R1b)'),
  'less.salaryAdvanceCashier': c('advance', 'salary advances paid from the till: checked against the v2 salary advances (R3)'),
  'less.remittanceCash': k(SUBTRACTION),
  'less.remittanceOnline': k(SUBTRACTION),
  'plus.arPaymentsCashier': c('ar_collection', 'customer payments received in the till: checked against the v2 AR collections (R1b)'),
  'plus.cashRequestReturnToCashier': c('cash_request', 'cash returned on a cash request: checked against the v2 cash requests (R1b)'),
  'plus.vendorRefunds': c('supplier_return', 'supplier refunds received in the till: checked against the v2 supplier returns (R1b)'),
  'plus.openingBudget': k('the v1 till float: v2 float is a drawer target, not a day fact'),
  'plus.voidCashRetained': g('cash kept from a voided sale: v2 has no place for it'),
  'plus.otherCollections': g('other cash collected in the till: v2 has no place for it'),
};

/** The one dotted channel key that is a real, OWN channel (v1 wrote it as a stray top-level field `salesChannelBreakdown.branch_sales`). */
export const BRANCH_SALES_KEY = 'salesChannelBreakdown.branch_sales';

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
  if (field === BRANCH_SALES_KEY) return m('the branch-sales channel row of the day');
  const direct = V1_SALES_DAY_FIELDS[field];
  if (direct) return direct;
  // `branchSalesByOrder.<orderId>`: Firestore dotted-path artefacts. The per-order split of branch sales, which sum to the OWN branch-sales channel.
  if (field.startsWith('branchSalesByOrder.')) return k('the per-order split of branch sales; the total is the branch-sales channel');
  return undefined;
}

/** A money-ish value as pesos with two decimals: a number, or the sum of the numeric leaves of an object; null when it holds no number. */
export function pesoText(v: unknown): string | null {
  const leaves: number[] = [];
  const walk = (x: unknown): void => {
    if (typeof x === 'number' && Number.isFinite(x)) leaves.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x as Record<string, unknown>).forEach(walk);
  };
  walk(v);
  if (leaves.length === 0) return null;
  const centavos = leaves.reduce((a, n) => a + Math.round(n * 100), 0);
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export const NOTE_MAX = 1000;
const MANILA_OFFSET_MS = 8 * 3600 * 1000;
/** A millisecond instant as its Manila calendar date (UTC+8, no daylight saving). Integer arithmetic only (proleptic Gregorian, Hinnant's civil-from-days). */
function manilaDate(ms: unknown): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const z = Math.floor((ms + MANILA_OFFSET_MS) / 86_400_000) + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1_460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * The day's note: `reportNotes`, then `notes`, then the flag line, joined by a blank line, clipped at 1000 characters with "…". Null when there is nothing to say.
 * The flag line is "Flagged in v1: <reason> (<who>, <date>)": v1 stored a uid, not a name, so the uid stands in for the name.
 */
export function buildDayNote(doc: Readonly<Record<string, unknown>>): string | null {
  const parts: string[] = [];
  if (text(doc['reportNotes'])) parts.push(text(doc['reportNotes']));
  if (text(doc['notes'])) parts.push(text(doc['notes']));
  const flagged = !isEmptyValue(doc['flaggedAt']) || text(doc['flagReason']) !== '' || text(doc['flaggedByUid']) !== '';
  if (flagged) {
    const who = text(doc['flaggedByUid']);
    const when = manilaDate(doc['flaggedAt']);
    const inner = [who, when].filter((x) => x).join(', ');
    parts.push(`Flagged in v1: ${text(doc['flagReason']) || 'no reason given'}${inner ? ` (${inner})` : ''}`);
  }
  if (parts.length === 0) return null;
  const all = parts.join('\n\n');
  return all.length <= NOTE_MAX ? all : `${all.slice(0, NOTE_MAX - 1)}…`;
}

export interface SalesDayVerdict {
  /** The v1 status as stored (`remitted`, `verified`, `voided`...), or '' when absent. */
  readonly status: string;
  /** True when the v1 day is voided: the replay refuses it as such before judging fields. */
  readonly voided: boolean;
  readonly voidReason: string | null;
  /** Fields v1 holds with a value that this table does not know at all. */
  readonly unknown: readonly string[];
  /** GAP fields with a non-zero value, in field order. `amount` is pesos, or null when the value is not a number. */
  readonly gaps: readonly { readonly field: string; readonly note: string; readonly amount: string | null }[];
  /** CHECKED-BY fields with a value: field -> the v1 value, saved in the link's `v1_checks`. */
  readonly checks: Readonly<Record<string, unknown>>;
  /** CHECKED-BY fields with a value: field -> the replay kind that owns it. */
  readonly checkedBy: Readonly<Record<string, string>>;
  /** KEPT fields that carry a value (the provenance, the adjustment history, VAT...). */
  readonly kept: Readonly<Record<string, unknown>>;
  /** The text for the day's note, or null. */
  readonly note: string | null;
  /** The OWN figures the domain compares with what v2 built. */
  readonly own: {
    readonly branchSales: string | null;
    readonly onlineByAccount: Readonly<Record<string, string>>;
    readonly onlineDeductionAccounts: readonly string[];
    readonly remittanceOnline: string | null;
  };
}

/** Sorts a document's fields into the verdict. Pure. Only fields with a value are judged. */
export function classifySalesDay(doc: Readonly<Record<string, unknown>>): SalesDayVerdict {
  const unknown: string[] = [];
  const gaps: { field: string; note: string; amount: string | null }[] = [];
  const checks: Record<string, unknown> = {};
  const checkedBy: Record<string, string> = {};
  const kept: Record<string, unknown> = {};
  const judge = (field: string, value: unknown, rule: FieldRule | undefined): void => {
    if (!rule) {
      unknown.push(field);
      return;
    }
    if (rule.disposition === 'gap') gaps.push({ field, note: rule.note, amount: pesoText(value) });
    else if (rule.disposition === 'check') {
      checks[field] = value;
      checkedBy[field] = rule.by ?? '';
    } else if (rule.disposition === 'kept') kept[field] = value;
  };
  const status = typeof doc['status'] === 'string' ? (doc['status'] as string) : '';
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (isEmptyValue(value)) continue;
    if ((field === 'less' || field === 'plus') && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        const inner = (value as Record<string, unknown>)[key];
        if (!isEmptyValue(inner)) judge(`${field}.${key}`, inner, V1_NESTED_FIELDS[`${field}.${key}`]);
      }
      continue;
    }
    judge(field, value, ruleFor(field));
  }
  const voidReason = typeof doc['voidReason'] === 'string' && doc['voidReason'].trim() !== '' ? (doc['voidReason'] as string) : null;

  const breakdown = doc['salesChannelBreakdown'];
  const nested = breakdown && typeof breakdown === 'object' ? (breakdown as Record<string, unknown>)['branch_sales'] : undefined;
  const branch = pesoText(doc[BRANCH_SALES_KEY]) ?? pesoText(nested);
  const onlineByAccount: Record<string, string> = {};
  const online = doc['actualOnlineBreakdown'];
  if (online && typeof online === 'object' && !Array.isArray(online)) {
    for (const [acct, v] of Object.entries(online as Record<string, unknown>)) {
      const t = pesoText(v);
      if (t !== null && t !== '0.00') onlineByAccount[acct] = t;
    }
  }
  const less = doc['less'];
  const ded = less && typeof less === 'object' ? (less as Record<string, unknown>)['onlineDeductionsByAccount'] : undefined;
  const dedAccounts = ded && typeof ded === 'object' && !Array.isArray(ded) ? Object.entries(ded as Record<string, unknown>).filter(([, v]) => !isEmptyValue(v)).map(([a]) => a) : [];
  const remitOnline = pesoText(doc['actualRemittanceOnline']);

  return {
    status,
    voided: status === 'voided',
    voidReason,
    unknown,
    gaps,
    checks,
    checkedBy,
    kept,
    note: buildDayNote(doc),
    own: {
      branchSales: branch !== null && branch !== '0.00' ? branch : null,
      onlineByAccount,
      onlineDeductionAccounts: dedAccounts,
      remittanceOnline: remitOnline !== null && remitOnline !== '0.00' ? remitOnline : null,
    },
  };
}

/** The refusal for the GAP fields: `no v2 home for voidCashRetained (₱150.00); otherPayments (₱20.00)`. */
export function gapSentence(verdict: SalesDayVerdict): string {
  return `no v2 home for ${verdict.gaps.map((x) => `${x.field}${x.amount !== null ? ` (₱${x.amount})` : ''}`).join('; ')}`;
}
