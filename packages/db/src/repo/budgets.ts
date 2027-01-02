/**
 * The only place SQL is written for expense budgets. T-215.
 *
 * ⛔ **Consumption is a query, never a column.** v1 keeps `consumedAmount` on the budget document
 * and increments it from the expense actions; that is the same shape as AR's `outstandingAmount`,
 * measured **wrong on 106 of 794 live rows (13.3%)**. Bible §4.2 rule 7 (extended by §13 row 173)
 * bans a separately-accumulated counter *"even when it is called a cache"*.
 *
 * ⛔ **And it is grouped by `category_id`, never by `account_code`.** Measured on the seed on
 * 2026-09-06: 39 categories, **36 distinct account codes** — `6890`, `6620` and `6600` are each
 * shared by two categories. An account-code roll-up silently over-counts six envelopes, and the
 * failure is invisible: a manager sees a cap as exhausted when half the spend belongs elsewhere.
 * `budgets.test.ts` case 2 is that exact scenario, and it is the one test that catches a wrong
 * implementation. (DEF-193 records the same collision from the other direction.)
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { expenseBudgets, type ReissueInterval } from '../../schema/expense-budgets';
import { compare, money, subtract, type Money } from '@shareat/core/money';
import type { SafeInsert } from './numeric-input';

/** T-371 C2: the writer's input — every numeric column a branded `Decimal`; `amount` is (14,2). */
type BudgetInsert = SafeInsert<typeof expenseBudgets>;
type BudgetKeys = 'orgId' | 'storeId' | 'categoryId' | 'periodKey' | 'autoReissue' | 'reissueInterval' | 'blockOver';

export interface ExpenseBudgetRow {
  id: string;
  orgId: string;
  storeId: string;
  categoryId: string;
  periodKey: string;
  amount: string;
  autoReissue: boolean;
  reissueInterval: ReissueInterval | null;
  blockOver: boolean;
  reissuedFromId: string | null;
  lastResetAt: Date | null;
}

/** A budget with the two figures nobody stores: what has been spent, and what is left. */
export interface BudgetWithConsumption extends ExpenseBudgetRow {
  categoryGroup: string;
  categoryLabel: string;
  accountCode: string | null;
  consumed: string;
  remaining: string;
  /** ⚠️ `true` only when the cap is genuinely exceeded — never merely reached. */
  overBudget: boolean;
}

/**
 * ⭐ **The window a budget's consumption is measured over — and it is not always the period.**
 *
 * Two shapes, and `last_reset_at` is the discriminator:
 *
 * - **No reset has happened** (`last_reset_at is null`) — the window is the `YYYYMM` period. That
 *   covers every plain cap and every period-interval one.
 * - **A reset has happened** — the window is `[last_reset_at, now)`, and **the period no longer
 *   bounds it.**
 *
 * ⛔ **The second half is the part that is easy to get wrong, and getting it wrong is silent.** A
 * `weekly` cap lives on a `YYYYMM` row and v1 keeps it there — reset intervals move the same
 * document, period intervals create a new one. Keep the period filter as well as the window and a
 * weekly budget stops counting anything the moment its window crosses into the next month: the
 * `business_date >= last_reset_at` clause and the `= period_key` clause can no longer both be
 * true, so consumption reads **zero for ever** and the cap silently becomes infinite. A budget
 * that reports zero spent is indistinguishable from one nobody has spent against.
 *
 * ⭐ v1 could not express any of this: its reset had to ZERO a stored counter, so the same row
 * could never remember when its window began. Deriving consumption is what makes the window a
 * fact instead of a side effect.
 */
export function consumptionWindow(b = 'b', e = 'e'): ReturnType<typeof sql> {
  return sql.raw(
    `((${b}.last_reset_at is null and to_char(${e}.business_date, 'YYYYMM') = ${b}.period_key)` +
      ` or (${b}.last_reset_at is not null and ${e}.business_date >= ${b}.last_reset_at::date))`,
  );
}

