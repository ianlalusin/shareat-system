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
 *
 * T-732 R1b S2: a record refused only because it is EARLY ("its invoice is not replayed yet", `waitingKindOf`) is not a v1 record of the cell either: it makes the cell amber "waiting for <kind>".
 * The R1a checks of the expense kind go live: once the kind has landed for the store and day, or a finished replay run covers it (`coveredRuns`), `less.cashierExpense` and
 * `less.onlineDeductionsByAccount` (per v2 money account, `accountOf`; v1 sums what left the cashier's wallets as expenses, supplier payments, cash request releases and advances, so v2 does too) turn green or red. Draft expenses are not in those sums: a difference while the day has drafts is amber, not red.
 * T-732 S3: `less.apPaymentsCashier` goes live the same way against the `supplier_payment` kind's `cashFromCashier`; T-777 S7: `less.salaryAdvanceCashier` against the `advance` kind's.
 * An expense cell also compares, per store-day, the v1 group totals (`v1Group` on each landed link) with the v2 category-group totals.
 *
 * T-734 S5: a kind's `unit` may be `points` - whole numbers, compared exactly, never formatted or compared as pesos - and a kind may be ORG-WIDE (links with no store and no date): its one row has a
 * null `storeId` and an empty `businessDate`. A row that is otherwise equal but needed correcting `v1_sync` ledger rows is AMBER ("v1's ledger does not explain these points") until
 * `ledgerComplete` says S0 proved the v1 ledger complete; then it is RED.
 */
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { CHANGED_IN_V1, GREY_REFUSAL_KINDS, isExpectedRefusal, RETURN_AFTER_RUN_FLAG, SUB_CENTAVO_FLAG, waitingKindOf } from './constants';
import type { ReplayUnit } from './types';
import { pesoText, V1_NESTED_FIELDS, V1_SALES_DAY_FIELDS } from '../../../etl/src/replay/v1-sales-day-fields';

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
  /** Null for an org-wide kind. */
  readonly storeId: string | null;
  readonly storeName: string;
  /** Empty for an org-wide kind. */
  readonly businessDate: string;
  readonly unit: ReplayUnit;
  readonly v1Count: number;
  readonly v1Amount: string;
  readonly v2Count: number;
  readonly v2Amount: string;
  readonly refused: number;
  readonly changed: number;
  /** Correcting `v1_sync` ledger rows the replay had to add (members only). */
  readonly synced: number;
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
const REMITTANCE_COMPARE: Readonly<Record<string, 'cash' | 'variance'>> = { actualRemittanceCash: 'cash', actualCash: 'cash', remittanceDiscrepancyCash: 'variance' };

/** Short notes a kind's v2 figures call for. Never change a cell's colour. */
function flagsOf(kind: string, t: V2Totals | undefined, waits: ReadonlySet<string> | undefined): string[] {
  const out: string[] = [];
  const noPhoto = Number(t?.extra?.['noPhoto'] ?? 0);
  if (kind === 'supplier_invoice' && noPhoto > 0) out.push(`${noPhoto} landed without photo`);
  const drafts = draftsOf(t);
  if (kind === 'expense' && drafts > 0) out.push(`${drafts} ${drafts === 1 ? 'draft waits' : 'drafts wait'} for their invoice to be verified (or an owner to be named)`);
  if (kind === 'expense' && waits?.has('cash_request')) out.push('waiting on cash request');
  return out;
}

/** A finished replay run, as the match needs it to call a check "has run". */
export interface CoveredRun {
  readonly kinds: readonly string[];
  /** Empty = every store. */
  readonly storeIds: readonly string[];
  readonly dateFrom: string;
  readonly dateTo: string;
}

/** How many draft expenses a cell's v2 figures hold (a count, not money). */
const draftsOf = (t: V2Totals | undefined): number => Number.parseInt(t?.extra?.['draft'] ?? '0', 10) || 0;

const unique = (xs: readonly string[]): string[] => [...new Set(xs)];

/** The kinds that spend from a cash request float; all on the request's own day (T-777 S6). */
const FLOAT_SPENDERS: readonly string[] = ['expense', 'supplier_payment', 'advance'];

/** v1 field of the sales day -> the cash request kind's figure it is compared with. */
const CASH_REQUEST_COMPARE: Readonly<Record<string, string>> = { 'less.cashRequestReleasedCashier': 'releasedFromCashier', 'plus.cashRequestReturnToCashier': 'returnedToCashier' };

/** What v1 adds to a sales day's online deductions besides expenses (WO-28). */
const ONLINE_SPENDERS: readonly string[] = ['supplier_payment', 'cash_request', 'advance'];

const keyOf = (kind: string, storeId: string | null, date: string | null) => `${kind}|${storeId ?? ''}|${date ?? ''}`;

export function buildMatchRows(input: {
  readonly links: readonly V1ReplayLinkRow[];
  readonly v2: readonly V2Totals[];
  readonly storeNames: ReadonlyMap<string, string>;
  /** The kinds this build can land (REPLAY_KINDS). A check owned by any other kind waits. Default: sales_day and remittance. */
  readonly builtKinds?: ReadonlySet<string>;
  /** T-732 S2: finished replay runs, so a store-day with no landed record of an owner kind can still count as covered. */
  readonly coveredRuns?: readonly CoveredRun[];
  /** T-732 S2: the v2 money account a v1 account id is linked to FOR THIS STORE, or undefined. */
  readonly accountOf?: (storeId: string, v1AccountId: string) => string | undefined;
  /** Per kind; a kind not listed is `php`. */
  readonly units?: Readonly<Record<string, ReplayUnit | undefined>>;
  /** Kinds that are org-wide (their links carry no store and no date). */
  readonly orgKinds?: ReadonlySet<string>;
  /** S0 proved the v1 ledger complete: a `v1_sync` row is then red, not amber. Default false. */
  readonly ledgerComplete?: boolean;
  /** Label for an org-wide row's "store" cell. */
  readonly orgLabel?: string;
}): MatchRow[] {
  const unitOf = (kind: string): ReplayUnit => input.units?.[kind] ?? 'php';
  const built = input.builtKinds ?? new Set(['sales_day', 'remittance']);
  const covered = (kind: string, storeId: string, date: string): boolean =>
    (input.coveredRuns ?? []).some((r) => r.kinds.includes(kind) && (r.storeIds.length === 0 || r.storeIds.includes(storeId)) && r.dateFrom.localeCompare(date) <= 0 && r.dateTo.localeCompare(date) >= 0);
  const cellWaits = new Map<string, Set<string>>();
  /** Per-record notes from the link (amber, never red): a landed record that wants a person's eye. */
  const recordNotes = new Map<string, string[]>();
  const v1Groups = new Map<string, Map<string, bigint>>();
  type Acc = { kind: string; storeId: string | null; date: string | null; v1Count: number; v1: bigint; v2Count: number; v2: bigint; refused: number; changed: number; expected: number; synced: number };
  const cells = new Map<string, Acc>();
  const cell = (kind: string, storeId: string | null, date: string | null): Acc => {
    const k = keyOf(kind, storeId, date);
    let c = cells.get(k);
    if (!c) {
      c = { kind, storeId, date, v1Count: 0, v1: 0n, v2Count: 0, v2: 0n, refused: 0, changed: 0, expected: 0, synced: 0 };
      cells.set(k, c);
    }
    return c;
  };
  for (const l of input.links) {
    const org = input.orgKinds?.has(l.kind) === true;
    if (!org && (!l.storeId || !l.businessDate)) continue;
    const c = org ? cell(l.kind, null, null) : cell(l.kind, l.storeId, l.businessDate);
    if (GREY_REFUSAL_KINDS.has(l.kind) && l.state === 'refused' && isExpectedRefusal(l.reason)) {
      c.expected += 1;
      continue;
    }
    const early = l.state === 'refused' && GREY_REFUSAL_KINDS.has(l.kind) ? waitingKindOf(l.reason) : undefined;
    if (early) {
      const k = keyOf(l.kind, l.storeId, l.businessDate);
      cellWaits.set(k, (cellWaits.get(k) ?? new Set<string>()).add(early));
      continue;
    }
    if (l.kind === 'expense' && l.state === 'landed' && l.v1Amount !== null && typeof l.v1Checks?.['v1Group'] === 'string') {
      const k = keyOf(l.kind, l.storeId, l.businessDate);
      const g = v1Groups.get(k) ?? new Map<string, bigint>();
      const group = l.v1Checks['v1Group'] as string;
      g.set(group, (g.get(group) ?? 0n) + toCentavos(money(l.v1Amount)));
      v1Groups.set(k, g);
    }
    for (const [flag, note] of [[SUB_CENTAVO_FLAG, 'sub-centavo total in v1'], [RETURN_AFTER_RUN_FLAG, "a return is dated after the run's last day"]] as const) {
      if (l.state !== 'landed' || !l.v1Checks?.[flag]) continue;
      const k = keyOf(l.kind, l.storeId, l.businessDate);
      recordNotes.set(k, [...(recordNotes.get(k) ?? []), note]);
    }
    c.v1Count += 1;
    if (l.v1Amount !== null) c.v1 += toCentavos(money(l.v1Amount));
    if (l.state === 'refused') c.refused += 1;
    else if (l.reason === CHANGED_IN_V1) c.changed += 1;
  }
  for (const t of input.v2) {
    // A day that only has a return (no record of its own) is checked on the sales day, not listed.
    if (t.kind === 'cash_request' && t.count === 0) continue;
    const c = cell(t.kind, t.storeId, t.businessDate);
    c.v2Count += t.count;
    // Points are whole numbers; the links hold them as "n.00", so v2's figure is scaled the same way and ONE integer comparison serves both units.
    c.v2 += unitOf(t.kind) === 'points' ? BigInt(t.amount) * 100n : toCentavos(money(t.amount));
    c.synced += t.synced ?? 0;
  }
  const show = (kind: string, centavos: bigint): string => (unitOf(kind) === 'points' ? (centavos / 100n).toString() : fromCentavos(centavos));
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
      // A handover that waits, or a day v1 has not handed over, is not a difference.
      const notHandedOver = owner === 'remittance' && !landedOf.has(ownerKey) && (cellWaits.has(ownerKey) || (l.v1Checks['remittedAt'] === undefined && l.v1Checks['actualRemittanceCash'] === undefined));
      if (!built.has(owner) || notHandedOver || !(landedOf.has(ownerKey) || covered(owner, l.storeId, l.businessDate))) {
        const set = waiting.get(cellKey) ?? new Set<string>();
        set.add(owner);
        waiting.set(cellKey, set);
        continue;
      }
      if (owner === 'expense') {
        const t = v2Of.get(ownerKey);
        const online = (account: string): bigint =>
          ['expense', ...ONLINE_SPENDERS].reduce((sum, kind) => sum + toCentavos(money(v2Of.get(keyOf(kind, l.storeId, l.businessDate))?.extra?.[`online.${account}`] ?? '0.00')), 0n);
        const found = expenseCheckMismatches(field, value, t, online, l.storeId, input.accountOf);
        // An online figure v2 is SHORT of may be a record not copied yet; one it is over is wrong.
        const short = field === 'less.onlineDeductionsByAccount' && found.every((x) => x.v2 !== 'account not linked' && toCentavos(money(x.v1)) > toCentavos(money(x.v2)));
        const uncopied = short
          ? ONLINE_SPENDERS.filter((kind) => built.has(kind) && (cellWaits.has(keyOf(kind, l.storeId, l.businessDate)) || !(landedOf.has(keyOf(kind, l.storeId, l.businessDate)) || covered(kind, l.storeId!, l.businessDate!))))
          : [];
        if (found.length > 0) {
          if (draftsOf(t) > 0) {
            const set = waiting.get(cellKey) ?? new Set<string>();
            set.add('invoice_verification');
            waiting.set(cellKey, set);
          } else if (uncopied.length > 0) {
            waiting.set(cellKey, new Set([...(waiting.get(cellKey) ?? []), ...uncopied]));
          } else {
            mismatches.set(cellKey, [...(mismatches.get(cellKey) ?? []), ...found]);
          }
        }
        continue;
      }
      if (owner === 'advance') {
        // T-777 S7: what left the cashier till as salary advances, v1 against the advances the replay landed. One that still waits (a cash request float) is amber.
        const v1Text = pesoText(value);
        const v2Text = v2Of.get(ownerKey)?.extra?.['cashFromCashier'] ?? '0.00';
        if (field === 'less.salaryAdvanceCashier' && v1Text !== null && toCentavos(money(v1Text)) !== toCentavos(money(v2Text))) {
          const waits = cellWaits.get(ownerKey);
          if (waits && waits.size > 0) waiting.set(cellKey, new Set([...(waiting.get(cellKey) ?? []), ...waits]));
          else mismatches.set(cellKey, [...(mismatches.get(cellKey) ?? []), { field, v1: v1Text, v2: v2Text }]);
        }
        continue;
      }
      if (owner === 'cash_request') {
        const figure = CASH_REQUEST_COMPARE[field];
        const v1Text = pesoText(value);
        const v2Text = figure ? (v2Of.get(ownerKey)?.extra?.[figure] ?? '0.00') : null;
        if (v2Text !== null && v1Text !== null && toCentavos(money(v1Text)) !== toCentavos(money(v2Text))) {
          mismatches.set(cellKey, [...(mismatches.get(cellKey) ?? []), { field, v1: v1Text, v2: v2Text }]);
        }
        continue;
      }
      if (owner === 'supplier_payment') {
        // T-732 S3: what left the cashier till to suppliers, v1 against the v2 AP payments the replay landed.
        const t = v2Of.get(ownerKey);
        const v1Pay = pesoText(value);
        const v2Pay = t?.extra?.['cashFromCashier'] ?? '0.00';
        if (field === 'less.apPaymentsCashier' && v1Pay !== null && toCentavos(money(v1Pay)) !== toCentavos(money(v2Pay))) {
          // Payments that wait (for an expense not replayed / not yet posted, or a cash request) are not in v2 yet, so the gap is "not landed yet" (amber), not wrong (red).
          const waits = cellWaits.get(ownerKey);
          if (waits && waits.size > 0) waiting.set(cellKey, new Set([...(waiting.get(cellKey) ?? []), ...waits]));
          else mismatches.set(cellKey, [...(mismatches.get(cellKey) ?? []), { field, v1: v1Pay, v2: v2Pay }]);
        }
        continue;
      }
      const compareWith = owner === 'remittance' ? REMITTANCE_COMPARE[field] : undefined;
      const v1Text = pesoText(value);
      if (!compareWith || v1Text === null) continue;
      const total = v2Of.get(ownerKey);
      const v2Text = total?.extra?.[compareWith] ?? '0.00';
      if (toCentavos(money(v1Text)) !== toCentavos(money(v2Text))) {
        const list = mismatches.get(cellKey) ?? [];
        list.push({ field, v1: v1Text, v2: v2Text });
        mismatches.set(cellKey, list);
      }
    }
  }
  // Expense cells: v1 group totals against the v2 category-group totals, and drafts waiting.
  for (const c of cells.values()) {
    if (c.kind !== 'expense') continue;
    const k = keyOf(c.kind, c.storeId, c.date);
    const t = v2Of.get(k);
    const v1g = v1Groups.get(k) ?? new Map<string, bigint>();
    const names = new Set<string>([...v1g.keys(), ...Object.keys(t?.extra ?? {}).filter((e) => e.startsWith('group.')).map((e) => e.slice(6))]);
    for (const g of [...names].sort()) {
      const a = v1g.get(g) ?? 0n;
      const b = toCentavos(money(t?.extra?.[`group.${g}`] ?? '0.00'));
      if (a !== b) mismatches.set(k, [...(mismatches.get(k) ?? []), { field: `group ${g}`, v1: fromCentavos(a), v2: fromCentavos(b) }]);
    }
    if (draftsOf(t) > 0) {
      const set = waiting.get(k) ?? new Set<string>();
      set.add('invoice_verification');
      waiting.set(k, set);
    }
  }
  // What a request v1 closed still holds in v2: "left over" once everything that spends from a float is in for the day, else "still to be explained".
  for (const c of cells.values()) {
    if (c.kind !== 'cash_request' || !c.storeId || !c.date) continue;
    const k = keyOf(c.kind, c.storeId, c.date);
    const held = Object.entries(v2Of.get(k)?.extra ?? {}).filter(([e]) => e.startsWith('left.'));
    if (held.length === 0) continue;
    const copied = FLOAT_SPENDERS.every((kind) => {
      const key = keyOf(kind, c.storeId, c.date);
      const refused = input.links.some((l) => l.kind === kind && l.storeId === c.storeId && l.businessDate === c.date && l.state === 'refused' && !isExpectedRefusal(l.reason));
      return (landedOf.has(key) || covered(kind, c.storeId!, c.date!)) && !refused && draftsOf(v2Of.get(key)) === 0;
    });
    const notes = held.map(([, amount]) => (copied ? `v1 closed this with ₱${amount} left over; settle it on the Cash requests page once the month is final` : `₱${amount} still to be explained by expenses not copied yet`));
    recordNotes.set(k, [...(recordNotes.get(k) ?? []), ...notes]);
  }
  for (const [k, set] of cellWaits) {
    const merged = waiting.get(k) ?? new Set<string>();
    for (const w of set) merged.add(w);
    waiting.set(k, merged);
  }
  return [...cells.values()]
    .map((c): MatchRow => {
      const key = keyOf(c.kind, c.storeId, c.date);
      const equal = c.v1Count === c.v2Count && c.v1 === c.v2 && c.refused === 0 && c.changed === 0 && !mismatches.has(key);
      const state: MatchRow['state'] = !equal ? 'red' : c.synced > 0 ? (input.ledgerComplete ? 'red' : 'amber') : waiting.has(key) || recordNotes.has(key) ? 'amber' : 'green';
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
        expected: c.expected,
        flags: [...flagsOf(c.kind, v2Of.get(key), cellWaits.get(key)), ...unique(recordNotes.get(key) ?? [])],
        difference: show(c.kind, c.v2 - c.v1),
        waiting: [...(waiting.get(key) ?? [])].sort(),
        mismatches: mismatches.get(key) ?? [],
        state,
      };
    })
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeName.localeCompare(b.storeName) || a.kind.localeCompare(b.kind));
}


