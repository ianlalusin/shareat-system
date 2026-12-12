/**
 * T-705 - the loan-dock statement. A loan belongs to ONE store, but the platform may take part of a day's payment from ANOTHER store's payout, and that store may
 * have no file yet (Malvar). An administrator records what was taken as a STATEMENT instead of waiting: the loan check then counts it (`loan-check.ts`), one
 * journal entry posts (`channel_settlement.loan_docked_from_store_not_live`), and the loan store's own settlement is untouched.
 *
 *   Dr 2400 loan's store (principal part) / Dr 7200 (interest part) / Cr 2150 loan's store (the paying store)
 *   Dr 1250 paying store (the loan's store) / Cr 1220 paying store (its Grab channel)
 *
 * ⚠️ Never post the loan store's side alone: invariant 6 (1250 = 2150) is a hard finding that blocks month close. Both sides post in the ONE entry, balanced per store.
 * ⚠️ The amount is NEVER typed. It is exactly what the loan expects that day minus what the files take, worked out here from the loan check.
 */
import { randomUUID } from 'node:crypto';
import { can, type Actor } from '@shareat/auth';
import { fromCentavos, money, toCentavos, type Money } from '@shareat/core/money';
import { advisoryLocksRepo, auditLogRepo, channelSettlementsRepo, loansRepo, manilaToday, moneyTransfersRepo, settlementLoanStatementsRepo, storesRepo, type Tx } from '@shareat/db';
import { LOAN_DOCK_STATEMENT_RULES } from '../field-rules/channel-settlements';
import { postEntry } from '../ledger/post-entry';
import { reverseEntry } from '../ledger/reverse-entry';
import { loanSchedule, splitSettlementLeg } from '../loans/interest';
import { capAuditText } from '../shared/audit-text';
import { assertFieldRules } from '../shared/field-rules-assert';
import { loanCheckForDay } from './loan-check';
import { intakeRefusal } from './refusal';
import { authorizeWith } from './review';
import { groupedMoney, plainDate } from './text';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_TYPE = 'loan_dock_statement';
const NOT_ADMIN = 'Only an administrator can record, or reverse, a loan payment taken from another store.';
const refused = (sentence: string) => intakeRefusal('LOAN_OVERRIDE_REFUSED', sentence);

/** A unique violation (23505) on the one-live-statement-per-loan/store/day index, however deep the driver wrapped it. */
function isLiveKeyRace(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 4; i++, e = (e as { cause?: unknown }).cause) {
    const x = e as { code?: string; constraint_name?: string };
    if (x.code === '23505' && x.constraint_name === 'settlement_loan_statements_live_key') return true;
  }
  return false;
}

export interface LoanDockOffer {
  loanId: string;
  loanName: string;
  ownerStoreId: string;
  /** what would be recorded: expected minus files for this loan and date (never typed) */
  amount: Money;
  /** the stores of the org other than the loan's own that hold no Grab file for the date */
  stores: { storeId: string; storeName: string }[];
}

export interface LoanDockRecorded {
  id: string;
  loanId: string;
  payingStoreId: string;
  payingStoreName: string;
  amount: Money;
  recordedByName: string | null;
  reason: string;
}

/** What the shortfall of one loan on one date is, or why there is none. `amount` is expected minus files, counting statements already in force. */
async function shortfallOf(tx: Tx, actor: Actor, loanId: string, date: string): Promise<{ amount: Money } | { problem: string }> {
  const { result } = await loanCheckForDay(tx, actor, date);
  const loan = result.byLoan.find((l) => l.loanId === loanId);
  if (!loan) return { problem: 'This loan has no payment expected on that day.' };
  const short = toCentavos(loan.expected) - toCentavos(loan.allocated);
  if (result.status !== 'mismatch' || toCentavos(result.total) >= toCentavos(result.expected) || short <= 0n) {
    return { problem: "This day's loan check is not short, so there is no part of the payment to record from another store." };
  }
  return { amount: fromCentavos(short) };
}

/** Does the actor hold the capability at this store? A panel hides what its viewer cannot do, it never throws for it. */
async function mayAt(tx: Tx, actor: Actor, storeId: string): Promise<boolean> {
  return can(tx, actor, 'edit_loan_repayment_amount', { storeId });
}