/** Every cap set for one store in one period, each with its derived consumption. */
export async function listForStorePeriod(
  tx: Tx,
  orgId: string,
  storeId: string,
  periodKey: string,
): Promise<BudgetWithConsumption[]> {
  const rows = (await tx.execute(sql`
    select b.id, b.org_id, b.store_id, b.category_id, b.period_key,
           b.amount::text as amount, b.auto_reissue, b.reissue_interval,
           b.block_over, b.reissued_from_id, b.last_reset_at,
           c."group" as category_group, c.category, c.account_code,
           coalesce((
             select sum(e.total_amount)
             from expenses e
             where e.org_id = b.org_id
               and e.store_id = b.store_id
               -- ⛔ category_id. NOT account_code — see this file's header.
               and e.category_id = b.category_id
               and e.status = 'posted'
               and ${consumptionWindow()}
           ), 0)::text as consumed
    from expense_budgets b
    join expense_categories c on c.id = b.category_id
    where b.org_id = ${orgId} and b.store_id = ${storeId} and b.period_key = ${periodKey}
    order by c."group", c.category
  `)) as unknown as Record<string, unknown>[];

  return rows.map((r) => {
    // T-371 R4 / C4: database values are re-minted and compared in scaled bigint, never as floats.
    const amount = money(String(r.amount));
    const consumed = money(String(r.consumed));
    return {
      id: String(r.id),
      orgId: String(r.org_id),
      storeId: String(r.store_id),
      categoryId: String(r.category_id),
      periodKey: String(r.period_key),
      amount,
      autoReissue: r.auto_reissue === true,
      reissueInterval: (r.reissue_interval as ReissueInterval | null) ?? null,
      blockOver: r.block_over === true,
      reissuedFromId: r.reissued_from_id ? String(r.reissued_from_id) : null,
      lastResetAt: r.last_reset_at ? new Date(String(r.last_reset_at)) : null,
      categoryGroup: String(r.category_group),
      // ⚠️ Was `"Category — Sub"`. `sub_category` was dropped in 0134 (T-229 slice 2) — NULL on
      // every row it ever had, so this label never once rendered its second half.
      categoryLabel: String(r.category),
      accountCode: r.account_code ? String(r.account_code) : null,
      consumed,
      // ⚠️ Remaining may be NEGATIVE and is deliberately not floored. `cashPayments` in v1's
      // sales report floors a residual at zero and hides exactly the signal worth seeing
      // (`docs/GLOSSARY.md`); an over-spent envelope is that signal here.
      remaining: subtract(amount, consumed),
      overBudget: compare(consumed, amount) > 0,
    };
  });
}

/**
 * What one category has left at one store, right now — the figure `/expenses/new` shows.
 *
 * ⚠️ Returns `null` when there is NO cap, which is not the same as a cap of zero. Zero means
 * *spend nothing here*; absent means *nobody has capped this*, and the screen must say so
 * differently or a category with no budget reads as one with no money.
 */
export async function remainingFor(
  tx: Tx,
  orgId: string,
  storeId: string,
  categoryId: string,
  periodKey: string,
): Promise<{ amount: string; consumed: string; remaining: string; overBudget: boolean } | null> {
  const [row] = (await tx.execute(sql`
    select b.amount::text as amount,
           coalesce((
             select sum(e.total_amount)
             from expenses e
             where e.org_id = b.org_id and e.store_id = b.store_id
               and e.category_id = b.category_id and e.status = 'posted'
               and ${consumptionWindow()}
           ), 0)::text as consumed
    from expense_budgets b
    where b.org_id = ${orgId} and b.store_id = ${storeId}
      and b.category_id = ${categoryId} and b.period_key = ${periodKey}
    limit 1
  `)) as unknown as Record<string, string>[];
  if (!row) return null;
  // T-371 R4 / C4: re-minted and compared exactly — `compare` in scaled bigint replaces the float `> amount + 0.005`.
  const amount = money(row.amount!);
  const consumed = money(row.consumed!);
  return {
    amount,
    consumed,
    remaining: subtract(amount, consumed),
    overBudget: compare(consumed, amount) > 0,
  };
}

export async function getById(tx: Tx, orgId: string, id: string): Promise<ExpenseBudgetRow | undefined> {
  const [row] = await tx
    .select()
    .from(expenseBudgets)
    .where(and(eq(expenseBudgets.id, id), eq(expenseBudgets.orgId, orgId)))
    .limit(1);
  return row as ExpenseBudgetRow | undefined;
}

export async function getByEnvelope(
  tx: Tx,
  orgId: string,
  storeId: string,
  categoryId: string,
  periodKey: string,
): Promise<ExpenseBudgetRow | undefined> {
  const [row] = await tx
    .select()
    .from(expenseBudgets)
    .where(and(eq(expenseBudgets.orgId, orgId), eq(expenseBudgets.storeId, storeId), eq(expenseBudgets.categoryId, categoryId), eq(expenseBudgets.periodKey, periodKey)))
    .limit(1);
  return row as ExpenseBudgetRow | undefined;
}

