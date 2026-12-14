/**
 * T-531 R5 - the December bridge to v1 (bible row 436): the PURE builder of the one Firestore document v1's `api/external/sales` reads for a store and a
 * business date. docs/tasks/531-pos-day-close.md R5 and ruling 5.
 *
 * Until a store's "Last day on v1" (T-724, `pos_v1_store_links.v1_last_day`; null = no end) the new POS also writes each closed day into v1 (`stores/{posStoreId}/analytics/{yyyymmdd}`) so that store's books in v1 stay whole.
 * The document is a FULL overwrite (`merge: false`, v1's own rebuild precedent), built from the Z rows in the database, never from a running counter.
 *
 * Money arrives as decimal text and leaves as a JSON number with at most two decimals made from exact centavos (`Number(centavos) / 100`): v1 stores numbers.
 * Cash is keyed `'cash'`; every other tender by its v1 method name (`tenders.pos_v1_alias`, the map the T-396 import resolves with, in reverse); two tenders
 * with one v1 name are summed under it. A tender with no v1 name refuses the write. `sales.dineInSalesGross` is the unli figure the Z STATES, never a
 * residual: without it v1 books the whole day as take-out (discovery section 6).
 */
import { add, compare, money, toCentavos, type Money } from '@shareat/core/money';
import { parseBusinessDate } from '@shareat/core/datetime';
import { refuse } from '../shared/refusal';
import { isAfterV1LastDay, v1LastDaySentence } from './v1-last-day';

/** The ONLY place v1's trap-word wire keys are written (glossary-trap-names exempts this file alone): they are the real keys v1 reads. */
export const V1_WIRE_KEYS = { unliGross: 'dineInSalesGross', voidRetainedCash: 'voidCashRetainedTotal' } as const;

export interface V1BridgeTender {
  name: string;
  kind: 'cash' | 'wallet';
  /** `tenders.pos_v1_alias`: the v1 payment-method name. Not used for cash (cash is always `'cash'`). */
  v1Alias: string | null;
  amount: string;
}
export interface V1BridgeClose {
  receiptCount: number;
  /** What the Z billed: its receipts' totals plus their store charges (T-627). */
  grossTotal: string;
  /** T-627: Σ of the Z's store charges, 0.00 when none (v1 reads it as `payments.chargesTotal`; it is inside `grossTotal`, as in v1). */
  chargesTotal?: string;
  /** T-558: the Z's short payments (Σ of its receipts' gaps), 0.00 when none. Tenders + this = grossTotal. */
  varianceTotal?: string;
  discountTotal: string;
  unliSales: string;
  heads: number;
  packageSessions: number;
  tenders: V1BridgeTender[];
}
export interface V1BridgePayload {
  /** `stores/<posStoreId>/analytics/<yyyymmdd>` */
  path: string;
  /** Always false: a full overwrite. */
  merge: false;
  data: {
    payments: { totalGross: number; txCount: number; byMethod: Record<string, number>; discountsTotal: number; chargesTotal: number } & Record<typeof V1_WIRE_KEYS.voidRetainedCash, 0>;
    sales: Record<typeof V1_WIRE_KEYS.unliGross, number>;
    guests: { guestCountFinalTotal: number; packageSessionsCount: number };
  };
}

/** v1's own external check of a day's payment methods against its total (PHP 1): a fact about v1, not a business setting. */
const V1_CHECK_TOLERANCE = money('1');

/** T-724: false when the date is after the store's last day on v1 (null = no end, always true). The bridge writes nothing for such a day. */
export const v1BridgeDateAllowed = (businessDate: string, v1LastDay: string | null): boolean => !isAfterV1LastDay(businessDate, v1LastDay);

/** A JSON number from exact centavos: 239671n -> 2396.71. */
const num = (m: Money): number => Number(toCentavos(m)) / 100;
const sum = (xs: Money[]): Money => (xs.length === 0 ? money('0') : add(...xs));

/** `v1LastDay` is the store's "Last day on v1", or null when it has none: a later business date is refused here, in code. */
export function buildV1BridgePayload(input: { posStoreId: string; businessDate: string; v1LastDay: string | null; closes: V1BridgeClose[] }): V1BridgePayload {
  const { posStoreId, businessDate, v1LastDay, closes } = input;
  parseBusinessDate(businessDate);
  if (v1LastDay !== null && !v1BridgeDateAllowed(businessDate, v1LastDay)) {
    throw refuse(`v1 bridge: ${businessDate} is after ${v1LastDay}, the store's last day on v1`, v1LastDaySentence(v1LastDay));
  }

  const byMethod = new Map<string, Money>();
  for (const c of closes) {
    for (const t of c.tenders) {
      let key: string;
      if (t.kind === 'cash') key = 'cash';
      else if (t.v1Alias !== null && t.v1Alias.trim() !== '') key = t.v1Alias.trim();
      else throw refuse(`v1 bridge: tender "${t.name}" has no v1 alias`, `Tender ${t.name} has no v1 method mapping.`);
      byMethod.set(key, add(byMethod.get(key) ?? money('0'), money(t.amount)));
    }
  }
  const totalGross = sum(closes.map((c) => money(c.grossTotal)));
  const methods = sum([...byMethod.values()]);
  // T-558: the gross stays the gross; the methods sum to gross - variance. v1 checks its methods against the total within PHP 1, so a day short by more is sent by hand.
  const variance = sum(closes.map((c) => money(c.varianceTotal ?? '0')));
  if (compare(variance, V1_CHECK_TOLERANCE) > 0) {
    throw refuse(`v1 bridge: short payments ${variance} exceed v1's check on ${businessDate}`, `Short payments of ₱${variance} exceed v1's ₱1 check; send this day by hand.`);
  }
  if (compare(add(methods, variance), totalGross) !== 0) {
    throw refuse(
      `v1 bridge: methods ${methods} + short payments ${variance} differ from the total ${totalGross} on ${businessDate}`,
      `The payments for ${businessDate} (${methods}) do not add up to the day's total (${totalGross}), so it was not sent to v1.`,
    );
  }

  const payments = {
    totalGross: num(totalGross),
    txCount: closes.reduce((a, c) => a + c.receiptCount, 0),
    byMethod: Object.fromEntries([...byMethod.entries()].map(([k, v]) => [k, num(v)])),
    discountsTotal: num(sum(closes.map((c) => money(c.discountTotal)))),
    chargesTotal: num(sum(closes.map((c) => money(c.chargesTotal ?? '0')))),
    [V1_WIRE_KEYS.voidRetainedCash]: 0 as const,
  };
  return {
    path: `stores/${posStoreId}/analytics/${businessDate.replace(/-/g, '')}`,
    merge: false,
    data: {
      payments,
      sales: { [V1_WIRE_KEYS.unliGross]: num(sum(closes.map((c) => money(c.unliSales)))) },
      guests: { guestCountFinalTotal: closes.reduce((a, c) => a + c.heads, 0), packageSessionsCount: closes.reduce((a, c) => a + c.packageSessions, 0) },
    },
  };
}
