/**
 * T-678 - salary advance: a cashier or manager hands cash to a colleague, records it in the same breath, and payroll takes it back.
 * Spec: C:\shareat\678-spec.md "Ian's answers, 5 Dec - FINAL RULINGS" R1-R7; bible row 525. Posting: docs/POSTING-PATTERNS.md `salary_advance.disbursement`.
 *
 * ```
 * disbursement  Dr 1230 Advances to employees (party = the colleague)   Cr the money account (1110 cashier till, or the chosen account)
 * cash repaid   Dr the receiving money account                          Cr 1230 (party = the colleague)
 * void          the exact reversal of the disbursement (reverseEntry)
 * payroll       Dr 6100 ... Cr 1230   (payroll's own posting; the amount comes from the box on the run preview, R7)
 * ```
 * Pure balance sheet, never P&L. NOT routed through 1120 (the cash-request float).
 *
 * There is NO approval step (Ian, 5 Dec: "Never, like old ERP"): whoever holds `record_salary_advance` at the store pays the cash and records it at once.
 * What is judged instead, in the same transaction: the colleague is not yourself (admin may), the money account is yours to draw from (the cashier till for any holder; an office or bank
 * account needs manager rights), and the store's policy (max per advance, max owed per person, allowed weekdays; blank = no limit). Over a limit a cashier is refused; a manager or
 * admin may go past it with a reason, audited as `salary_advance.override` (v1 let an admin pass in silence). "Manager rights" = `approve_expense` at the store (the same line cash-request
 * release draws), which an admin holds by role.
 *
 * Staff never see a colleague's advances (bible section 12 landmine 18): the person history is for the person themself and for manager rights; the cashier's own screen shows the form only.
 */
import { authorize, can, isAdministrative, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { ZERO, add, compare, formatMoney, money, subtract, type Money } from '@shareat/core/money';
import { accessRepo, auditLogRepo, cashRequestsRepo, deductionAgreementsRepo, journalRepo, moneyAccountsRepo, salaryAdvancesRepo, statutoryRepo, storesRepo, type Tx } from '@shareat/db';
import { authorizeOtherStores, lockInterStorePairs, lockPairsOfEntries, withInterStoreLegs } from '../ledger/inter-store';
import { postEntryOnce, requireRequestId } from '../ledger/replay';
import { reverseEntry } from '../ledger/reverse-entry';
import { checkDraw, assertActiveAccount } from '../money-accounts/overdraft';
import { applyDeductionRecovery, cancelSalaryAdvanceAgreement, lockLendingPairs, planDeductionRecovery, recoveryCreditLines, recordSalaryAdvanceAgreement } from '../payroll/deduction-agreements';
import { assertPayrollMoneyAccount, payrollMoneyParty } from '../payroll';
import { parseMoneyInput } from '../shared/money-input';
import { refuse } from '../shared/refusal';
import { capAuditText } from '../shared/audit-text';
import { WAIT_ADVANCE } from '../replay/constants';
import { assertFieldRules } from '../shared/field-rules-assert';
import { SALARY_ADVANCE_POLICY_RULES, SALARY_ADVANCE_RECORD_RULES, SALARY_ADVANCE_REPAY_RULES, SALARY_ADVANCE_VOID_RULES } from '../field-rules/salary-advances';

export const SALARY_ADVANCE_ACCOUNT_CODE = '1230';
/** A reason (and an override or void reason) has to say something real: the database CHECK holds the same length. */
export const SALARY_ADVANCE_REASON_MIN = 8;

const WEEKDAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export interface SalaryAdvancePolicy {
  /** null = no limit */
  readonly maxPerAdvance: Money | null;
  readonly maxOwed: Money | null;
  /** 0 = Sunday ... 6 = Saturday; null = any day */
  readonly allowedWeekdays: readonly number[] | null;
  /** true once a manager saved the policy at this store (false = nothing set: "No limit set") */
  readonly set: boolean;
}

function reasonOf(raw: unknown, what: string, fn: string): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text.length < SALARY_ADVANCE_REASON_MIN) {
    throw refuse(`${fn}: ${what} too short`, `${what} has to say what it is for, at least ${SALARY_ADVANCE_REASON_MIN} letters.`);
  }
  return text;
}

function weekdayOf(businessDate: string): number {
  return new Date(`${businessDate}T00:00:00Z`).getUTCDay();
}

/** The policy in force at a store. A store that never saved one has no limits. Readable by anyone who may record an advance there or manage the store. */
export async function getSalaryAdvancePolicy(tx: Tx, orgId: string, storeId: string): Promise<SalaryAdvancePolicy> {
  const row = await salaryAdvancesRepo.getPolicy(tx, orgId, storeId);
  if (!row) return { maxPerAdvance: null, maxOwed: null, allowedWeekdays: null, set: false };
  return {
    maxPerAdvance: row.maxPerAdvance === null ? null : money(row.maxPerAdvance),
    maxOwed: row.maxOwed === null ? null : money(row.maxOwed),
    allowedWeekdays: row.allowedWeekdays,
    set: true,
  };
}