/**
 * Set or replace one envelope.
 *
 * ⭐ `ON CONFLICT` on the unique envelope, so re-setting a cap for a period that already has one
 * is an EDIT rather than a duplicate-key error a screen would have to explain. ⚠️ `last_reset_at`
 * is deliberately NOT touched for a reset interval: editing an amount mid-week must not silently
 * restart the window and forgive the week's spending. A one-month or month-or-longer cap clears
 * it (T-808), or a cap moved from weekly would keep counting from the old week.
 */
export async function setBudget(
  tx: Tx,
  input: Required<Pick<BudgetInsert, BudgetKeys>> & { amount: Money; createdBy: string },
): Promise<{ id: string }> {
  const windowed = ['daily', 'weekly', 'bi_weekly'].includes(input.reissueInterval ?? '');
  const [row] = await tx
    .insert(expenseBudgets)
    .values(input)
    .onConflictDoUpdate({
      target: [expenseBudgets.orgId, expenseBudgets.storeId, expenseBudgets.categoryId, expenseBudgets.periodKey],
      set: {
        amount: input.amount,
        autoReissue: input.autoReissue,
        reissueInterval: input.reissueInterval,
        blockOver: input.blockOver,
        ...(windowed ? {} : { lastResetAt: null }),
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: expenseBudgets.id });
  return row!;
}

/** ⚠️ Removing a cap is not the same as setting it to zero — it means "no cap", so the row goes. */
/**
 * Stop the caps of earlier months from rolling forward. Each month's row keeps its own renewal switch, so without this a manager who
 * ends the newest one leaves last month's still renewing, and the cap comes back (T-808).
 */
export async function stopEarlierRenewals(tx: Tx, b: Pick<ExpenseBudgetRow, 'orgId' | 'storeId' | 'categoryId' | 'periodKey'>): Promise<void> {
  await tx
    .update(expenseBudgets)
    .set({ autoReissue: false, updatedAt: sql`now()` })
    .where(
      and(
        eq(expenseBudgets.orgId, b.orgId),
        eq(expenseBudgets.storeId, b.storeId),
        eq(expenseBudgets.categoryId, b.categoryId),
        eq(expenseBudgets.autoReissue, true),
        lt(expenseBudgets.periodKey, b.periodKey),
      ),
    );
}

export async function removeBudget(tx: Tx, orgId: string, id: string): Promise<void> {
  await tx.delete(expenseBudgets).where(and(eq(expenseBudgets.id, id), eq(expenseBudgets.orgId, orgId)));
}

/** Every auto-reissuing budget in an org (or of one store and category), newest period first — the job's input. */
export async function listAutoReissuing(
  tx: Tx,
  orgId: string,
  envelope?: { storeId: string; categoryId: string },
): Promise<ExpenseBudgetRow[]> {
  const rows = await tx
    .select()
    .from(expenseBudgets)
    .where(
      and(
        eq(expenseBudgets.orgId, orgId),
        eq(expenseBudgets.autoReissue, true),
        envelope ? and(eq(expenseBudgets.storeId, envelope.storeId), eq(expenseBudgets.categoryId, envelope.categoryId)) : undefined,
      ),
    )
    .orderBy(sql`period_key desc`);
  return rows as ExpenseBudgetRow[];
}

/**
 * The row each store and category rolls forward from: the first seen, given rows newest first. The one rule the renewal job and a
 * blocking cap for a month with no row of its own both use (T-808).
 */
export function newestPerEnvelope(rows: readonly ExpenseBudgetRow[]): Map<string, ExpenseBudgetRow> {
  const newest = new Map<string, ExpenseBudgetRow>();
  for (const b of rows) {
    const key = `${b.storeId}:${b.categoryId}`;
    if (!newest.has(key)) newest.set(key, b);
  }
  return newest;
}

/** The cap row that blocks this month, or null: the month's own row, else the Monthly one the job would roll forward to it. */
export async function blockingCapIdFor(
  tx: Tx,
  orgId: string,
  storeId: string,
  categoryId: string,
  periodKey: string,
): Promise<string | null> {
  let row = await getByEnvelope(tx, orgId, storeId, categoryId, periodKey);
  if (!row) {
    const [source] = [...newestPerEnvelope(await listAutoReissuing(tx, orgId, { storeId, categoryId })).values()];
    // Never backwards: a month before the renewing row has no limit.
    if (source && source.reissueInterval === 'monthly' && source.periodKey < periodKey) row = source;
  }
  return row?.blockOver ? row.id : null;
}

/** Categories that have ever had a blocking cap at this store: the only ones a month can be blocked for. */
export async function categoriesWithBlockingCap(tx: Tx, orgId: string, storeId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ categoryId: expenseBudgets.categoryId })
    .from(expenseBudgets)
    .where(and(eq(expenseBudgets.orgId, orgId), eq(expenseBudgets.storeId, storeId), eq(expenseBudgets.blockOver, true)));
  return rows.map((r) => r.categoryId);
}

