/**
 * T-777 S7 - the salary advance replay kinds: v1 `stores/{s}/salaryAdvances/{id}`. docs/tasks/777-wo-26-replay-salary-advances.md.
 *
 * `advance_repayment` (order 58): `repayment` records land through `recordSalaryAdvanceRepayment`.
 * `advance` (order 55): `salary_advance` records land through `recordSalaryAdvance`, `charge` records as one entry Dr 1230 / Cr 7310. They are a kind of their own because a
 * wipe runs the highest order first, and an advance cannot be voided once something was paid back on it.
 */
import { auditLogRepo, deductionAgreementsRepo, journalRepo, masterLinksRepo, salaryAdvancesRepo, statutoryRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { authorize, type Actor } from '@shareat/auth';
import { compare, money, moneyFromLegacyFloat, ZERO, type Money } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { RefusalError } from '../shared/refusal';
import { postEntryOnce } from '../ledger/replay';
import { reverseEntry } from '../ledger/reverse-entry';
import { authorizeOtherStores, lockPairsOfEntries } from '../ledger/inter-store';
import { reopenAfterVoid } from '../payroll/deduction-agreements';
import { recordSalaryAdvance, recordSalaryAdvanceRepayment, voidSalaryAdvance, SALARY_ADVANCE_ACCOUNT_CODE, SALARY_ADVANCE_REASON_MIN } from '../salary-advance';
import { normaliseBusinessDate } from '../../../etl/src/dual-run/week';
import { classifyAdvance, type AdvanceVerdict } from '../../../etl/src/replay/v1-advance-fields';
import { CHANGED_IN_V1, HELD_IN_OPENING, SUB_CENTAVO_FLAG, VOIDED_IN_V1, WAIT_CASH_REQUEST } from './constants';
import { v1FundingAccount } from './funding-account';
import { unspentReplayId } from './ids';
import { accountLinkFor } from './sales-day';
import { dateTypeProblem } from './supplier-invoice';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister, WipeBlocked } from './types';
import { refuse } from '../shared/refusal';

export const ADVANCE_DATE_FIELD = 'dayKey';
const COLLECTION = 'salaryAdvances';
const CHARGE_COUNTER_V1 = 'income__charge_recovery';
const CHARGE_COUNTER_CODE = '7310';
const CHARGE_SOURCE = 'salary_advance_charge';
const REPAYMENT_SOURCE = 'salary_advance_repayment';
/** Goes on the store-limit override, so its audit row says why an advance past a limit was accepted. */
const OVERRIDE_REASON = 'Already paid in the old system';
const DEFAULT_REASON = 'Salary advance (old system)';
const REASON_MAX = 300;

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function moneyOf(v: unknown): Money | null {
  return typeof v === 'number' && Number.isFinite(v) ? moneyFromLegacyFloat(v).value : null;
}

function dateOf(doc: V1Doc): string {
  const raw = doc.data[ADVANCE_DATE_FIELD];
  return normaliseBusinessDate(raw) ?? (typeof raw === 'string' ? raw.trim() : '');
}

export function advanceReason(data: Readonly<Record<string, unknown>>): string {
  const own = text(data['reason']) ?? text(data['notes']) ?? DEFAULT_REASON;
  return (own.length < SALARY_ADVANCE_REASON_MIN ? `Old system: ${own}` : own).slice(0, REASON_MAX).trim();
}

async function listRecords(lister: V1Lister, store: ReplayStore, from: string, to: string, wanted: (txType: string) => boolean): Promise<V1Doc[]> {
  const path = `stores/${store.v1StoreId}/${COLLECTION}`;
  const problem = await dateTypeProblem(lister, path, ADVANCE_DATE_FIELD, 'salary advance', 'salary advances');
  if (problem) throw refuse(`replay: ${ADVANCE_DATE_FIELD} is not stored as text (${COLLECTION})`, problem);
  if (!lister.listByField) throw refuse('replay: the v1 reader cannot list by field', 'The old ERP reader cannot list by date, which salary advances need.');
  const docs = await lister.listByField(path, ADVANCE_DATE_FIELD, from, to);
  // In date order, so agreements are recorded (and so repaid) oldest first.
  return docs.filter((d) => wanted(text(d.data['txType']) ?? '')).sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || a.path.localeCompare(b.path));
}

interface Judged {
  readonly verdict: AdvanceVerdict;
  readonly day: string;
  readonly amount: Money;
  readonly personId: string;
  readonly subCentavo: boolean;
}