/** The same, behind the gate a screen needs: a person who may manage the store's settings or record advances there. */
export async function readSalaryAdvancePolicy(tx: Tx, actor: Actor, storeId: string): Promise<SalaryAdvancePolicy> {
  if (!(await can(tx, actor, 'manage_store_settings', { storeId }))) await authorize(tx, actor, 'record_salary_advance', { storeId });
  return getSalaryAdvancePolicy(tx, actor.orgId, storeId);
}

function limitInput(raw: unknown, what: string): Money | null {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
  const value = parseMoneyInput(String(raw), `setSalaryAdvancePolicy: ${what}`, what);
  if (compare(value, ZERO) <= 0) throw refuse(`setSalaryAdvancePolicy: ${what} is not above zero`, `${what} has to be more than zero, or left blank for no limit.`);
  return value;
}

/** R3: save a store's limits (blank = no limit). `manage_store_settings` at the store first; one audit row with before and after. */
export async function setSalaryAdvancePolicy(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; maxPerAdvance: unknown; maxOwed: unknown; allowedWeekdays: readonly number[] | null },
): Promise<SalaryAdvancePolicy> {
  await authorize(tx, actor, 'manage_store_settings', { storeId: input.storeId });
  assertFieldRules(SALARY_ADVANCE_POLICY_RULES, { maxPerAdvance: typeof input.maxPerAdvance === 'string' ? input.maxPerAdvance : '', maxOwed: typeof input.maxOwed === 'string' ? input.maxOwed : '' });
  const maxPerAdvance = limitInput(input.maxPerAdvance, 'The most for one advance');
  const maxOwed = limitInput(input.maxOwed, 'The most a person may owe');
  let days: number[] | null = null;
  if (input.allowedWeekdays !== null) {
    days = [...new Set(input.allowedWeekdays)].sort((a, b) => a - b);
    if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw refuse('setSalaryAdvancePolicy: bad weekday', 'Pick days of the week from the list.');
    if (days.length === 0 || days.length === 7) days = null; // none ticked or every day ticked both mean "any day"
  }
  const before = await getSalaryAdvancePolicy(tx, actor.orgId, input.storeId);
  const shape = (p: { maxPerAdvance: Money | null; maxOwed: Money | null; allowedWeekdays: readonly number[] | null }) => ({
    maxPerAdvance: p.maxPerAdvance === null ? null : String(p.maxPerAdvance),
    maxOwed: p.maxOwed === null ? null : String(p.maxOwed),
    allowedWeekdays: p.allowedWeekdays === null ? null : [...p.allowedWeekdays],
  });
  const { id } = await salaryAdvancesRepo.upsertPolicy(tx, { orgId: actor.orgId, storeId: input.storeId, maxPerAdvance, maxOwed, allowedWeekdays: days, updatedBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'salary_advance_policy.set',
    storeId: input.storeId,
    entityId: id,
    before: before.set ? shape(before) : null,
    after: shape({ maxPerAdvance, maxOwed, allowedWeekdays: days }),
    source: 'web',
  });
  return { maxPerAdvance, maxOwed, allowedWeekdays: days, set: true };
}

/** What a person owes on 1230 right now (every charge, not only advances), from the ledger. */
async function owedOn1230(tx: Tx, orgId: string, personId: string): Promise<Money> {
  const owed = money(await deductionAgreementsRepo.balanceOn1230(tx, orgId, personId));
  return compare(owed, ZERO) > 0 ? owed : ZERO;
}

export interface RecordSalaryAdvanceInput {
  storeId: string;
  personId: string;
  amount: string;
  reason: string;
  moneyAccountId: string;
  /** minted once per render of the form (a double submit finds the first advance instead of paying twice) */
  requestId: string;
  /** a manager or admin going past a store limit: why (audited). Ignored when no limit is passed. */
  overrideReason?: string | null;
}

export interface RecordSalaryAdvanceResult {
  advanceId: string;
  entryId: string;
  agreementId: string | null;
  /** true when this call found the advance a first submit already recorded */
  replayed: boolean;
  /** the till-would-go-short note (a cashier drawer warns; an office account refuses) */
  warning?: string;
  /** the limits that were passed with a manager's reason, in plain words */
  overridden: string[];
}

/**
 * R1/R2/R3: pay a colleague cash and record it. One transaction: the journal entry, the advance row and the deduction agreement.
 * `opts` is for the v1 replay ONLY (T-777 S7): the past day it happened, used everywhere today would be. `cashRequestId` (S6): the cash came out of that float, so the
 * staff cash account is allowed and the credit is Cr 1120 with the REQUEST as party, judged against what the float still holds.
 */