/** Lock cap rows, in id order. */
export async function lockBudgetRows(tx: Tx, orgId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .select({ id: expenseBudgets.id })
    .from(expenseBudgets)
    .where(and(eq(expenseBudgets.orgId, orgId), inArray(expenseBudgets.id, [...ids])))
    .orderBy(expenseBudgets.id)
    .for('update');
}

/**
 * The blocking cap of one store, category and month, with what is posted and what waits against it (T-808), or null when no cap
 * blocks. `lock` takes the row `FOR UPDATE` first, so the sums that follow see whatever committed while it waited.
 */
export async function blockingCapFor(
  tx: Tx,
  orgId: string,
  storeId: string,
  categoryId: string,
  periodKey: string,
  options: { lock: boolean; exceptExpenseId?: string },
): Promise<{ budgetId: string; cap: Money; posted: Money; drafts: Money } | null> {
  const id = await blockingCapIdFor(tx, orgId, storeId, categoryId, periodKey);
  if (!id) return null;
  const query = tx
    .select({ amount: expenseBudgets.amount, blockOver: expenseBudgets.blockOver })
    .from(expenseBudgets)
    .where(and(eq(expenseBudgets.orgId, orgId), eq(expenseBudgets.id, id)));
  const [row] = options.lock ? await query.for('update') : await query;
  if (!row?.blockOver) return null;
  const except = options.exceptExpenseId ? sql`and e.id <> ${options.exceptExpenseId}` : sql``;
  const [sums] = (await tx.execute(sql`
    select coalesce(sum(e.total_amount) filter (where e.status = 'posted'), 0)::text as posted,
           coalesce(sum(e.total_amount) filter (where e.status = 'draft' ${except}), 0)::text as drafts
    from expenses e
    where e.org_id = ${orgId} and e.store_id = ${storeId} and e.category_id = ${categoryId}
      and to_char(e.business_date, 'YYYYMM') = ${periodKey}
  `)) as unknown as Record<string, string>[];
  return { budgetId: id, cap: money(row.amount), posted: money(sums!.posted!), drafts: money(sums!.drafts!) };
}

/**
 * Clone a budget into the next period.
 *
 * ⛔ `ON CONFLICT DO NOTHING`, returning nothing when the row already exists — that is what makes
 * the job idempotent as a **database fact** rather than as a promise the job keeps. A second run
 * the same day creates nothing and does not throw.
 */
export async function insertReissued(
  tx: Tx,
  input: Required<Pick<BudgetInsert, BudgetKeys | 'createdBy'>> & { amount: Money; reissuedFromId: string },
): Promise<{ id: string } | null> {
  const rows = await tx
    .insert(expenseBudgets)
    .values(input)
    .onConflictDoNothing({
      target: [expenseBudgets.orgId, expenseBudgets.storeId, expenseBudgets.categoryId, expenseBudgets.periodKey],
    })
    .returning({ id: expenseBudgets.id });
  return rows[0] ?? null;
}

/** Move a reset-interval budget's window forward. Returns false when nothing changed. */
export async function stampReset(tx: Tx, orgId: string, id: string, at: Date): Promise<boolean> {
  const rows = await tx
    .update(expenseBudgets)
    .set({ lastResetAt: at, updatedAt: sql`now()` })
    .where(and(eq(expenseBudgets.id, id), eq(expenseBudgets.orgId, orgId)))
    .returning({ id: expenseBudgets.id });
  return rows.length > 0;
}

/** Categories with no cap for this store/period — the *"No cap set"* half of `/budgets`. */
export async function categoriesWithoutBudget(
  tx: Tx,
  orgId: string,
  storeId: string,
  periodKey: string,
): Promise<{ id: string; label: string; group: string }[]> {
  const rows = (await tx.execute(sql`
    select c.id, c."group", c.category
    from expense_categories c
    where c.org_id = ${orgId}
      and not exists (
        select 1 from expense_budgets b
        where b.org_id = c.org_id and b.category_id = c.id
          and b.store_id = ${storeId} and b.period_key = ${periodKey}
      )
    order by c."group", c.category
  `)) as unknown as Record<string, string>[];
  return rows.map((r) => ({
    id: String(r.id),
    group: String(r.group),
    label: String(r.category),
  }));
}