/** The checks both kinds share: voided, unknown field, shape, date, amount, person. */
async function judgeRecord(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, noun: string): Promise<Judged | Refused> {
  const verdict = classifyAdvance(doc.data);
  if (verdict.voided) return { refused: `${VOIDED_IN_V1}: v2 keeps no live ${noun} for it` };
  if (verdict.unknown.length > 0) return { refused: `unknown v1 field ${verdict.unknown.join(', ')}` };
  if (verdict.problem) return { refused: verdict.problem };
  const day = normaliseBusinessDate(doc.data[ADVANCE_DATE_FIELD]);
  if (!day) return { refused: 'date is not a real date' };
  const amount = moneyOf(doc.data['totalAmount']);
  if (amount === null || compare(amount, ZERO) <= 0) return { refused: 'amount must be greater than zero' };
  const staffId = text(doc.data['staffId']);
  if (!staffId) return { refused: 'v1 names no staff member on this record' };
  const link = accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'person'), staffId, store.v1StoreId);
  if (!link) return { refused: `staff not linked: v1 staff ${staffId} has no v2 person` };
  return { verdict, day, amount, personId: link.v2Id, subCentavo: moneyFromLegacyFloat(doc.data['totalAmount'] as number).rounded };
}

async function auditLanded(tx: Tx, actor: Actor, storeId: string, entryId: string, doc: V1Doc, judged: Judged): Promise<void> {
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'replay.salary_advance_landed',
    storeId,
    entityId: entryId,
    before: null,
    after: { v1Path: doc.path, txType: judged.verdict.txType, businessDate: judged.day, v1Amount: String(judged.amount), personId: judged.personId, v1Kept: judged.verdict.kept },
    source: 'manual',
  });
}

function landedChecks(judged: Judged): Record<string, unknown> {
  return judged.subCentavo ? { [SUB_CENTAVO_FLAG]: true } : {};
}

/** An entry this key already posted and that was since reversed has spent its id. */
const entrySpent = (tx: Tx, orgId: string, suffix: string) => async (id: string) =>
  (await journalRepo.findEntryByIdempotencyKey(tx, orgId, `salary-advance:${id}:${suffix}`))?.status === 'reversed';

const tooManyWipes: Refused = { refused: 'this record has been wiped and re-run more times than the replay will step over' };

async function landCharge(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, judged: Judged): Promise<Landed | Refused> {
  if ((text(doc.data['reason']) ?? '').startsWith('Initial balance')) return { refused: `${HELD_IN_OPENING}: v1 recorded this charge as an initial balance` };
  const counter = text(doc.data['chargeCounterAccountId']);
  if (counter !== CHARGE_COUNTER_V1) return { refused: `v1 charged it against ${counter ?? 'no account'}, and only Staff charge recovery (${CHARGE_COUNTER_V1}) can be replayed` };
  await authorize(tx, actor, 'approve_expense', { storeId: store.storeId });
  await statutoryRepo.lockPersons(tx, actor.orgId, [judged.personId]);
  const id = await unspentReplayId(`${actor.orgId}|advance|${doc.path}`, entrySpent(tx, actor.orgId, 'charge'));
  if (!id) return tooManyWipes;
  let entryId: string;
  try {
    const posted = await postEntryOnce(tx, {
      orgId: actor.orgId,
      entryDate: judged.day,
      sourceType: CHARGE_SOURCE,
      sourceId: id,
      idempotencyKey: `salary-advance:${id}:charge`,
      memo: `Staff charge — ${advanceReason(doc.data)}`,
      postedBy: actor.personId,
      lines: [
        { accountCode: SALARY_ADVANCE_ACCOUNT_CODE, storeId: store.storeId, debit: judged.amount, partyType: 'employee', partyId: judged.personId },
        { accountCode: CHARGE_COUNTER_CODE, storeId: store.storeId, credit: judged.amount },
      ],
    });
    entryId = posted.entryId;
  } catch (e) {
    if (e instanceof RefusalError && /different figures/.test(e.userMessage)) return { refused: `${CHANGED_IN_V1}: v2 already holds this charge with other figures` };
    throw e;
  }
  await auditLanded(tx, actor, store.storeId, entryId, doc, judged);
  return { v2Table: 'journal_entries', v2Id: entryId, v1Checks: landedChecks(judged) };
}

/** The landed v2 request behind an advance paid from a float, or why it cannot land yet. */
async function floatOfAdvance(tx: Tx, actor: Actor, store: ReplayStore, judged: Judged): Promise<string | Refused> {
  const [v1Request, second] = judged.verdict.cashRequestIds;
  if (!v1Request) return { refused: 'v1 paid it from a cash request float but names no request' };
  if (second) return { refused: 'v1 paid it from several cash requests, which v2 takes one at a time' };
  const link = await v1ReplayRepo.getLink(tx, actor.orgId, 'cash_request', `stores/${store.v1StoreId}/cashRequests/${v1Request}`);
  if (!link || link.state !== 'landed' || !link.v2Id) return { refused: `${WAIT_CASH_REQUEST}: this advance was paid from a cash request float; run the cash requests first` };
  return link.v2Id;
}