export async function recordSalaryAdvance(tx: Tx, actor: Actor, input: RecordSalaryAdvanceInput, opts?: { readonly businessDate: string; readonly cashRequestId?: string }): Promise<RecordSalaryAdvanceResult> {
  const fn = 'recordSalaryAdvance';
  const storeId = input.storeId;
  await authorize(tx, actor, 'record_salary_advance', { storeId });
  const requestId = requireRequestId(fn, input.requestId);
  assertFieldRules(SALARY_ADVANCE_RECORD_RULES, { personId: input.personId, amount: input.amount, reason: input.reason, moneyAccountId: input.moneyAccountId });

  // A double submit: the first advance is the answer. (Checked before anything else is judged, so a retry after a limit changed still succeeds.)
  const first = await salaryAdvancesRepo.findByRequest(tx, actor.orgId, requestId);
  if (first) {
    if (first.personId !== input.personId || first.storeId !== storeId) {
      throw refuse(`${fn}: request id reused for a different advance`, 'This form is out of date. Reload the page and try again.');
    }
    return { advanceId: first.id, entryId: first.journalEntryId, agreementId: null, replayed: true, overridden: [] };
  }

  const amount = parseMoneyInput(input.amount, `${fn}: the amount`, 'The amount');
  if (compare(amount, ZERO) <= 0) throw refuse(`${fn}: amount not above zero`, 'The amount has to be more than zero.');
  const reason = reasonOf(input.reason, 'The reason', fn);

  const managerRights = await can(tx, actor, 'approve_expense', { storeId });
  const role = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
  // R2: for ANOTHER person only; self is refused unless admin (v1's rule, bible section 16.6's self-dealing line).
  if (input.personId === actor.personId && !isAdministrative(role)) {
    throw refuse(`${fn}: self advance`, 'You cannot record a salary advance for yourself. Ask a manager to do it.');
  }

  const store = await storesRepo.getById(tx, actor.orgId, storeId);
  if (!store) throw refuse(`${fn}: unknown store`, 'That store could not be found.');
  if (!(await salaryAdvancesRepo.hasOpenEmployment(tx, actor.orgId, input.personId, storeId, opts?.businessDate))) {
    throw refuse(`${fn}: not staff of this store`, 'That person does not work at this store, so a salary advance cannot be recorded for them here.');
  }

  // The money account: active, not a staff float. Same store: cashier till for any holder, office/bank needs manager rights.
  // Another store: needs BOTH manager rights here AND transfer_funds at the account's store (posts balanced 1250/2150 legs via withInterStoreLegs).
  const account = await moneyAccountsRepo.getById(tx, actor.orgId, input.moneyAccountId);
  // An unknown id and another store's account you may not draw on get ONE sentence, judged before anything else is said about the account (no existence oracle).
  const crossStore = !!account && account.storeId !== storeId;
  if (!account || (crossStore && !(managerRights && (await can(tx, actor, 'transfer_funds', { storeId: account.storeId }))))) {
    throw refuse(`${fn}: unknown money account, or another store's without transfer_funds`, 'That money account could not be found.');
  }
  assertActiveAccount(account, fn);
  const floatId = opts?.cashRequestId;
  if (!floatId) assertPayrollMoneyAccount(account, fn); // not the staff float (1120): that belongs to one person through a cash request
  else if (account.glAccountCode !== '1120' || crossStore) throw refuse(`${fn}: a float advance must come from this store's staff cash account`, "A cash request can only be paid from its store's staff cash account.");
  const isTill = account.custodian === 'cashier' && account.glAccountCode === '1110';
  if (!crossStore && !isTill && !floatId && !managerRights) {
    throw refuse(`${fn}: only the cashier till without manager rights`, 'Only a manager can pay an advance from the office or a bank account. Pay it from the cashier till.');
  }
  // DEF-943: a cross-store advance posts 1250/2150, so the store-pair lock comes FIRST - before the person lock and the account draw lock (the order every other inter-store writer keeps).
  if (crossStore) await lockInterStorePairs(tx, [[storeId, account.storeId]]);

  // The float's request row is locked before anything about it is read, as every other spend of a float does.
  const [float] = floatId ? await cashRequestsRepo.lockForSpend(tx, actor.orgId, [floatId]) : [];
  if (floatId) {
    if (!float || float.status !== 'released' || float.storeId !== storeId) throw refuse(`${fn}: cash request ${floatId} is not an open float of this store`, 'That cash request is no longer open at this store.');
    const left = money((await cashRequestsRepo.floatPositionOf(tx, actor.orgId, floatId)).outstanding);
    if (compare(amount, left) > 0) throw refuse(`${fn}: the float holds ${left}`, `That cash request has ${formatMoney(left)} left, and this advance is ${formatMoney(amount)}.`);
  }

  // The person row lock: two advances for one person run one after the other, so the second reads a balance that includes the first.
  await statutoryRepo.lockPersons(tx, actor.orgId, [input.personId]);

  // R3: the store's limits, judged on the server date (the replay: on the v1 day). Blank = no limit.
  const today = opts?.businessDate ?? toBusinessDate();
  const policy = await getSalaryAdvancePolicy(tx, actor.orgId, storeId);
  const broken: string[] = [];
  if (policy.maxPerAdvance !== null && compare(amount, policy.maxPerAdvance) > 0) {
    broken.push(`one advance is limited to ${formatMoney(policy.maxPerAdvance)} at this store`);
  }
  if (policy.maxOwed !== null) {
    const owed = await owedOn1230(tx, actor.orgId, input.personId);
    if (compare(add(owed, amount), policy.maxOwed) > 0) broken.push(`a person may owe the store at most ${formatMoney(policy.maxOwed)} in total (what they already owe counts)`);
  }
  if (policy.allowedWeekdays !== null && !policy.allowedWeekdays.includes(weekdayOf(today))) {
    broken.push(`advances are only given on ${policy.allowedWeekdays.map((d) => WEEKDAY_NAME[d]).join(', ')}`);
  }
  let overrideReason: string | null = null;
  if (broken.length > 0) {
    if (!managerRights) {
      throw refuse(`${fn}: over the store limit (${broken.join('; ')})`, `This advance is not allowed: ${broken.join('; ')}. Ask a manager.`);
    }
    const typed = typeof input.overrideReason === 'string' ? input.overrideReason.trim() : '';
    if (typed.length < SALARY_ADVANCE_REASON_MIN) {
      throw refuse(
        `${fn}: over the store limit and no override reason (${broken.join('; ')})`,
        `This is over the store's limit: ${broken.join('; ')}. To go ahead anyway, write why in the box for the reason to go past the limit.`,
      );
    }
    overrideReason = typed;
  }

  // The cash leaves: a cashier drawer warns when it would go short, an office or bank account refuses (bible row 154).
  const warning = floatId ? undefined : await checkDraw(tx, actor.orgId, account, amount, fn);

  const memo = `Salary advance — ${reason}`;
  const posted = await postEntryOnce(tx, {
    orgId: actor.orgId,
    entryDate: today,
    sourceType: 'salary_advance',
    sourceId: requestId,
    idempotencyKey: `salary-advance:${requestId}:disburse`,
    memo,
    postedBy: actor.personId,
    lines: await withInterStoreLegs(tx, actor.orgId, {
      owingStoreId: storeId,
      memo,
      lines: [
        { accountCode: SALARY_ADVANCE_ACCOUNT_CODE, storeId, debit: amount, partyType: 'employee' as const, partyId: input.personId },
        { accountCode: account.glAccountCode, storeId: account.storeId, credit: amount, ...(floatId ? { partyType: 'cash_request' as const, partyId: floatId } : payrollMoneyParty(account)) },
      ],
    }),
  });

  const { id: advanceId } = await salaryAdvancesRepo.insertAdvance(tx, {
    orgId: actor.orgId,
    storeId,
    personId: input.personId,
    amount,
    reason,
    moneyAccountId: account.id,
    requestId,
    journalEntryId: posted.entryId,
    overrideReason,
    recordedBy: actor.personId,
  });
  const { id: agreementId } = await recordSalaryAdvanceAgreement(tx, actor, { personId: input.personId, storeId, sourceEntryId: posted.entryId, amount, reason, on: today });

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'salary_advance.recorded',
    storeId,
    entityId: advanceId,
    before: null,
    after: { personId: input.personId, amount: String(amount), moneyAccountId: account.id, entryId: posted.entryId, reason: capAuditText(reason) },
    source: 'web',
  });
  if (overrideReason !== null) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'salary_advance.override',
      storeId,
      entityId: advanceId,
      before: null,
      after: { limits: broken, amount: String(amount), reason: capAuditText(overrideReason), asAdmin: isAdministrative(role) },
      source: 'web',
    });
  }
  return { advanceId, entryId: posted.entryId, agreementId, replayed: false, overridden: broken, ...(warning ? { warning } : {}) };
}

