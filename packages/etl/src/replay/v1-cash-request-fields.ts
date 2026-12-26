/**
 * T-777 S6 - what each field of a v1 ERP cash request (`stores/{s}/cashRequests/{id}`) means to the replay. docs/tasks/777-wo-27-replay-cash-requests.md slice 3.
 *
 * PURE: no imports. A field NOT in the table refuses the record ("unknown v1 field <name>"). `status` decides, never the `releaseVoid*` fields: v1 keeps those after the
 * money was released again.
 */
export type CashRequestDisposition = 'own' | 'kept';

export interface CashRequestFieldRule {
  readonly disposition: CashRequestDisposition;
  readonly note: string;
}

const own = (note: string): CashRequestFieldRule => ({ disposition: 'own', note });
const kept = (note: string): CashRequestFieldRule => ({ disposition: 'kept', note });
const WHO = 'who did it in v1, and when: kept as text in the replay audit row';
const DERIVED = 'a subtraction of figures v2 reads from its own ledger';

export const V1_CASH_REQUEST_FIELDS: Readonly<Record<string, CashRequestFieldRule>> = {
  id: kept('the document id; the replay keys on the v1 path'),
  storeId: kept('the v1 store id; mapped through the store link'),
  status: own('closed and open land; the rest moved no money'),
  dayKey: own('the day of the ask, the approval and the release'),
  requestDate: kept('the same day as dayKey, as a time'),
  requestedAmount: kept('v2 asks and approves what was released'),
  releasedAmount: own('the amount'),
  purpose: own('the purpose'),
  requesterUid: own('the person, through the person link'),
  requesterName: own('named when the person is not linked'),
  releaseSource: own('the till, the office safe or an online account'),
  releaseAccountId: own('the online account'),
  releaseAccountLabel: kept('the account name as text'),
  releaseCashSourceMode: own('an envelope release is not part of the till figure of its sales day'),
  cashRequestLabel: kept('a label v1 builds for its pickers; dropped'),
  returnAmount: own('the cash handed back'),
  returnTarget: own('the till, the office safe or an online account'),
  returnAccountId: own('the online account'),
  returnAccountLabel: kept('the account name as text'),
  returnedDayKey: own('the day of the return'),
  returnedAt: kept(WHO),
  returnedByUid: kept(WHO),
  releasedAt: kept(WHO),
  releasedByUid: kept(WHO),
  approvedAt: kept(WHO),
  approvedByUid: kept(WHO),
  rejectedAt: kept(WHO),
  rejectedByUid: kept(WHO),
  rejectedReason: kept(WHO),
  closedAt: kept(WHO),
  createdAt: kept(WHO),
  updatedAt: kept(WHO),
  reconciledAt: kept(WHO),
  reconciledBy: kept(WHO),
  decisionLocked: kept('v1 bookkeeping'),
  remainingAmount: kept(DERIVED),
  varianceAmount: kept(DERIVED),
  releaseVoidedAt: kept('a release that was taken back; status decides whether it was released again'),
  releaseVoidedByUid: kept(WHO),
  releaseVoidReason: kept(WHO),
  coverageDayIds: kept('day coverage: dropped (777 section 10)'),
  shortageChargeAmount: kept('a shortage charged in v1: not replayed, settle it on the Cash requests page'),
  shortageChargeStaffId: kept(WHO),
  shortageChargeStaffName: kept(WHO),
  shortageChargeReason: kept(WHO),
  shortageChargedAt: kept(WHO),
  shortageChargedByUid: kept(WHO),
};

export type CashRequestState = 'land' | 'no_money' | 'voided' | 'refused';
export type CashSource = 'cashier' | 'office' | 'online';

export interface CashRequestVerdict {
  readonly state: CashRequestState;
  /** Why it is refused, when `state` is 'refused'. */
  readonly problem: string | null;
  readonly unknown: readonly string[];
  readonly kept: Readonly<Record<string, unknown>>;
  readonly status: string;
  readonly source: CashSource | null;
  readonly returnTarget: CashSource | null;
}

const SOURCES: readonly string[] = ['cashier', 'office', 'online'];
const NOT_RELEASED: readonly string[] = ['pending', 'approved', 'rejected'];

function empty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0 || !Number.isFinite(v);
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'boolean') return v === false;
  if (Array.isArray(v)) return v.every(empty);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(empty);
  return false;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;
const pesos = (v: unknown): string => `₱${(typeof v === 'number' ? v : 0).toFixed(2)}`;

/** Sorts a v1 cash request into the verdict. Pure. Only fields with a value are judged. */
export function classifyCashRequest(doc: Readonly<Record<string, unknown>>): CashRequestVerdict {
  const unknown: string[] = [];
  const keptFields: Record<string, unknown> = {};
  for (const field of Object.keys(doc).sort()) {
    const value = doc[field];
    if (empty(value)) continue;
    const rule = Object.hasOwn(V1_CASH_REQUEST_FIELDS, field) ? V1_CASH_REQUEST_FIELDS[field] : undefined;
    if (!rule) unknown.push(field);
    else if (rule.disposition === 'kept') keptFields[field] = value;
  }
  const status = text(doc['status']);
  const released = doc['releasedAmount'];
  const source = SOURCES.includes(text(doc['releaseSource'])) ? (text(doc['releaseSource']) as CashSource) : null;
  const returnTarget = SOURCES.includes(text(doc['returnTarget'])) ? (text(doc['returnTarget']) as CashSource) : null;
  const base = { unknown, kept: keptFields, status, source, returnTarget };
  const refused = (problem: string): CashRequestVerdict => ({ ...base, state: 'refused', problem });

  if (status !== 'closed' && status !== 'open') {
    if (positive(released)) return refused(`v1 shows this request as "${status}" but holds ${pesos(released)} released`);
    if (!NOT_RELEASED.includes(status)) return refused(`unknown v1 status "${status}"`);
    return { ...base, state: status === 'approved' && !empty(doc['releaseVoidedAt']) ? 'voided' : 'no_money', problem: null };
  }
  if (!positive(released)) return refused(`v1 shows this request as "${status}" with nothing released`);
  if (!source) return refused(`unknown v1 release source "${text(doc['releaseSource'])}"`);
  if (positive(doc['returnAmount']) && !returnTarget) return refused(`v1 returned ${pesos(doc['returnAmount'])} but to "${text(doc['returnTarget'])}", which is not the till, the office or an account`);
  return { ...base, state: 'land', problem: null };
}
