/**
 * T-716 - the PURE rule that decides which open wastages a payout file proves the platform paid. No `Tx`, no reads, no writes: `settlement-resolve.ts` writes the
 * result and `settlement-match.ts` shows it.
 *
 * ## How a payout file proves it - PER ORDER, never by day totals
 * A day's compensation total can pay one order's wastage with another order's money (Foodpanda "Cancelled Orders (Wastage)" pays WHOLE refunded orders, while a
 * wastage may be an item removed from some other order), and it ignores a chargeback of the same day (Grab "Deduction - Eater Compensation" beside "Compensation - Orders").
 * A wrongly "paid" wastage hides a real loss, which is the worse error, so the rule only resolves what it can prove:
 *   1. A wastage WITH an order reference resolves only on an exact (normalised) match of that reference in the file, where the order's compensation LESS its chargebacks
 *      covers the wastage's amount. A reference with a chargeback netting it below, or paid in part, stays open.
 *   2. A wastage WITHOUT a reference resolves only in the single exact case: it is the ONLY open wastage of the store, channel and day; the file has exactly ONE
 *      `compensation` line that day and NO chargeback line; and the amounts are equal to the cent. Anything else stays open.
 *   3. Foodpanda's `cancelled_order` lines (a whole refunded order) never serve case 2: they pay a wastage only by reference (case 1).
 * The readers keep an order reference ONLY on these lines (`settlement-intake/order-ref.ts`); every other order id is still dropped.
 * A wastage left open shows the day's figures as a proposed match (`wastage/settlement-match.ts`); a person then decides `absorbed` or `charged`.
 *
 */
import { add, compare, money, negate, subtract, ZERO, type Money } from '@shareat/core/money';
import { normaliseOrderRef } from '../settlement-intake/order-ref';

export interface PlatformLine {
  kind: 'compensation' | 'cancelled_order' | 'chargeback';
  /** staged cost sign: money the platform paid the store is negative, money it took back is positive */
  amount: string;
  orderRef: string | null;
}

export interface WastageToMatch {
  id: string;
  amount: string;
  orderRef: string | null;
}

export interface WastageMatch {
  id: string;
  resolves: boolean;
  /** 'order' = matched by its order reference; 'day' = the single exact ref-less case; null = not matched */
  basis: 'order' | 'day' | null;
  /** plain words: why it resolves, or why it stays open and what the file shows (the proposed match) */
  explanation: string;
}

const paidBy = (lines: readonly PlatformLine[]): Money => lines.filter((l) => l.kind !== 'chargeback').reduce<Money>((t, l) => add(t, negate(money(l.amount))), ZERO);
const takenBy = (lines: readonly PlatformLine[]): Money => lines.filter((l) => l.kind === 'chargeback').reduce<Money>((t, l) => add(t, money(l.amount)), ZERO);

/**
 * PURE: judge each of the day's open wastages against the payout file's compensation and chargeback lines. `wastages` is EVERY open wastage of the store, channel and day
 * (rule 2 counts them). `spent` is what earlier wastages of the same settlement already used per order reference (a late wastage), so one order's pay is never spent twice.
 */
export function matchWastagesToPlatformLines(
  wastages: readonly WastageToMatch[],
  lines: readonly PlatformLine[],
  spent: readonly WastageToMatch[] = [],
): WastageMatch[] {
  const budget = new Map<string, Money>();
  const byRef = (ref: string): PlatformLine[] => lines.filter((l) => normaliseOrderRef(l.orderRef) === ref);
  const remaining = (ref: string): Money => {
    const known = budget.get(ref);
    if (known) return known;
    const own = byRef(ref);
    let left = subtract(paidBy(own), takenBy(own));
    for (const s of spent) if (normaliseOrderRef(s.orderRef) === ref) left = subtract(left, money(s.amount));
    return left;
  };
  const compensation = lines.filter((l) => l.kind === 'compensation');
  const chargebacks = lines.filter((l) => l.kind === 'chargeback');
  const dayFigures = `The payout file shows ${paidBy(lines)} paid and ${takenBy(lines)} taken back for the day (${lines.length} line${lines.length === 1 ? '' : 's'}).`;

  return wastages.map((w): WastageMatch => {
    const amount = money(w.amount);
    const ref = normaliseOrderRef(w.orderRef);
    if (ref) {
      const own = byRef(ref);
      if (own.length === 0) {
        return { id: w.id, resolves: false, basis: null, explanation: `Order ${ref} is not in the payout file's compensation, so it is not marked paid. ${dayFigures}` };
      }
      const left = remaining(ref);
      const paid = paidBy(own);
      const taken = takenBy(own);
      if (compare(paid, ZERO) > 0 && compare(left, amount) >= 0) {
        budget.set(ref, subtract(left, amount));
        return { id: w.id, resolves: true, basis: 'order', explanation: `Order ${ref}: the platform paid ${paid}${compare(taken, ZERO) > 0 ? ` and took back ${taken}` : ''}, which covers ${amount}.` };
      }
      return {
        id: w.id,
        resolves: false,
        basis: null,
        explanation: `Order ${ref}: the platform paid ${paid}${compare(taken, ZERO) > 0 ? ` and took back ${taken}` : ''}, leaving ${left}, which does not cover ${amount}. Not marked paid.`,
      };
    }
    // no reference: only the single exact case
    const exact =
      wastages.length === 1 &&
      compensation.length === 1 &&
      chargebacks.length === 0 &&
      compare(negate(money(compensation[0]!.amount)), amount) === 0;
    if (exact) return { id: w.id, resolves: true, basis: 'day', explanation: `The only wastage of the day, and the platform's only compensation that day is exactly ${amount}.` };
    return {
      id: w.id,
      resolves: false,
      basis: null,
      explanation:
        `${dayFigures} It is not marked paid: with no order number on this wastage it is matched only when it is the day's only wastage, the file has exactly one compensation and no chargeback, ` +
        `and the amounts are equal. Add the platform's order number to the wastage so it can be matched to its own order.`,
    };
  });
}
