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
 * T-726 R1a adds a third colour and one more reason for red. A sales-day link may carry `v1_checks`: v1's value for a field ANOTHER v2 record owns (remittance, expense...).
 *   - the owning kind has landed for the day and v1 and v2 disagree -> RED (the cell lists field, v1 value, v2 value);
 *   - the owning kind has not landed for the day (or is not built yet) -> AMBER "waiting for <kind>", never red;
 *   - everything else equal -> GREEN. GREEN needs no refusals, no changes, no mismatches AND nothing waiting.
 *
 * T-732 R1b: for the money kinds (`GREY_REFUSAL_KINDS`) a refusal v2 is MEANT to make ("voided in v1", ...) is EXPECTED: it is counted in `expected` and listed, but it is not a v1
 * record of the cell (no count, no amount) and never turns the cell red. `flags` carries short notes a kind's v2 figures call for ("2 without photo").
 */
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { CHANGED_IN_V1, GREY_REFUSAL_KINDS, isExpectedRefusal } from './constants';
import { pesoText, V1_NESTED_FIELDS, V1_SALES_DAY_FIELDS } from '../../../etl/src/replay/v1-sales-day-fields';

export interface V2Totals {
  readonly kind: string;
  readonly storeId: string;
  readonly businessDate: string;
  readonly count: number;
  /** Pesos with two decimals. */
  readonly amount: string;
  /** Other figures the kind keeps for the day's checks, in pesos (the remittance kind: `variance`). */
  readonly extra?: Readonly<Record<string, string>>;
}

export interface CheckMismatch {
  readonly field: string;
  readonly v1: string;
  readonly v2: string;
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
  /** T-732: refusals that are expected (grey): counted and listed, never red. */
  readonly expected: number;
  /** T-732: short notes from the kind's v2 figures, e.g. "2 without photo". */
  readonly flags: readonly string[];
  /** v2 amount minus v1 amount, signed pesos. */
  readonly difference: string;
  readonly state: 'green' | 'amber' | 'red';
  /** The kinds whose checks the day still waits for (amber). */
  readonly waiting: readonly string[];
  /** v1 against v2 for a checked field the owning kind has now landed (red). */
  readonly mismatches: readonly CheckMismatch[];
}

/** The replay kind that owns a CHECKED-BY field, or undefined. */
export function checkedByOf(field: string): string | undefined {
  const rule = V1_SALES_DAY_FIELDS[field] ?? V1_NESTED_FIELDS[field];
  return rule?.disposition === 'check' ? rule.by : undefined;
}

/** Which of the remittance kind's figures a v1 field is compared with (the rest of that kind's fields are carried, not compared). */
const REMITTANCE_COMPARE: Readonly<Record<string, 'amount' | 'variance'>> = { actualRemittanceCash: 'amount', actualCash: 'amount', remittanceDiscrepancyCash: 'variance' };

/** Short notes a kind's v2 figures call for. Never change a cell's colour. */
function flagsOf(kind: string, t: V2Totals | undefined): string[] {
  const out: string[] = [];
  const noPhoto = Number(t?.extra?.['noPhoto'] ?? 0);
  if (kind === 'supplier_invoice' && noPhoto > 0) out.push(`${noPhoto} landed without photo`);
  return out;
}

const keyOf = (kind: string, storeId: string, date: string) => `${kind}|${storeId}|${date}`;

export function buildMatchRows(input: {
  readonly links: readonly V1ReplayLinkRow[];
  readonly v2: readonly V2Totals[];
  readonly storeNames: ReadonlyMap<string, string>;
  /** The kinds this build can land (REPLAY_KINDS). A check owned by any other kind waits. Default: sales_day and remittance. */
  readonly builtKinds?: ReadonlySet<string>;
}): MatchRow[] {
  const built = input.builtKinds ?? new Set(['sales_day', 'remittance']);
  type Acc = { kind: string; storeId: string; date: string; v1Count: number; v1: bigint; v2Count: number; v2: bigint; refused: number; changed: number; expected: number };
  const cells = new Map<string, Acc>();
  const cell = (kind: string, storeId: string, date: string): Acc => {
    const k = keyOf(kind, storeId, date);
    let c = cells.get(k);
    if (!c) {
      c = { kind, storeId, date, v1Count: 0, v1: 0n, v2Count: 0, v2: 0n, refused: 0, changed: 0, expected: 0 };
      cells.set(k, c);
    }
    return c;
  };
  for (const l of input.links) {
    if (!l.storeId || !l.businessDate) continue;
    const c = cell(l.kind, l.storeId, l.businessDate);
    if (GREY_REFUSAL_KINDS.has(l.kind) && l.state === 'refused' && isExpectedRefusal(l.reason)) {
      c.expected += 1;
      continue;
    }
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
  const v2Of = new Map(input.v2.map((t) => [keyOf(t.kind, t.storeId, t.businessDate), t]));
  const landedOf = new Set(input.links.filter((l) => l.state === 'landed' && l.storeId && l.businessDate).map((l) => keyOf(l.kind, l.storeId!, l.businessDate!)));
  // The checks of a day, per cell: waiting kinds and mismatches.
  const waiting = new Map<string, Set<string>>();
  const mismatches = new Map<string, CheckMismatch[]>();
  for (const l of input.links) {
    if (l.kind !== 'sales_day' || l.state !== 'landed' || !l.storeId || !l.businessDate || !l.v1Checks) continue;
    const cellKey = keyOf(l.kind, l.storeId, l.businessDate);
    for (const [field, value] of Object.entries(l.v1Checks)) {
      const owner = checkedByOf(field);
      if (!owner) continue;
      const ownerKey = keyOf(owner, l.storeId, l.businessDate);
      if (!built.has(owner) || !landedOf.has(ownerKey)) {
        const set = waiting.get(cellKey) ?? new Set<string>();
        set.add(owner);
        waiting.set(cellKey, set);
        continue;
      }
      const compareWith = owner === 'remittance' ? REMITTANCE_COMPARE[field] : undefined;
      const v1Text = pesoText(value);
      if (!compareWith || v1Text === null) continue;
      const total = v2Of.get(ownerKey);
      const v2Text = compareWith === 'amount' ? (total?.amount ?? '0.00') : (total?.extra?.['variance'] ?? '0.00');
      if (toCentavos(money(v1Text)) !== toCentavos(money(v2Text))) {
        const list = mismatches.get(cellKey) ?? [];
        list.push({ field, v1: v1Text, v2: v2Text });
        mismatches.set(cellKey, list);
      }
    }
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
      expected: c.expected,
      flags: flagsOf(c.kind, v2Of.get(keyOf(c.kind, c.storeId, c.date))),
      difference: fromCentavos(c.v2 - c.v1),
      waiting: [...(waiting.get(keyOf(c.kind, c.storeId, c.date)) ?? [])].sort(),
      mismatches: mismatches.get(keyOf(c.kind, c.storeId, c.date)) ?? [],
      state:
        c.v1Count === c.v2Count && c.v1 === c.v2 && c.refused === 0 && c.changed === 0 && !mismatches.has(keyOf(c.kind, c.storeId, c.date))
          ? waiting.has(keyOf(c.kind, c.storeId, c.date))
            ? 'amber'
            : 'green'
          : 'red',
    }))
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeName.localeCompare(b.storeName) || a.kind.localeCompare(b.kind));
}