/** v1 against v2 for the expense-owned checks of a sales day. Cashier cash is one figure; online is compared per v2 money account over everything that left it (an account with no link is a mismatch, said plainly). */
function expenseCheckMismatches(
  field: string,
  value: unknown,
  t: V2Totals | undefined,
  online: (v2Account: string) => bigint,
  storeId: string,
  accountOf: ((storeId: string, v1AccountId: string) => string | undefined) | undefined,
): CheckMismatch[] {
  const out: CheckMismatch[] = [];
  if (field === 'less.cashierExpense') {
    const v1Text = pesoText(value);
    const v2Text = t?.extra?.['cashierCash'] ?? '0.00';
    if (v1Text !== null && toCentavos(money(v1Text)) !== toCentavos(money(v2Text))) out.push({ field, v1: v1Text, v2: v2Text });
  } else if (field === 'less.onlineDeductionsByAccount' && value && typeof value === 'object') {
    for (const [v1Account, amount] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
      const v1Text = pesoText(amount);
      if (v1Text === null || toCentavos(money(v1Text)) === 0n) continue;
      const v2Account = accountOf?.(storeId, v1Account);
      const v2Text = v2Account ? fromCentavos(online(v2Account)) : null;
      if (v2Text === null) out.push({ field: `${field}.${v1Account}`, v1: v1Text, v2: 'account not linked' });
      else if (toCentavos(money(v1Text)) !== toCentavos(money(v2Text))) out.push({ field: `${field}.${v1Account}`, v1: v1Text, v2: v2Text });
    }
  }
  return out;
}
