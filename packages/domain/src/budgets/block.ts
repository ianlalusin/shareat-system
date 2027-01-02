/**
 * T-808 - the one place a blocking budget cap refuses. Saving a draft counts what is posted and what waits; approving counts
 * what is posted (first approved, first served). The cap row is locked `FOR UPDATE`, so two expenses cannot both use the last pesos.
 * Lock order everywhere: invoice, store pairs, budget rows (by id), cash requests, money accounts.
 */
import { budgetsRepo, expensesRepo, type Tx } from '@shareat/db';
import { add, compare, formatMoney, subtract, ZERO, type Money } from '@shareat/core/money';
import { refuse } from '../shared/refusal';
import { periodKeyOf, periodLabel } from './index';

export interface BudgetFacts {
  categoryName: string;
  periodKey: string;
  cap: Money;
  posted: Money;
  /** Other drafts of the same store, category and month. */
  drafts: Money;
}

export interface BudgetEnvelope {
  storeId: string;
  categoryId: string;
  /** YYYY-MM-DD: the expense's own business date, which picks the month. */
  businessDate: string;
}

export type BudgetMode = 'save' | 'approve';

/** The refusal sentence, or null when the expense fits. Exactly at the cap fits. */
export function budgetRefusal(facts: BudgetFacts, amount: Money, mode: BudgetMode): string | null {
  const recorded = mode === 'save' ? add(facts.posted, facts.drafts) : facts.posted;
  const after = add(recorded, amount);
  if (compare(after, facts.cap) <= 0) return null;
  const waiting = mode === 'save' && compare(facts.drafts, ZERO) > 0 ? `, ${formatMoney(facts.drafts)} of it waiting for approval` : '';
  return (
    // The overspend comes first: a banner shows only the first sentence and keeps the rest behind its (!).
    `This expense of ${formatMoney(amount)} goes ${formatMoney(subtract(after, facts.cap))} over the ${facts.categoryName} limit of ` +
    `${formatMoney(facts.cap)} for ${periodLabel(facts.periodKey)}. ${formatMoney(recorded)} is recorded already${waiting}. ` +
    `A manager can raise the limit in Budgets.`
  );
}

/** What the blocking cap for this envelope stands at, or null when no cap blocks. `lock` locks the cap row. */
export async function budgetFactsFor(
  tx: Tx,
  orgId: string,
  envelope: BudgetEnvelope,
  options: { lock: boolean; exceptExpenseId?: string },
): Promise<BudgetFacts | null> {
  const periodKey = periodKeyOf(envelope.businessDate);
  const found = await budgetsRepo.blockingCapFor(tx, orgId, envelope.storeId, envelope.categoryId, periodKey, options);
  if (!found) return null;
  const category = await expensesRepo.getCategoryById(tx, orgId, envelope.categoryId);
  return { categoryName: category?.category ?? 'This category', periodKey, cap: found.cap, posted: found.posted, drafts: found.drafts };
}

export interface BudgetHintCap {
  categoryId: string;
  label: string;
  amount: string;
  /** Posted, plus what waits for approval on a blocking cap. */
  consumed: string;
  remaining: string;
  waiting: string;
  blocks: boolean;
}

/** One store's caps for a month, as the new-expense hint shows them. A blocking cap counts the waiting drafts, as its refusal does. Reads only. */
export async function budgetHintCaps(tx: Tx, orgId: string, storeId: string, periodKey: string): Promise<BudgetHintCap[]> {
  const caps = new Map<string, BudgetHintCap>(
    (await budgetsRepo.listForStorePeriod(tx, orgId, storeId, periodKey)).map((c) => [
      c.categoryId,
      { categoryId: c.categoryId, label: c.categoryLabel, amount: c.amount, consumed: c.consumed, remaining: c.remaining, waiting: ZERO, blocks: false },
    ]),
  );
  const businessDate = `${periodKey.slice(0, 4)}-${periodKey.slice(4, 6)}-01`;
  for (const categoryId of await budgetsRepo.categoriesWithBlockingCap(tx, orgId, storeId)) {
    const facts = await budgetFactsFor(tx, orgId, { storeId, categoryId, businessDate }, { lock: false });
    if (!facts) continue;
    const consumed = add(facts.posted, facts.drafts);
    caps.set(categoryId, {
      categoryId,
      label: facts.categoryName,
      amount: facts.cap,
      consumed,
      remaining: subtract(facts.cap, consumed),
      waiting: facts.drafts,
      blocks: true,
    });
  }
  return [...caps.values()];
}

/** Refuse, with the sentence, an expense that goes over a blocking cap. */
export async function assertWithinBudget(
  tx: Tx,
  orgId: string,
  envelope: BudgetEnvelope,
  amount: Money,
  mode: BudgetMode,
  exceptExpenseId?: string,
): Promise<void> {
  const facts = await budgetFactsFor(tx, orgId, envelope, { lock: true, ...(exceptExpenseId ? { exceptExpenseId } : {}) });
  const sentence = facts && budgetRefusal(facts, amount, mode);
  if (sentence) throw refuse(`budget cap: ${sentence}`, sentence);
}

/** Lock every cap row a run of expenses will be judged against, once, in id order, before the first of them is. */
export async function lockBudgetsFor(tx: Tx, orgId: string, envelopes: readonly BudgetEnvelope[]): Promise<void> {
  const ids: string[] = [];
  for (const e of envelopes) {
    const id = await budgetsRepo.blockingCapIdFor(tx, orgId, e.storeId, e.categoryId, periodKeyOf(e.businessDate));
    if (id) ids.push(id);
  }
  await budgetsRepo.lockBudgetRows(tx, orgId, ids);
}

export async function lockBudgetsForExpenses(tx: Tx, orgId: string, expenseIds: readonly string[]): Promise<void> {
  const envelopes: BudgetEnvelope[] = [];
  for (const id of expenseIds) {
    const e = await expensesRepo.getExpenseById(tx, orgId, id);
    if (e && e.status === 'draft') envelopes.push({ storeId: e.storeId, categoryId: e.categoryId, businessDate: e.businessDate });
  }
  await lockBudgetsFor(tx, orgId, envelopes);
}
