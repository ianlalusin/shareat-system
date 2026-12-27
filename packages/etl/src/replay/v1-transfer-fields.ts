/**
 * T-777 WO-30 - what each field of a v1 ERP transfer (`stores/{s}/transfers/{id}`) means to the replay. docs/tasks/777-wo-30-replay-handovers-and-transfers.md ruling 11.
 *
 * PURE: no imports. A field NOT in the table refuses the record ("unknown v1 field <name>").
 */
export type TransferDisposition = 'own' | 'kept';

export interface TransferFieldRule {
  readonly disposition: TransferDisposition;
  readonly note: string;
}

const own = (note: string): TransferFieldRule => ({ disposition: 'own', note });
const kept = (note: string): TransferFieldRule => ({ disposition: 'kept', note });

export const V1_TRANSFER_FIELDS: Readonly<Record<string, TransferFieldRule>> = {
  id: kept('the document id; the replay keys on the v1 path'),
  storeId: kept('the v1 store id; mapped through the store link'),
  businessDate: own('the day the money belongs to'),
  sourceAccountId: own('where it left, through the money account link'),
  sourceAccountLabel: kept('the account name as text'),
  targetAccountId: own('where it went, through the money account link'),
  targetAccountLabel: kept('the account name as text'),
  amount: own('what arrived'),
  feeAmount: own('what the movement cost, taken from the source'),
  feeAccountId: kept('v2 books the fee to its own bank charges account'),
  feeAccountLabel: kept('the account name as text'),
  reason: own('the notes'),
  status: own('posted lands; voided is skipped'),
  createdAtMs: own('the day the money was moved'),
  createdByUid: kept('who did it in v1'),
  viaRemit: kept('decides nothing: many real handovers lack it'),
};

export interface TransferVerdict {
  readonly voided: boolean;
  readonly unknown: readonly string[];
  /** Why the record cannot be read, or null. */
  readonly problem: string | null;
  readonly problems: readonly string[];
  readonly sourceId: string;
  readonly targetId: string;
  readonly businessDate: string;
  readonly amount: number;
  readonly fee: number;
  readonly createdAtMs: number;
  readonly reason: string | null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function classifyTransfer(doc: Readonly<Record<string, unknown>>): TransferVerdict {
  const unknown = Object.keys(doc)
    .filter((f) => !Object.hasOwn(V1_TRANSFER_FIELDS, f))
    .sort();
  const status = text(doc['status']);
  const sourceId = text(doc['sourceAccountId']);
  const targetId = text(doc['targetAccountId']);
  const businessDate = text(doc['businessDate']);
  const amount = doc['amount'];
  const fee = doc['feeAmount'] ?? 0;
  const createdAtMs = doc['createdAtMs'];
  let problem: string | null = null;
  if (status !== 'posted' && status !== 'voided') problem = `unknown v1 status "${status}"`;
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) problem = 'the transfer has no date';
  else if (!sourceId || !targetId) problem = 'the transfer does not name both accounts';
  else if (!finite(amount) || amount <= 0) problem = 'the transfer amount must be greater than zero';
  else if (!finite(fee) || fee < 0) problem = 'the transfer fee is not a number';
  else if (!finite(createdAtMs)) problem = 'v1 does not say when the transfer was made';
  return {
    voided: status === 'voided',
    unknown,
    problem,
    problems: problem ? [problem] : [],
    sourceId,
    targetId,
    businessDate,
    amount: finite(amount) ? amount : 0,
    fee: finite(fee) ? fee : 0,
    createdAtMs: finite(createdAtMs) ? createdAtMs : 0,
    reason: text(doc['reason']) || null,
  };
}