/**
 * R4: void an advance (manager rights), only BEFORE any payroll or cash repayment recovered a centavo of it. Posts the reversal of the disbursement and closes the agreement.
 * No edits: void and record again.
 */
export async function voidSalaryAdvance(tx: Tx, actor: Actor, input: { advanceId: string; reason: string }): Promise<{ reversalEntryId: string }> {
  const fn = 'voidSalaryAdvance';
  // L9: judge the right BEFORE locking or reading any detail, and answer a missing id and a missing right in the same words (nothing to learn by probing ids).
  const peek = await salaryAdvancesRepo.getById(tx, actor.orgId, input.advanceId);
  const allowed = peek ? await can(tx, actor, 'approve_expense', { storeId: peek.storeId }) : false;
  if (!peek || !allowed) throw refuse(`${fn}: not found or not allowed`, 'That advance could not be found.');
  await authorize(tx, actor, 'approve_expense', { storeId: peek.storeId }); // passes (the peek above already refused otherwise); the named gate every write passes
  // DEF-573 A1: undoing a posting that moved another store's money moves it again - transfer_funds at every OTHER store its lines touch (a same-store advance asks nothing more).
  await authorizeOtherStores(tx, actor, { lines: await journalRepo.findLinesForEntryWithAccountCodes(tx, peek.journalEntryId), documentStoreId: peek.storeId });
  // DEF-943/1032: the void reverses the 1250/2150 the record posted, so it takes the same pair lock first, before the advance row and person locks.
  await lockPairsOfEntries(tx, [peek.journalEntryId]);
  const adv = await salaryAdvancesRepo.lockById(tx, actor.orgId, input.advanceId);
  if (!adv) throw refuse(`${fn}: not found`, 'That advance could not be found.');
  // H1: a manager must not void the advance recorded FOR themself (it would wipe their own debt); admin may (the same line as recording for yourself, R2).
  if (adv.personId === actor.personId) {
    const role = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
    if (!isAdministrative(role)) throw refuse(`${fn}: own advance`, 'You cannot void an advance recorded for yourself. Ask another manager.');
  }
  assertFieldRules(SALARY_ADVANCE_VOID_RULES, { reason: input.reason });
  const reason = reasonOf(input.reason, 'The reason for voiding', fn);
  if (adv.status !== 'paid') throw refuse(`${fn}: it is ${adv.status}`, 'That advance has already been voided.');
  // T-415 ruling 4, as for an expense and a supplier payment: a void puts float money back on its request, so that request must still be open.
  const floatIds = (await journalRepo.findLinesForEntryWithAccountCodes(tx, adv.journalEntryId)).filter((l) => l.partyType === 'cash_request' && l.partyId).map((l) => l.partyId!);
  for (const req of await cashRequestsRepo.lockForSpend(tx, actor.orgId, floatIds)) {
    if (req.status !== 'released') throw refuse(`${fn}: cash request ${req.id} is ${req.status}`, `The cash request this advance was paid from is ${req.status}, so it cannot be voided. The request must still be released.`);
  }
  // The person row lock first (payroll takes it too), THEN the recovery question, so a payroll post and this void run one after the other.
  await statutoryRepo.lockPersons(tx, actor.orgId, [adv.personId]);
  await deductionAgreementsRepo.listActiveForPerson(tx, actor.orgId, adv.personId, true);
  if (await salaryAdvancesRepo.hasLiveRecovery(tx, actor.orgId, adv.journalEntryId)) {
    throw refuse(
      `${fn}: already recovered from`,
      'Part of this advance has already been taken back (from pay or in cash), so it cannot be voided any more. Record what is left as it is repaid.',
    );
  }
  const reversal = await reverseEntry(tx, { entryId: adv.journalEntryId, reason: `Salary advance voided: ${reason}`, reversedBy: actor.personId, idempotencyKey: `salary-advance:${adv.id}:void` });
  await cancelSalaryAdvanceAgreement(tx, actor, { personId: adv.personId, storeId: adv.storeId, entryId: adv.journalEntryId, reason: `Advance voided: ${reason}` });
  const ok = await salaryAdvancesRepo.markVoided(tx, actor.orgId, adv.id, { voidedBy: actor.personId, reason, voidEntryId: reversal.reversalEntryId });
  if (!ok) throw refuse(`${fn}: changed meanwhile`, 'That advance was changed by someone else. Reload and check it.');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'salary_advance.voided',
    storeId: adv.storeId,
    entityId: adv.id,
    before: { status: 'paid', amount: adv.amount },
    after: { status: 'voided', reason: capAuditText(reason), reversalEntryId: reversal.reversalEntryId },
    source: 'web',
  });
  return { reversalEntryId: reversal.reversalEntryId };
}