/**
 * What the day screen shows in the Grab loan section: one offer per loan whose payment is short on this date (with the stores that could have paid it), and the
 * statements in force. Offers and rows appear only for a viewer who holds `edit_loan_repayment_amount` at the loan's own store.
 */
export async function loanDockPanel(tx: Tx, actor: Actor, date: string): Promise<{ offers: LoanDockOffer[]; recorded: LoanDockRecorded[] }> {
  const orgId = actor.orgId;
  const live = await settlementLoanStatementsRepo.liveOnDate(tx, orgId, date);
  const { result } = await loanCheckForDay(tx, actor, date);
  const stores = await storesRepo.listForOrg(tx, orgId);
  const offers: LoanDockOffer[] = [];
  if (result.status === 'mismatch' && toCentavos(result.total) < toCentavos(result.expected)) {
    for (const l of result.byLoan) {
      const short = toCentavos(l.expected) - toCentavos(l.allocated);
      if (short <= 0n || !(await mayAt(tx, actor, l.ownerStoreId))) continue;
      const candidates: { storeId: string; storeName: string }[] = [];
      for (const s of stores) {
        if (s.id === l.ownerStoreId) continue;
        if (live.some((x) => x.loanId === l.loanId && x.payingStoreId === s.id)) continue;
        if (await settlementLoanStatementsRepo.storeHasGrabFileForDate(tx, orgId, s.id, date)) continue;
        candidates.push({ storeId: s.id, storeName: s.name });
      }
      offers.push({ loanId: l.loanId, loanName: l.loanName, ownerStoreId: l.ownerStoreId, amount: fromCentavos(short), stores: candidates });
    }
  }
  const recorded: LoanDockRecorded[] = [];
  for (const x of live) {
    const loan = await loansRepo.getById(tx, orgId, x.loanId);
    if (!loan || !(await mayAt(tx, actor, loan.storeId))) continue;
    recorded.push({ id: x.id, loanId: x.loanId, payingStoreId: x.payingStoreId, payingStoreName: x.payingStoreName, amount: x.amount, recordedByName: x.createdByName, reason: x.reason });
  }
  return { offers, recorded };
}

export interface RecordLoanDockResult {
  statementId: string;
  entryId: string;
  amount: Money;
}

/**
 * Records that part of a loan's payment on `date` was taken from another store's payout. Refuses unless (a) the day's company-wide check is short, (b) the paying store
 * is not the loan's own, (c) the paying store has no Grab file for the day, (d) no statement is in force for the same loan, store and date. The amount is computed here.
 * `confirmedAmount` (optional) is the figure the person was shown: when it no longer equals the computed one the action refuses instead of recording another amount.
 */
