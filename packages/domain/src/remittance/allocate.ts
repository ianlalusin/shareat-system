/**
 * FIFO allocation — how one handover settles many days. T-143 §4, bible row 144.
 *
 * ## ⭐ "Record the shortage on the last date" is the last day OWED, not the last day TOUCHED.
 *
 * > **Ian:** *"If the remittance is short, cover the oldest sales report first, and record
 * > shortage/overage on the last date."*
 *
 * Pay the oldest day first and keep going, and the residual belongs to the last day that owed
 * anything — whether or not the handover actually reached it. T-366 S6 / DEF-398/399 (census: "a
 * variance can land on the wrong date") corrected this: a handover that exactly clears the FIRST
 * of two owed days used to attribute the shortfall to that (fully-paid) day, because the loop
 * simply stops once `remaining` hits zero. The residual now lands on the last day the ORG owed
 * anything, which is where a person reading the report expects to see it.
 *
 * **This function does not merge with `../shared/allocate-oldest-first.ts`'s `allocateOldestFirst`
 * (DEF-399)** — see that file's own docstring for the reciprocal reason. Short version: this
 * allocator has one date key a SQL query can express (T-143's remittance days); the other has
 * three keys and a nullable fallback (T-330's payment ordering). Merging them would force one
 * caller to fake the other's shape.
 *
 * ## Why this is pure
 *
 * The arithmetic is the whole decision, so it is tested without a database. Everything it needs —
 * what each day is still owed, in date order — the caller derives from the ledger and the
 * allocations already made. Every comparison is `@shareat/core/money`'s `compare`/`isZero`, never a
 * bare float re-stringify (DEF-398 — money strings are exact at 2dp; a float round-trip is not).
 */
import { add, compare, isZero, money, subtract, ZERO, type Money } from '@shareat/core/money';
import { internalFault } from '../shared/refusal-leaf';

export interface DayOwed {
  salesDayId: string;
  /** `YYYY-MM-DD`. The caller supplies these already sorted; §Order below says why. */
  businessDate: string;
  /** What this day still needs, AFTER any earlier batch. Never negative. */
  owed: Money;
}

export interface Allocation {
  salesDayId: string;
  amount: Money;
}

export interface AllocationResult {
  allocations: Allocation[];
  /**
   * ⚠️ SIGNED, and the sign is the whole meaning: negative is **short**, positive is **over**.
   * Zero means the handover matched what the days were owed exactly.
   */
  variance: Money;
  /**
   * The day the variance belongs to — the LAST day that owed anything (T-366 S6 / DEF-398/399),
   * not merely the last day FIFO's allocation loop happened to reach.
   *
   * ⛔ **This says where the arithmetic put the residual. It does NOT say who owes it.** Once the
   * till is counted daily and signed, a batch shortage cannot be a counting error — the counts
   * already reconciled. It is a loss in custody, and that is a different question asked of a
   * possibly different person (bible row 144).
   */
  varianceDayId: string | null;
}

/**
 * Settles `handedOver` against `days`, oldest first.
 *
 * ⚠️ **Order is the caller's contract, not this function's guess.** Sorting here would hide a
 * caller that fetched the days in insertion order — and "oldest first" is the entire allocation
 * rule, so a silent re-sort would make a wrong query look right.
 */
export function allocateFifo(days: readonly DayOwed[], handedOver: Money): AllocationResult {
  const allocations: Allocation[] = [];
  let remaining = handedOver;

  for (const day of days) {
    if (compare(remaining, ZERO) <= 0) break;
    if (compare(day.owed, ZERO) <= 0) continue; // already settled by an earlier batch — skip, silently

    const take = compare(remaining, day.owed) < 0 ? remaining : day.owed;
    allocations.push({ salesDayId: day.salesDayId, amount: take });
    remaining = subtract(remaining, take);
  }

  let totalOwed = ZERO;
  let lastOwedDayId: string | null = null;
  for (const d of days) {
    if (compare(d.owed, ZERO) > 0) {
      totalOwed = add(totalOwed, d.owed);
      // T-366 S6 / DEF-398/399 (row 144) — the LAST day that owed anything, not the last day the
      // loop above actually reached. A handover that exactly clears an earlier day and leaves a
      // later one fully unpaid must attribute the shortfall to the later (unpaid) day.
      lastOwedDayId = d.salesDayId;
    }
  }
  // ⭐ Actual less expected. Negative short, positive over.
  const variance = subtract(handedOver, totalOwed);

  return {
    allocations,
    variance,
    // ⚠️ Audit round — the fallback is restored: when NO day owed anything at all (every day
    // already covered, or `days` is empty) but the variance is still non-zero — a declared overage
    // with nothing outstanding to attribute it to — this falls back to the LAST day in the list
    // (even though it owed zero), or `null` only when `days` itself is empty. Dropping this
    // fallback meant `createRemittance` (index.ts) wrote NO variance row at all for exactly that
    // shape, so a real overage could vanish from the register instead of landing somewhere.
    varianceDayId: isZero(variance) ? null : (lastOwedDayId ?? days.at(-1)?.salesDayId ?? null),
  };
}