/** What a person still owes on salary advances: the sum left on their live advance agreements. */
export async function advanceBalanceOf(tx: Tx, orgId: string, personId: string, onlyStoreIds?: readonly string[]): Promise<Money> {
  let owed = ZERO;
  for (const a of await deductionAgreementsRepo.listActiveForPerson(tx, orgId, personId)) {
    if (a.sourceType !== 'salary_advance' || !a.chargeLive) continue;
    if (onlyStoreIds && !onlyStoreIds.includes(a.storeId)) continue;
    const left = subtract(money(a.amount), money(a.recovered));
    if (compare(left, ZERO) > 0) owed = add(owed, left);
  }
  if (onlyStoreIds) return owed; // a narrowed view (M5) shows only what the agreements at those stores still owe
  const room = await owedOn1230(tx, orgId, personId);
  return compare(owed, room) < 0 ? owed : room;
}

/**
 * R5: the colleague pays some or all of it back in cash (manager rights). Dr the receiving money account / Cr 1230, never above what they owe on advances.
 * There is deliberately NO "zero balance" button that fakes cash into the till (v1's weakness); a write-off is a different decision and is not here.
 * `opts` is for the v1 replay ONLY (T-777 S7): the past day, and `coverUnagreed` = first pay what no agreement covers (the 31 December opening, wastage charges), then the advances.
 */