export async function recordLoanDockStatement(
  tx: Tx,
  actor: Actor,
  input: { loanId: string; payingStoreId: string; date: string; reason: string; confirmedAmount?: string },
): Promise<RecordLoanDockResult> {
  const orgId = actor.orgId;
  // the gate comes first, at the LOAN's own store, so a forged call by a manager or staff member learns nothing
  const loan = UUID_SHAPE.test(input.loanId) ? await loansRepo.getById(tx, orgId, input.loanId) : undefined;
  if (!loan) {
    await authorizeWith(tx, actor, 'edit_loan_repayment_amount', undefined, NOT_ADMIN);
    throw refused('The loan was not found.');
  }
  await authorizeWith(tx, actor, 'edit_loan_repayment_amount', loan.storeId, NOT_ADMIN);
  const typed = (input.reason ?? '').trim();
  const reason = assertFieldRules(LOAN_DOCK_STATEMENT_RULES, { reason: typed }).reason ?? typed;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw refused('Pick the date of the payment.');

  // R2 (b)
  if (input.payingStoreId === loan.storeId) throw refused("The loan's own store cannot be the store it was taken from. Its own file covers its own part.");
  const paying = UUID_SHAPE.test(input.payingStoreId) ? await storesRepo.getById(tx, orgId, input.payingStoreId) : undefined;
  if (!paying) throw refused('That store was not found.');

  // Locks: the store pair (a 1250/2150 pair), then the loan row (a payment lowers its principal), both before the reads below.
  await advisoryLocksRepo.lockInterStorePair(tx, loan.storeId, paying.id);
  await loansRepo.lockForPayment(tx, orgId, loan.id);

  // R2 (c)
  if (await settlementLoanStatementsRepo.storeHasGrabFileForDate(tx, orgId, paying.id, input.date)) {
    throw refused(`${paying.name}'s payout file for this day is loaded. Use it instead.`);
  }
  // R2 (d)
  if ((await settlementLoanStatementsRepo.liveOnDate(tx, orgId, input.date)).some((x) => x.loanId === loan.id && x.payingStoreId === paying.id)) {
    throw refused(`A statement for ${paying.name} on this loan and day is already recorded. Reverse it first to record another.`);
  }
  // the loan's own store must have its Grab file for the day, or the whole expected amount would look short and be docked from the other store
  if (!(await settlementLoanStatementsRepo.storeHasGrabFileForDate(tx, orgId, loan.storeId, input.date))) {
    const ownerName = (await storesRepo.getById(tx, orgId, loan.storeId))?.name ?? 'The loan store';
    throw refused(`Load ${ownerName}'s Grab file for ${plainDate(input.date)} first.`);
  }
  // R2 (a), and the amount: expected minus files, never typed
  const short = await shortfallOf(tx, actor, loan.id, input.date);
  if ('problem' in short) throw refused(short.problem);
  const amount = short.amount;
  if (input.confirmedAmount !== undefined) {
    let shown: Money;
    try {
      shown = money(input.confirmedAmount);
    } catch {
      throw refused('The amount shown is not a valid figure. Look at the day again.');
    }
    if (toCentavos(shown) !== toCentavos(amount)) {
      throw refused(`The amount to record is now ₱${groupedMoney(amount)}, not ₱${groupedMoney(shown)}. Look at the day again.`);
    }
  }

  const channel = await settlementLoanStatementsRepo.grabChannelOfStore(tx, orgId, paying.id);
  if (!channel) throw refused(`${paying.name} has no Grab channel set up yet, so its share cannot be recorded. Set the channel up for that store first.`);
  const codes = await moneyTransfersRepo.storeCodes(tx, orgId, [loan.storeId, paying.id]);
  const loanStoreCode = codes.get(loan.storeId);
  const payingCode = codes.get(paying.id);
  if (!loanStoreCode || !payingCode) throw refused('Both stores need a store code to be recorded against each other.');

  // Principal and interest by the SAME schedule function the settlement legs use, cumulative from the ledger (loans/interest.ts), never `recordLoanPayment`'s method.
  const before = await loansRepo.positionOf(tx, orgId, loan.id);
  const split = splitSettlementLeg(
    loanSchedule(loan), toCentavos(amount),
    toCentavos(money(before.principalPaid)) + toCentavos(money(before.interestPaid)), toCentavos(money(before.interestPaid)),
  );
  const memo = `Loan ${loan.name}: ₱${groupedMoney(amount)} taken from ${paying.name}'s payout on ${plainDate(input.date)}`;
  const id = randomUUID();
  const posted = await postEntry(tx, {
    orgId,
    entryDate: input.date,
    sourceType: SOURCE_TYPE,
    sourceId: id,
    idempotencyKey: `loan_dock_statement:${id}:post`,
    memo,
    postedBy: actor.personId,
    lines: [
      ...(split.principal > 0n ? [{ accountCode: loansRepo.LOAN_LIABILITY_CODE, storeId: loan.storeId, debit: fromCentavos(split.principal), partyType: 'loan', partyId: loan.id, lineMemo: `Loan repayment — ${memo}` }] : []),
      ...(split.interest > 0n ? [{ accountCode: loansRepo.INTEREST_EXPENSE_CODE, storeId: loan.storeId, debit: fromCentavos(split.interest), partyType: 'loan', partyId: loan.id, lineMemo: `Loan interest — ${memo}` }] : []),
      { accountCode: channelSettlementsRepo.DUE_TO_STORE_CODE, storeId: loan.storeId, credit: amount, partyType: 'store', partyId: payingCode, lineMemo: `Due to ${payingCode} — they paid our loan` },
      { accountCode: channelSettlementsRepo.DUE_FROM_STORE_CODE, storeId: paying.id, debit: amount, partyType: 'store', partyId: loanStoreCode, lineMemo: `Due from ${loanStoreCode} — their loan repaid out of this payout` },
      { accountCode: channelSettlementsRepo.CHANNEL_RECEIVABLE_CODE, storeId: paying.id, credit: amount, partyType: 'channel', partyId: channel.id, lineMemo: memo },
    ],
  });
  try {
    await settlementLoanStatementsRepo.insert(tx, orgId, { id, loanId: loan.id, payingStoreId: paying.id, settlementDate: input.date, amount, reason, journalEntryId: posted.entryId, createdBy: actor.personId });
  } catch (err) {
    if (isLiveKeyRace(err)) throw refused('Already recorded for this loan, store and date.');
    throw err;
  }
  await auditLogRepo.append(tx, orgId, {
    actorPersonId: actor.personId,
    action: 'settlement_loan.dock_statement_recorded',
    storeId: loan.storeId,
    entityId: id,
    before: null,
    after: { loanId: loan.id, payingStoreId: paying.id, date: input.date, amount, reason: capAuditText(reason), entryId: posted.entryId },
    source: 'web',
  });
  return { statementId: id, entryId: posted.entryId, amount };
}

