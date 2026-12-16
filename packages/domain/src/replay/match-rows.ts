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
 *
 * T-734 S5: a kind's `unit` may be `points` - whole numbers, compared exactly, never formatted or compared as pesos - and a kind may be ORG-WIDE (links with no store and no date): its one row has a
 * null `storeId` and an empty `businessDate`. A row that is otherwise equal but needed correcting `v1_sync` ledger rows is AMBER ("v1's ledger does not explain these points") until
 * `ledgerComplete` says S0 proved the v1 ledger complete; then it is RED.
 */
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { CHANGED_IN_V1 } from './constants';
import type { ReplayUnit } from './types';

export interface V2Totals {
  readonly kind: string;
  /** Null for an org-wide kind. */
  readonly storeId: string | null;
  readonly businessDate: string | null;
  readonly count: number;
  /** Pesos with two decimals (unit php), or a whole number of points (unit points). */
  readonly amount: string;
  /** Org-wide members: how many correcting `v1_sync` ledger rows the replay added. */
  readonly synced?: number;
}

export interface MatchRow {
  readonly kind: string;
  /** Null for an org-wide kind. */
  readonly storeId: string | null;
  readonly storeName: string;
  /** Empty for an org-wide kind. */
  readonly businessDate: string;
  readonly unit: ReplayUnit;
  readonly v1Count: number;
  /** Pesos with two decimals (php) or whole points (points). */
  readonly v1Amount: string;
  readonly v2Count: number;
  readonly v2Amount: string;
  readonly refused: number;
  readonly changed: number;
  /** Correcting `v1_sync` ledger rows the replay had to add (members only). */
  readonly synced: number;
  /** v2 amount minus v1 amount, signed. */
  readonly difference: string;
  readonly state: 'green' | 'amber' | 'red';
}

const keyOf = (kind: string, storeId: string | null, date: string | null) => `${kind}|${storeId ?? ''}|${date ?? ''}`;

export function buildMatchRows(input: {
  readonly links: readonly V1ReplayLinkRow[];
  readonly v2: readonly V2Totals[];
  readonly storeNames: ReadonlyMap<string, string>;
  /** Per kind; a kind not listed is `php`. */
  readonly units?: Readonly<Record<string, ReplayUnit | undefined>>;
  /** Kinds that are org-wide (their links carry no store and no date). */
  readonly orgKinds?: ReadonlySet<string>;
  /** S0 proved the v1 ledger complete: a `v1_sync` row is then red, not amber. Default false. */
  readonly ledgerComplete?: boolean;
  /** Label for an org-wide row's "store" cell. */
  readonly orgLabel?: string;
}): MatchRow[] {
  type Acc = { kind: string; storeId: string | null; date: string | null; v1Count: number; v1: bigint; v2Count: number; v2: bigint; refused: number; changed: number; synced: number };
  const unitOf = (kind: string): ReplayUnit => input.units?.[kind] ?? 'php';
  const cells = new Map<string, Acc>();
  const cell = (kind: string, storeId: string | null, date: string | null): Acc => {
    const k = keyOf(kind, storeId, date);
    let c = cells.get(k);
    if (!c) {
      c = { kind, storeId, date, v1Count: 0, v1: 0n, v2Count: 0, v2: 0n, refused: 0, changed: 0, synced: 0 };
      cells.set(k, c);
    }
    return c;
  };
  for (const l of input.links) {
    const org = input.orgKinds?.has(l.kind) === true;
    if (!org && (!l.storeId || !l.businessDate)) continue;
    const c = org ? cell(l.kind, null, null) : cell(l.kind, l.storeId, l.businessDate);
    c.v1Count += 1;
    if (l.v1Amount !== null) c.v1 += toCentavos(money(l.v1Amount));
    if (l.state === 'refused') c.refused += 1;
    else if (l.reason === CHANGED_IN_V1) c.changed += 1;
  }
  for (const t of input.v2) {
    const c = cell(t.kind, t.storeId, t.businessDate);
    c.v2Count += t.count;
    // Points are whole numbers; the links hold them as "n.00", so v2's figure is scaled the same way and ONE integer comparison serves both units.
    c.v2 += unitOf(t.kind) === 'points' ? BigInt(t.amount) * 100n : toCentavos(money(t.amount));
    c.synced += t.synced ?? 0;
  }
  const show = (kind: string, centavos: bigint): string => (unitOf(kind) === 'points' ? (centavos / 100n).toString() : fromCentavos(centavos));
  return [...cells.values()]
    .map((c): MatchRow => {
      const equal = c.v1Count === c.v2Count && c.v1 === c.v2 && c.refused === 0 && c.changed === 0;
      const state: MatchRow['state'] = !equal ? 'red' : c.synced > 0 ? (input.ledgerComplete ? 'red' : 'amber') : 'green';
      return {
        kind: c.kind,
        storeId: c.storeId,
        storeName: c.storeId === null ? (input.orgLabel ?? 'All stores') : (input.storeNames.get(c.storeId) ?? c.storeId),
        businessDate: c.date ?? '',
        unit: unitOf(c.kind),
        v1Count: c.v1Count,
        v1Amount: show(c.kind, c.v1),
        v2Count: c.v2Count,
        v2Amount: show(c.kind, c.v2),
        refused: c.refused,
        changed: c.changed,
        synced: c.synced,
        difference: show(c.kind, c.v2 - c.v1),
        state,
      };
    })
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeName.localeCompare(b.storeName) || a.kind.localeCompare(b.kind));
}