export async function recordSalaryAdvanceRepayment(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; personId: string; amount: string; moneyAccountId: string; requestId: string },
  opts?: { readonly businessDate: string; readonly coverUnagreed?: true },
): Promise<{ entryId: string; replayed: boolean }> {
  const fn = 'recordSalaryAdvanceRepayment';
  await authorize(tx, actor, 'approve_expense', { storeId: input.storeId });
  const requestId = requireRequestId(fn, input.requestId);
  assertFieldRules(SALARY_ADVANCE_REPAY_RULES, { amount: input.amount, moneyAccountId: input.moneyAccountId });
  const amount = parseMoneyInput(input.amount, `${fn}: the amount`, 'The amount paid back');
  if (compare(amount, ZERO) <= 0) throw refuse(`${fn}: amount not above zero`, 'The amount paid back has to be more than zero.');
  const account = await moneyAccountsRepo.getById(tx, actor.orgId, input.moneyAccountId);
  if (!account) throw refuse(`${fn}: unknown money account`, 'That money account could not be found.');
  if (account.storeId !== input.storeId) throw refuse(`${fn}: account of another store`, 'That money account belongs to another store. Pick one of this store’s accounts.');
  assertActiveAccount(account, fn);
  assertPayrollMoneyAccount(account, fn);

  const today = opts?.businessDate ?? toBusinessDate();
  // DEF-943: lock order is person, then store pair, then agreements (the order `postPayRun` takes them in, whose preview locks the people first); the credit goes to whichever store lent the advance.
  await statutoryRepo.lockPersons(tx, actor.orgId, [input.personId]);
  await lockLendingPairs(tx, actor.orgId, input.storeId, [input.personId], today);
  const key = `salary-advance:${requestId}:repay`;
  // Judged BEFORE the post (a retry of an already-posted repayment is let through to the replay answer below).
  const earlier = await journalRepo.findEntryByIdempotencyKey(tx, actor.orgId, key);
  const cover = opts?.coverUnagreed ? await coverOf(tx, actor.orgId, input.personId, input.storeId, today) : null;
  if (cover && earlier) return sameAsPosted(tx, earlier, { entryDate: today, amount, personId: input.personId, account }, fn);
  const owed = cover ? cover.available : await advanceBalanceOf(tx, actor.orgId, input.personId);
  if (cover && compare(amount, owed) > 0) {
    throw refuse(`${fn}: more than owed`, `${WAIT_ADVANCE}: v1 took ${formatMoney(amount)} back, but v2 shows only ${formatMoney(owed)} owed`);
  }
  if (!earlier && compare(amount, owed) > 0) {
    throw refuse(`${fn}: more than owed on advances`, `That is more than the ${formatMoney(owed)} this person still owes on salary advances.`);
  }
  // ⭐ T-710 F1: the credit goes to the store that LENT it (oldest advance first), however many stores that is. The cash stays here; a pair of
  // 1250 (at the lender, due from this store) / 2150 (here, due to the lender) records whose money it now is. Same-store: the two lines as always.
  const memo = 'Salary advance paid back in cash';
  const unagreed = !cover ? ZERO : compare(cover.uncovered, amount) < 0 ? cover.uncovered : amount;
  const onAdvances = subtract(amount, unagreed);
  const plan = earlier ? [] : await planDeductionRecovery(tx, actor.orgId, input.personId, onAdvances, today, undefined, { advance: onAdvances, other: ZERO });
  const taken = compare(unagreed, ZERO) > 0 ? [{ agreementId: '', storeId: input.storeId, amount: unagreed }, ...plan] : plan;
  const credits = earlier ? [{ accountCode: SALARY_ADVANCE_ACCOUNT_CODE, storeId: input.storeId, credit: amount, partyType: 'employee', partyId: input.personId }] : recoveryCreditLines(taken, input.personId);
  const already = await postEntryOnce(tx, {
    orgId: actor.orgId,
    entryDate: today,
    sourceType: 'salary_advance_repayment',
    sourceId: requestId,
    idempotencyKey: key,
    memo,
    postedBy: actor.personId,
    lines: await withInterStoreLegs(tx, actor.orgId, {
      owingStoreId: input.storeId,
      memo,
      lines: [{ accountCode: account.glAccountCode, storeId: input.storeId, debit: amount, ...payrollMoneyParty(account) }, ...credits],
    }),
  });
  if (!already.created) return { entryId: already.entryId, replayed: true };
  // H3: cash paid back on advances is spent on the salary_advance agreements only (never on an older shortage agreement).
  await applyDeductionRecovery(tx, actor.orgId, input.personId, already.entryId, onAdvances, today, undefined, { advance: onAdvances, other: ZERO }, plan);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'salary_advance.repaid_cash',
    storeId: input.storeId,
    entityId: already.entryId,
    before: { owed: String(owed) },
    after: { personId: input.personId, amount: String(amount), moneyAccountId: account.id },
    source: 'web',
  });
  return { entryId: already.entryId, replayed: false };
}