export interface AccountHandoverInput {
  accountId: string;
  handedOver: Money;
  /** That account's owed days, sorted oldest first. */
  days: readonly DayOwed[];
}

export interface AccountAllocation extends Allocation {
  accountId: string;
}

export interface AccountAllocationResult {
  allocations: AccountAllocation[];
  /** Sum of per-account variances (negative short, positive over). */
  variance: Money;
  /** Latest owed date among accounts carrying a non-zero variance, else the last settleable date. Null ONLY when `variance` is zero (DEF-1110). */
  varianceDayId: string | null;
  /** Each account's own variance, in the order the accounts were given. */
  byAccount: { accountId: string; variance: Money }[];
}

export interface AccountDayRow {
  businessDate: string;
  accountId: string | null;
  glCode: string;
  /** What the account still owes that date before the no-account rows are taken off. Never negative. */
  owed: string;
  /** The date's allocations that name no account, repeated on each of the date's rows. */
  unscopedAllocated: string;
}

export interface AccountDayOwed {
  businessDate: string;
  accountId: string | null;
  owed: Money;
}

/**
 * DEF-1110: allocations written before migration 0369 name no account. They come off each date's accounts in one
 * fixed order (the 1110 drawer first, then the others by id), so what an account owes never depends on which
 * accounts are on the handover. The rows come back in that order, not by date.
 */
export function takeOffUnscoped(rows: readonly AccountDayRow[]): AccountDayOwed[] {
  const rank = (r: AccountDayRow) => (r.glCode === '1110' ? 0 : 1);
  const inOrder = [...rows].sort((a, b) => rank(a) - rank(b) || (a.accountId ?? '').localeCompare(b.accountId ?? ''));
  const left = new Map<string, Money>();
  return inOrder.map((r) => {
    const unscoped = left.get(r.businessDate) ?? money(r.unscopedAllocated);
    const owed = money(r.owed);
    const take = compare(unscoped, owed) < 0 ? unscoped : owed;
    left.set(r.businessDate, subtract(unscoped, take));
    return { businessDate: r.businessDate, accountId: r.accountId, owed: subtract(owed, take) };
  });
}

/**
 * DEF-1107: runs `allocateFifo` independently per cashier money account.
 * Handing over drawer cash today without the wallet leaves zero drawer variance and keeps the
 * wallet owed (Case a); an over-settled account clamped to zero never hides another account's debt (Case b).
 *
 * DEF-1110: an account with no owed day (a declared overage) places no date, so it never moves one another account
 * placed; `lastSettleableDate` is used only when no account placed any. A variance still left with no day throws: the
 * caller has nowhere to write it, and skipping it would lose the money.
 */
export function allocatePerAccount(accounts: readonly AccountHandoverInput[], lastSettleableDate?: string): AccountAllocationResult {
  const allocations: AccountAllocation[] = [];
  const byAccount: AccountAllocationResult['byAccount'] = [];
  let variance: Money = ZERO;
  let varianceDayId: string | null = null;
  let varianceDate: string | null = null;

  for (const a of accounts) {
    const res = allocateFifo(a.days, a.handedOver);
    byAccount.push({ accountId: a.accountId, variance: res.variance });
    for (const al of res.allocations) {
      allocations.push({ accountId: a.accountId, salesDayId: al.salesDayId, amount: al.amount });
    }
    if (!isZero(res.variance)) {
      variance = add(variance, res.variance);
      if (res.varianceDayId !== null) {
        const d = a.days.find((x) => x.salesDayId === res.varianceDayId)?.businessDate ?? res.varianceDayId;
        if (varianceDate === null || d.localeCompare(varianceDate) > 0) {
          varianceDate = d;
          varianceDayId = res.varianceDayId;
        }
      }
    }
  }

  if (isZero(variance)) return { allocations, variance, varianceDayId: null, byAccount };
  const dayId = varianceDayId ?? lastSettleableDate;
  if (dayId === undefined) throw internalFault(`allocatePerAccount: a variance of ${variance} has no day to be written on.`);
  return { allocations, variance, varianceDayId: dayId, byAccount };
}
