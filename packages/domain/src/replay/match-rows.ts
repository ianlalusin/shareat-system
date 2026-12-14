/**
 * T-725 R0 - the match: for one store, one day and one kind, what v1 held against what v2 now holds.
 * docs/tasks/725-replay-harness.md ("a table per store x day x kind ... green (equal count AND amount to the centavo, zero refused) / red").
 *
 * `buildMatchRows` is PURE (links in, rows out): all money is compared as integer centavos, never as a float or a string. A day is GREEN only when
 *   - the v1 record count equals the v2 count, AND
 *   - the v1 amount equals the v2 amount to the centavo, AND
 *   - no record of the day is refused, AND
 *   - no landed record has changed in v1 since it landed.
 * Anything else is RED, and `difference` says by how much (v2 minus v1).
 */
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { CHANGED_IN_V1 } from './constants';

export interface V2Totals {
  readonly kind: string;
  readonly storeId: string;
  readonly businessDate: string;
  readonly count: number;
  /** Pesos with two decimals. */
  readonly amount: string;
}

export interface MatchRow {
  readonly kind: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly businessDate: string;
  readonly v1Count: number;
  readonly v1Amount: string;
  readonly v2Count: number;
  readonly v2Amount: string;
  readonly refused: number;
  readonly changed: number;
  /** v2 amount minus v1 amount, signed pesos. */
  readonly difference: string;
  readonly state: 'green' | 'red';
}

const keyOf = (kind: string, storeId: string, date: string) => `${kind}|${storeId}|${date}`;

export function buildMatchRows(input: {
  readonly links: readonly V1ReplayLinkRow[];
  readonly v2: readonly V2Totals[];
  readonly storeNames: ReadonlyMap<string, string>;
}): MatchRow[] {
  type Acc = { kind: string; storeId: string; date: string; v1Count: number; v1: bigint; v2Count: number; v2: bigint; refused: number; changed: number };
  const cells = new Map<string, Acc>();
  const cell = (kind: string, storeId: string, date: string): Acc => {
    const k = keyOf(kind, storeId, date);
    let c = cells.get(k);
    if (!c) {
      c = { kind, storeId, date, v1Count: 0, v1: 0n, v2Count: 0, v2: 0n, refused: 0, changed: 0 };
      cells.set(k, c);
    }
    return c;
  };
  for (const l of input.links) {
    if (!l.storeId || !l.businessDate) continue;
    const c = cell(l.kind, l.storeId, l.businessDate);
    c.v1Count += 1;
    if (l.v1Amount !== null) c.v1 += toCentavos(money(l.v1Amount));
    if (l.state === 'refused') c.refused += 1;
    else if (l.reason === CHANGED_IN_V1) c.changed += 1;
  }
  for (const t of input.v2) {
    const c = cell(t.kind, t.storeId, t.businessDate);
    c.v2Count += t.count;
    c.v2 += toCentavos(money(t.amount));
  }
  return [...cells.values()]
    .map((c): MatchRow => ({
      kind: c.kind,
      storeId: c.storeId,
      storeName: input.storeNames.get(c.storeId) ?? c.storeId,
      businessDate: c.date,
      v1Count: c.v1Count,
      v1Amount: fromCentavos(c.v1),
      v2Count: c.v2Count,
      v2Amount: fromCentavos(c.v2),
      refused: c.refused,
      changed: c.changed,
      difference: fromCentavos(c.v2 - c.v1),
      state: c.v1Count === c.v2Count && c.v1 === c.v2 && c.refused === 0 && c.changed === 0 ? 'green' : 'red',
    }))
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeName.localeCompare(b.storeName) || a.kind.localeCompare(b.kind));
}