/**
 * Reverses a statement: the exact opposite entry, and the statement stops counting. Refused while ANY store has a BOOKED Grab day on that date that docks
 * a loan (the check is company-wide): that day matched the check only because of this statement, and a booked day cannot be reopened from here (it is voided from the settlements screen first).
 */
export async function reverseLoanDockStatement(tx: Tx, actor: Actor, input: { id: string; reason: string }): Promise<{ reversalEntryId: string }> {
  const orgId = actor.orgId;
  const seen = UUID_SHAPE.test(input.id) ? await settlementLoanStatementsRepo.getById(tx, orgId, input.id) : undefined;
  if (!seen) {
    await authorizeWith(tx, actor, 'edit_loan_repayment_amount', undefined, NOT_ADMIN);
    throw refused('That statement was not found.');
  }
  const loan = await loansRepo.getById(tx, orgId, seen.loanId);
  if (!loan) throw refused('The loan was not found.');
  await authorizeWith(tx, actor, 'edit_loan_repayment_amount', loan.storeId, NOT_ADMIN);
  const typed = (input.reason ?? '').trim();
  const reason = assertFieldRules(LOAN_DOCK_STATEMENT_RULES, { reason: typed }).reason ?? typed;

  await advisoryLocksRepo.lockInterStorePair(tx, loan.storeId, seen.payingStoreId);
  await loansRepo.lockForPayment(tx, orgId, loan.id);
  const statement = await settlementLoanStatementsRepo.getById(tx, orgId, seen.id, { forUpdate: true });
  if (!statement || statement.reversalEntryId !== null) throw refused('This statement was already reversed.');
  // the loan check is company-wide, so ANY store's booked Grab day with a loan deduction on this date may have leaned on the statement
  const booked = [...new Set((await settlementLoanStatementsRepo.bookedLoanDaysOn(tx, orgId, statement.settlementDate)).map((d) => d.storeName))];
  if (booked.length > 0) {
    throw refused(booked.length === 1 ? `${booked[0]}'s day is already booked on this statement. Reverse the day first.` : `The days of ${booked.join(' and ')} are already booked on this statement. Reverse those days first.`);
  }
  const reversed = await reverseEntry(tx, {
    entryId: statement.journalEntryId,
    reason: `Loan-dock statement reversed: ${reason}`,
    reversalDate: await manilaToday(tx),
    reversedBy: actor.personId,
    idempotencyKey: `loan_dock_statement:${statement.id}:reverse`,
  });
  if (!(await settlementLoanStatementsRepo.markReversed(tx, orgId, statement.id, reversed.reversalEntryId))) throw refused('This statement was already reversed.');
  await auditLogRepo.append(tx, orgId, {
    actorPersonId: actor.personId,
    action: 'settlement_loan.dock_statement_reversed',
    storeId: loan.storeId,
    entityId: statement.id,
    before: { loanId: statement.loanId, payingStoreId: statement.payingStoreId, date: statement.settlementDate, amount: statement.amount, entryId: statement.journalEntryId },
    after: { reversalEntryId: reversed.reversalEntryId, reason: capAuditText(reason) },
    source: 'web',
  });
  return { reversalEntryId: reversed.reversalEntryId };
}