async function landAdvance(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, judged: Judged): Promise<Landed | Refused> {
  let cashRequestId: string | undefined;
  if (judged.verdict.paidFromFloat) {
    if (judged.verdict.method !== 'cash') return { refused: `v1 paid it from a cash request float by ${judged.verdict.method ?? 'no method'}, and a float holds only cash` };
    const float = await floatOfAdvance(tx, actor, store, judged);
    if (typeof float !== 'string') return float;
    cashRequestId = float;
  }
  const funding = await v1FundingAccount(tx, actor, store, cashRequestId ? { v1Account: null, method: 'cash', fromFloat: true } : { v1Account: judged.verdict.accountId, method: judged.verdict.method });
  if ('refused' in funding) return funding;
  const requestId = await unspentReplayId(`${actor.orgId}|advance|${doc.path}`, async (id) => (await salaryAdvancesRepo.findByRequest(tx, actor.orgId, id))?.status === 'voided');
  if (!requestId) return tooManyWipes;

  // The domain answers a known request id without comparing figures, so compare them here.
  const held = await salaryAdvancesRepo.findByRequest(tx, actor.orgId, requestId);
  if (held) {
    const entry = await journalRepo.findEntryById(tx, held.journalEntryId);
    if (compare(money(held.amount), judged.amount) !== 0 || held.moneyAccountId !== funding.moneyAccountId || String(entry?.entryDate).slice(0, 10) !== judged.day) {
      return { refused: `${CHANGED_IN_V1}: v2 already holds this advance with other figures` };
    }
  }
  const made = await recordSalaryAdvance(
    tx,
    actor,
    { storeId: store.storeId, personId: judged.personId, amount: String(judged.amount), reason: advanceReason(doc.data), moneyAccountId: funding.moneyAccountId, requestId, overrideReason: OVERRIDE_REASON },
    { businessDate: judged.day, ...(cashRequestId ? { cashRequestId } : {}) },
  );
  await auditLanded(tx, actor, store.storeId, made.entryId, doc, judged);
  return { v2Table: 'salary_advances', v2Id: made.advanceId, v1Checks: landedChecks(judged) };
}

async function wipeAdvance(tx: Tx, actor: Actor, advanceId: string, runId: string): Promise<'wiped' | WipeBlocked> {
  const row = await salaryAdvancesRepo.getById(tx, actor.orgId, advanceId);
  if (!row) return 'wiped';
  if (row.status === 'voided') return row.voidedBy && row.voidedBy !== actor.personId ? { blocked: 'a person voided this advance in v2; the replay will not re-land it' } : 'wiped';
  if (row.recordedBy !== actor.personId) return { blocked: 'that advance was not recorded by the replay, so it is left alone' };
  try {
    await voidSalaryAdvance(tx, actor, { advanceId, reason: `Withdrawn by the v1 replay wipe (run ${runId})` });
  } catch (e) {
    if (e instanceof RefusalError) return { blocked: e.userMessage };
    throw e;
  }
  return 'wiped';
}

/** Reverses a charge the replay posted, only while the person still owes at least that much at the store. */
async function wipeCharge(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string): Promise<'wiped' | WipeBlocked> {
  const entry = await v1ReplayRepo.staffEntryFacts(tx, actor.orgId, link.v2Id!);
  if (!entry) return 'wiped';
  if (entry.status === 'reversed') return { blocked: 'a person already reversed that charge in v2; the replay will not re-land it' };
  if (entry.postedBy !== actor.personId || entry.sourceType !== CHARGE_SOURCE || !entry.personId || !link.storeId) return { blocked: 'that charge was not posted by the replay, so it is left alone' };
  await statutoryRepo.lockPersons(tx, actor.orgId, [entry.personId]);
  const owed = money(await deductionAgreementsRepo.balanceOn1230(tx, actor.orgId, entry.personId, link.storeId));
  if (compare(owed, money(entry.charged)) < 0) return { blocked: 'part of that charge has already been paid back, so it cannot be taken back; wipe the repayments first' };
  await reverseEntry(tx, {
    entryId: link.v2Id!,
    reason: `Withdrawn by the v1 replay wipe (run ${runId})`,
    reversedBy: actor.personId,
    idempotencyKey: `salary-advance:${link.v2Id}:wipe`,
    ...(entry.periodStatus !== 'open' ? { reversalDate: toBusinessDate() } : {}),
  });
  return 'wiped';
}

