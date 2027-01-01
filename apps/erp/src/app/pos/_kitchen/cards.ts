/**
 * T-529 R1 - the Kitchen tab's cards as pure functions over the polled queue: one card per table, oldest first, lines oldest first, late when a line passes
 * ITS OWN station's SLA (read from the menu's stations, never a number in this file), refill lines tagged. No React, no clock: `nowMs` comes in.
 */
import { standLabel } from '@shareat/domain/pos/stand-label';
import { refillText } from '@shareat/domain/pos/refill-text';
import { seatingCountsText, type SeatingCount } from '@shareat/domain/pos/rules-leaf';
import type { MenuMetaStation } from './menu-meta';

/** T-524 `listKitchenQueue` ticket (`packages/domain/src/pos/sale.ts`). */
export interface KitchenTicket {
  lineId: string;
  sessionId: string;
  standNumber: number | null;
  /** T-655: the table's optional name; the card title is `standLabel`. */
  standName?: string | null;
  sessionMode: string;
  kind: string;
  name: string;
  qty: number;
  note: string | null;
  stationId: string | null;
  addedAtDevice: string;
  askedBy?: string | null;
  /** T-668: `qty` above is what is STILL TO SERVE; these are what the table asked for and what is already out (an older body has neither). */
  orderedQty?: number;
  servedQty?: number;
  /** T-670: a refill of a side (rice, cheese). A meat refill is one and prints without a number. */
  isSide?: boolean;
  /** T-775: the counts and note, on the table's first ticket only (an older body has none). */
  seating?: { counts: SeatingCount[]; note: string | null } | null;
  /** T-800: on a dine-in package line only: the billed guests, and the key of the table's one order of that package. */
  guests?: number;
  groupKey?: string;
}
/** T-800: what one row of the board is (and what the sound remembers): a table's package order, else the line. */
export const rowKeyOf = (t: Pick<KitchenTicket, 'lineId' | 'groupKey'>): string => t.groupKey ?? t.lineId;
const packageNameOf = (name: string): string => name.replace(/( - extra head| \(extra head\))$/, '').replace(/ \(up to \d+\)$/, '');
/** The words the kitchen reads for a table's counts and note, one line each. */
export const seatingLines = (s: { counts?: readonly SeatingCount[] | null; note?: string | null } | null | undefined): string[] => [seatingCountsText(s?.counts), s?.note ?? ''].filter((x) => x !== '');
export interface KitchenCardLine {
  lineId: string;
  name: string;
  qty: number;
  note: string | null;
  tag: 'Refill' | null;
  stationId: string | null;
  /** T-670: false for a refill, whose name already reads "Pork - Bulgogi" (a meat) or "Rice 3" (a side). */
  qtyShown: boolean;
  /** T-800: every line behind a package row. */
  lineIds?: string[];
}
export interface KitchenCard {
  sessionId: string;
  title: string;
  standNumber: number | null;
  takeOut: boolean;
  ageMinutes: number;
  ageLabel: string;
  late: boolean;
  lines: KitchenCardLine[];
  /** T-775: present while a line of the table's first ticket is still on the card. */
  seating?: string[];
}

/** Same as `byId` in _orders/project.ts: string order by code unit, no relational compare (t371 G2). */
export const byId = (x: string, y: string): number => (x === y ? 0 : [x, y].sort()[0] === x ? -1 : 1);

const byAge = (a: KitchenTicket, b: KitchenTicket) => Date.parse(a.addedAtDevice) - Date.parse(b.addedAtDevice) || byId(a.lineId, b.lineId);

/** The rows of the board, each with its oldest line first. */
function rowsOf(sorted: readonly KitchenTicket[]): [KitchenTicket, ...KitchenTicket[]][] {
  const rows = new Map<string, [KitchenTicket, ...KitchenTicket[]]>();
  for (const t of sorted) {
    const row = rows.get(rowKeyOf(t));
    if (row) row.push(t);
    else rows.set(rowKeyOf(t), [t]);
  }
  return [...rows.values()];
}