/**
 * T-777 S7 ruling 3. `uncovered` = the person's 1230 at this store less what their live agreements here still hold (never below zero). `available` = that plus the advance
 * agreements signed by `on`, never more than the whole 1230 balance.
 */
async function coverOf(tx: Tx, orgId: string, personId: string, storeId: string, on: string): Promise<{ uncovered: Money; available: Money }> {
  const leftOf = (a: { amount: string; recovered: string }) => {
    const left = subtract(money(a.amount), money(a.recovered));
    return compare(left, ZERO) > 0 ? left : ZERO;
  };
  const here = (await deductionAgreementsRepo.listActiveForPerson(tx, orgId, personId))
    .filter((a) => a.chargeLive && a.storeId === storeId)
    .reduce<Money>((sum, a) => add(sum, leftOf(a)), ZERO);
  const atStore = subtract(money(await deductionAgreementsRepo.balanceOn1230(tx, orgId, personId, storeId)), here);
  const uncovered = compare(atStore, ZERO) > 0 ? atStore : ZERO;
  const advances = (await deductionAgreementsRepo.listActiveForPerson(tx, orgId, personId, false, on))
    .filter((a) => a.chargeLive && a.sourceType === 'salary_advance')
    .reduce<Money>((sum, a) => add(sum, leftOf(a)), ZERO);
  const total = add(uncovered, advances);
  const room = await owedOn1230(tx, orgId, personId);
  return { uncovered, available: compare(total, room) < 0 ? total : room };
}

/** A replayed repayment that is already posted: the same day, person, amount and receiving account is the answer; anything else was a different record. */
async function sameAsPosted(
  tx: Tx,
  earlier: { id: string; entryDate: string },
  wanted: { entryDate: string; amount: Money; personId: string; account: { id: string; glAccountCode: string } },
  fn: string,
): Promise<{ entryId: string; replayed: boolean }> {
  const lines = await journalRepo.findLinesForEntryWithAccountCodes(tx, earlier.id);
  const received = lines
    .filter((l) => l.accountCode === wanted.account.glAccountCode && (l.partyId === null || l.partyId === wanted.account.id))
    .reduce<Money>((sum, l) => add(sum, money(l.debit)), ZERO);
  const samePerson = lines.every((l) => l.accountCode !== SALARY_ADVANCE_ACCOUNT_CODE || l.partyId === wanted.personId);
  if (String(earlier.entryDate).slice(0, 10) !== wanted.entryDate || !samePerson || compare(received, wanted.amount) !== 0) {
    throw refuse(`${fn}: request id already posted with different figures`, 'This was already recorded with different figures. Reload the page and try again.');
  }
  return { entryId: earlier.id, replayed: true };
}

// ---- history -----------------------------------------------------------------------------------------------------------------

export type AdvanceHistoryKind = 'advance' | 'advance_voided' | 'cash_repayment' | 'taken_from_pay' | 'pay_run_voided';

export interface AdvanceHistoryRow {
  kind: AdvanceHistoryKind;
  /** a plain sentence for the list */
  label: string;
  date: string;
  /** positive, always */
  amount: Money;
  /** only for an `advance`: the advance row, for the void button and its status */
  advanceId: string | null;
  /** only for an `advance`: Being repaid / Repaid / Voided / Paid out */
  status: string | null;
  /** only for an `advance`: what is still owed on it */
  left: Money | null;
  /** only for an `advance`: who recorded it and why */
  reason: string | null;
  overrideReason: string | null;
  recordedByName: string | null;
}

/**
 * R6: one list per person: advances, cash repayments AND payroll recoveries. The person may read their own; anyone else needs manager rights at one of the advance's stores.
 * A cashier with only `record_salary_advance` therefore cannot read a colleague's (landmine 18).
 */