export const advanceKind: ReplayKind = {
  kind: 'advance',
  label: 'Salary advances and charges',
  order: 55,

  // An unknown txType is listed here, so it is refused by name rather than lost.
  listV1: (lister, store, from, to) => listRecords(lister, store, from, to, (t) => t !== 'repayment'),

  v1Amount(doc) {
    return classifyAdvance(doc.data).voided ? null : moneyOf(doc.data['totalAmount']);
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, _ctx: ReplayContext): Promise<Landed | Refused> {
    void _ctx;
    const judged = await judgeRecord(tx, actor, store, doc, 'advance');
    if ('refused' in judged) return judged;
    return judged.verdict.txType === 'charge' ? landCharge(tx, actor, store, doc, judged) : landAdvance(tx, actor, store, doc, judged);
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.advanceTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table === 'salary_advances' && link.v2Id) return wipeAdvance(tx, actor, link.v2Id, runId);
    if (link.v2Table === 'journal_entries' && link.v2Id) return wipeCharge(tx, actor, link, runId);
    return { blocked: 'the link does not name a salary advance or a charge' };
  },
};

/** Reverses a repayment the replay posted: there is no void in the domain. */
async function wipeRepayment(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string): Promise<'wiped' | WipeBlocked> {
  const entry = await v1ReplayRepo.staffEntryFacts(tx, actor.orgId, link.v2Id!);
  if (!entry) return 'wiped';
  if (entry.status === 'reversed') return { blocked: 'a person already reversed that repayment in v2; the replay will not re-land it' };
  if (entry.postedBy !== actor.personId || entry.sourceType !== REPAYMENT_SOURCE || !entry.personId || !link.storeId) return { blocked: 'that repayment was not posted by the replay, so it is left alone' };
  await authorize(tx, actor, 'approve_expense', { storeId: link.storeId });
  await authorizeOtherStores(tx, actor, { lines: await journalRepo.findLinesForEntryWithAccountCodes(tx, link.v2Id!), documentStoreId: link.storeId });
  await lockPairsOfEntries(tx, [link.v2Id]);
  await statutoryRepo.lockPersons(tx, actor.orgId, [entry.personId]);
  await reverseEntry(tx, {
    entryId: link.v2Id!,
    reason: `Withdrawn by the v1 replay wipe (run ${runId})`,
    reversedBy: actor.personId,
    idempotencyKey: `salary-advance:${link.v2Id}:wipe`,
    ...(entry.periodStatus !== 'open' ? { reversalDate: toBusinessDate() } : {}),
  });
  await reopenAfterVoid(tx, actor.orgId, [link.v2Id!]);
  return 'wiped';
}

export const advanceRepaymentKind: ReplayKind = {
  kind: 'advance_repayment',
  label: 'Salary advance repayments',
  order: 58,

  listV1: (lister, store, from, to) => listRecords(lister, store, from, to, (t) => t === 'repayment'),

  v1Amount: (doc) => advanceKind.v1Amount(doc),

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, _ctx: ReplayContext): Promise<Landed | Refused> {
    void _ctx;
    const judged = await judgeRecord(tx, actor, store, doc, 'repayment');
    if ('refused' in judged) return judged;
    if (judged.verdict.paidFromFloat) return { refused: `${WAIT_CASH_REQUEST}: this repayment names a cash request float, so it lands with the cash requests` };
    const funding = await v1FundingAccount(tx, actor, store, { v1Account: judged.verdict.accountId, method: judged.verdict.method, direction: 'went into' });
    if ('refused' in funding) return funding;
    const requestId = await unspentReplayId(`${actor.orgId}|advance_repayment|${doc.path}`, entrySpent(tx, actor.orgId, 'repay'));
    if (!requestId) return tooManyWipes;
    let made: Awaited<ReturnType<typeof recordSalaryAdvanceRepayment>>;
    try {
      made = await recordSalaryAdvanceRepayment(
        tx,
        actor,
        { storeId: store.storeId, personId: judged.personId, amount: String(judged.amount), moneyAccountId: funding.moneyAccountId, requestId },
        { businessDate: judged.day, coverUnagreed: true },
      );
    } catch (e) {
      if (e instanceof RefusalError && /different figures/.test(e.userMessage)) return { refused: `${CHANGED_IN_V1}: v2 already holds this repayment with other figures` };
      throw e;
    }
    await auditLanded(tx, actor, store.storeId, made.entryId, doc, judged);
    return { v2Table: 'journal_entries', v2Id: made.entryId, v1Checks: landedChecks(judged) };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.advanceRepaymentTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'journal_entries' || !link.v2Id) return { blocked: 'the link does not name a repayment' };
    return wipeRepayment(tx, actor, link, runId);
  },
};