export function buildKitchenCards(
  tickets: readonly KitchenTicket[],
  o: { stations: readonly Pick<MenuMetaStation, 'id' | 'slaMinutes'>[]; nowMs: number; stationId?: string | null; hiddenLineIds?: ReadonlySet<string> },
): KitchenCard[] {
  const sla = new Map(o.stations.map((s) => [s.id, s.slaMinutes]));
  const bySession = new Map<string, KitchenTicket[]>();
  for (const t of [...tickets].sort(byAge)) {
    if (o.hiddenLineIds?.has(t.lineId)) continue;
    if (o.stationId && t.stationId !== o.stationId) continue;
    bySession.set(t.sessionId, [...(bySession.get(t.sessionId) ?? []), t]);
  }
  // Each group is already oldest first, so the first of a group is the card's oldest line and the groups sort by it.
  return [...bySession.values()]
    .sort((a, b) => byAge(a[0]!, b[0]!))
    .map((lines) => {
      const first = lines[0]!;
      const ageMinutes = Math.max(0, Math.floor((o.nowMs - Date.parse(first.addedAtDevice)) / 60_000));
      const rows = rowsOf(lines);
      const late = rows.some(([l]) => {
        const limit = l.stationId ? sla.get(l.stationId) : undefined;
        return limit !== undefined && (o.nowMs - Date.parse(l.addedAtDevice)) / 60_000 > limit;
      });
      const takeOut = first.standNumber === null;
      const seating = seatingLines(lines.find((l) => l.seating)?.seating);
      return {
        ...(seating.length > 0 ? { seating } : {}),
        sessionId: first.sessionId,
        title: standLabel({ number: first.standNumber, name: first.standName }),
        standNumber: first.standNumber,
        takeOut,
        ageMinutes,
        ageLabel: `${ageMinutes} min`,
        late,
        lines: rows.map((row) => {
          const l = row[0];
          if (l.groupKey !== undefined) {
            const guests = l.guests ?? 0;
            return { lineId: l.lineId, lineIds: row.map((x) => x.lineId), name: `${packageNameOf(l.name)}, ${guests} ${guests === 1 ? 'guest' : 'guests'}`, qty: 1, note: row.find((x) => x.note)?.note ?? null, tag: null, stationId: l.stationId, qtyShown: false };
          }
          const refill = l.kind === 'refill';
          return { lineId: l.lineId, name: refill ? refillText({ name: l.name, qty: l.qty, isSide: l.isSide === true }) : l.name, qty: l.qty, note: l.note, tag: refill ? ('Refill' as const) : null, stationId: l.stationId, qtyShown: !refill };
        }),
      };
    });
}

/** All first, then every station in the order the menu gives them. */
export function stationChips(stations: readonly Pick<MenuMetaStation, 'id' | 'name'>[]): { id: string | null; label: string }[] {
  return [{ id: null, label: 'All' }, ...stations.map((s) => ({ id: s.id, label: s.name }))];
}

export interface StationCounts {
  count: number;
  late: number;
}

/** Active line count and over-SLA line count for All (key `null`) and each station id, skipping optimistically hidden lines. */
export function stationCounts(
  tickets: readonly KitchenTicket[],
  o: { stations: readonly Pick<MenuMetaStation, 'id' | 'slaMinutes'>[]; nowMs: number; hiddenLineIds?: ReadonlySet<string> },
): Map<string | null, StationCounts> {
  const sla = new Map(o.stations.map((s) => [s.id, s.slaMinutes]));
  const all: StationCounts = { count: 0, late: 0 };
  const map = new Map<string | null, StationCounts>([[null, all]]);
  for (const s of o.stations) map.set(s.id, { count: 0, late: 0 });
  for (const [t] of rowsOf(tickets.filter((x) => !o.hiddenLineIds?.has(x.lineId)).sort(byAge))) {
    const limit = t.stationId ? sla.get(t.stationId) : undefined;
    const isLate = limit !== undefined && (o.nowMs - Date.parse(t.addedAtDevice)) / 60_000 > limit;
    all.count += 1;
    if (isLate) all.late += 1;
    if (t.stationId) {
      const st = map.get(t.stationId) ?? { count: 0, late: 0 };
      st.count += 1;
      if (isLate) st.late += 1;
      map.set(t.stationId, st);
    }
  }
  return map;
}

/** T-668: the quantity dialog's number, kept whole and between 1 and what is left. A typed or stepped value outside that is pulled back in; garbage becomes 1. */
export const clampServeQty = (n: number, left: number): number => Math.max(1, Math.min(Math.max(1, Math.floor(left)), Number.isFinite(n) ? Math.floor(n) : 1));

/**
 * T-668: lines the kitchen has just partly served and the next poll has not confirmed yet. `from` is what was left when the tap was made: the entry counts only while the
 * server still says that (a changed number means the poll caught up, so the entry is ignored and dropped). A line with nothing left disappears, as does a card with no lines.
 */
export type PartlyServed = Readonly<Record<string, { from: number; by: number }>>;
export function applyPartlyServed(tickets: readonly KitchenTicket[], partly: PartlyServed): KitchenTicket[] {
  return tickets.flatMap((t) => {
    const p = partly[t.lineId];
    const qty = p && p.from === t.qty ? t.qty - p.by : t.qty;
    return qty > 0 ? [{ ...t, qty }] : [];
  });
}