export async function listSalaryAdvanceHistory(tx: Tx, actor: Actor, input: { personId: string; storeId: string }): Promise<{ rows: AdvanceHistoryRow[]; owed: Money }> {
  const own = input.personId === actor.personId; // L8: anyone may read their OWN history, with no capability at all (R6)
  if (!own) await authorize(tx, actor, 'approve_expense', { storeId: input.storeId });
  let advances = await salaryAdvancesRepo.listForPerson(tx, actor.orgId, input.personId);
  let allLines = await salaryAdvancesRepo.historyLines(tx, actor.orgId, input.personId);
  // M5: someone else's history is shown only for the stores where the reader holds the manager right (admin holds it everywhere): the advances of the person at stores the
  // reader does not manage, and every line posted there, stay out of the list.
  let visible: string[] | undefined;
  if (!own) {
    const ids = [...new Set([...advances.map((a) => a.storeId), ...allLines.map((l) => l.storeId).filter((x): x is string => !!x)])];
    visible = [];
    for (const id of ids) if (await can(tx, actor, 'approve_expense', { storeId: id })) visible.push(id);
    advances = advances.filter((a) => visible!.includes(a.storeId));
    allLines = allLines.filter((l) => l.storeId !== null && visible!.includes(l.storeId));
  }
  const byEntry = new Map(advances.map((a) => [a.journalEntryId, a] as const));
  const state = await salaryAdvancesRepo.agreementStateOfEntries(tx, actor.orgId, advances.map((a) => a.journalEntryId));
  const names = await salaryAdvancesRepo.personNames(tx, actor.orgId, advances.map((a) => a.recordedBy));
  const lines = allLines;
  const rows: AdvanceHistoryRow[] = [];
  for (const l of lines) {
    const debit = money(l.debit);
    const credit = money(l.credit);
    const base = { date: l.entryDate, advanceId: null, status: null, left: null, reason: null, overrideReason: null, recordedByName: null };
    if (l.sourceType === 'salary_advance' && compare(debit, ZERO) > 0) {
      const adv = byEntry.get(l.entryId);
      const st = state.get(l.entryId);
      const left = adv && st ? subtract(money(st.amount), money(st.recovered)) : null;
      const status = !adv ? 'Paid out' : adv.status === 'voided' ? 'Voided' : st && st.status === 'completed' ? 'Repaid' : st && compare(money(st.recovered), ZERO) > 0 ? 'Being repaid' : 'Paid out';
      rows.push({
        ...base, kind: 'advance', label: 'Salary advance paid out', amount: debit, advanceId: adv?.id ?? null, status, left: adv?.status === 'voided' ? ZERO : left,
        reason: adv?.reason ?? null, overrideReason: adv?.overrideReason ?? null, recordedByName: adv ? names.get(adv.recordedBy) ?? null : null,
      });
    } else if (l.sourceType === 'salary_advance' && compare(credit, ZERO) > 0) {
      rows.push({ ...base, kind: 'advance_voided', label: 'Advance voided (cash put back)', amount: credit });
    } else if (l.sourceType === 'salary_advance_repayment') {
      rows.push({ ...base, kind: 'cash_repayment', label: 'Paid back in cash', amount: credit });
    } else if (l.sourceType === 'payrollpayslip' && compare(credit, ZERO) > 0) {
      rows.push({ ...base, kind: 'taken_from_pay', label: 'Taken from pay', amount: credit });
    } else if (l.sourceType === 'payrollpayslip' && compare(debit, ZERO) > 0) {
      rows.push({ ...base, kind: 'pay_run_voided', label: 'Pay run voided: given back', amount: debit });
    }
  }
  return { rows, owed: await advanceBalanceOf(tx, actor.orgId, input.personId, visible) };
}

/** The store's recent advances for a manager (the list on the page). `approve_expense` at the store. */
export async function listStoreSalaryAdvances(tx: Tx, actor: Actor, storeId: string, limit = 50) {
  await authorize(tx, actor, 'approve_expense', { storeId });
  return salaryAdvancesRepo.listForStore(tx, actor.orgId, storeId, limit);
}

/** The people the form can pick: open employment at the store (yourself is left out unless admin: the server refuses it too). Needs `record_salary_advance`. */
export async function listAdvanceablePeople(tx: Tx, actor: Actor, storeId: string): Promise<{ personId: string; name: string }[]> {
  await authorize(tx, actor, 'record_salary_advance', { storeId });
  const role = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
  const all = await salaryAdvancesRepo.staffOfStore(tx, actor.orgId, storeId);
  return isAdministrative(role) ? all : all.filter((p) => p.personId !== actor.personId);
}

// ---- payroll's saved box (R7): `saveRunAdvanceAmounts` lives in ../payroll/deduction-agreements.ts (a leaf payroll may import) ----

