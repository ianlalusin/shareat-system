import { standLabel } from '@shareat/domain/pos/stand-label';
import type { RefillPacing, RefillTimingsLike } from '@shareat/domain/pos/refill-pacing';

/**
 * T-529 R2 - the stands the refill picker offers: OPEN DINE-IN tables that hold a PACKAGE (a refill belongs to a package), by stand number.
 * The rows are T-524 `listRefillableTables` (already package tables); `packageVariantBySession` lets a caller judge plain `listOpenStands` rows instead.
 */
export interface RefillTableSource {
  sessionId: string;
  standNumber: number | null;
  /** T-655: the table's optional name (the label shows it instead of the number). */
  standName?: string | null;
  mode?: string;
  /** T-681: the package line's name and when the table was seated (v1's server card: package name, "Waiting 2m" / elapsed). */
  packageName?: string | null;
  openedAt?: string | null;
  packageVariantId?: string | null;
  /** Every package variant the table holds (T-524 `listRefillableTables`). Absent: just `packageVariantId`. */
  packageVariantIds?: string[];
  /** T-643: the flavour names chosen at seating (the package line's options). */
  seatFlavours?: string[];
  /** T-653: the same options' ids (one flavour list: they match a refill pill by id). */
  seatFlavourIds?: string[];
  /** T-670 S3: the table's pacing facts and the store's refill timings (advisory warnings; absent in an older body). */
  pacing?: RefillPacing | null;
  timings?: RefillTimingsLike | null;
  /** T-670 S2: the refills already SERVED at this table, per meat (a refill is never on the bill, so this is where they are counted). */
  served?: { total: number; meats: { menuItemId: string; name: string; servedQty: number }[] };
}
export interface RefillTable {
  sessionId: string;
  standNumber: number;
  standName: string | null;
  label: string;
  packageVariantId: string;
  packageName?: string;
  openedAt?: string;
  /** Present when the server listed every package on the table; the picker offers the meats of ALL of them. */
  packageVariantIds?: string[];
  /** T-643: the table's seating flavours; they lead the flavour pills (v1 sorts, never limits). */
  seatFlavours: string[];
  /** T-653: the ids of the same options. A pill matches by id first (both come from the one list), then by name (old per-item groups). */
  seatFlavourIds: string[];
  /** T-670 S3: present only when the server sent them. */
  pacing?: RefillPacing;
  timings?: RefillTimingsLike;
  served?: { total: number; meats: { menuItemId: string; name: string; servedQty: number }[] };
}

export function refillTables(rows: readonly RefillTableSource[], packageVariantBySession?: Readonly<Record<string, string | null | undefined>>): RefillTable[] {
  const out: RefillTable[] = [];
  for (const r of rows) {
    const packageVariantId = packageVariantBySession ? packageVariantBySession[r.sessionId] : r.packageVariantId;
    if (r.mode === 'take_out' || r.standNumber === null || !packageVariantId) continue;
    const all = !packageVariantBySession && r.packageVariantIds && r.packageVariantIds.length > 0 ? { packageVariantIds: r.packageVariantIds } : {};
    out.push({ sessionId: r.sessionId, standNumber: r.standNumber, standName: r.standName ?? null, label: standLabel({ number: r.standNumber, name: r.standName }), packageVariantId, ...(r.packageName ? { packageName: r.packageName } : {}), ...(r.openedAt ? { openedAt: r.openedAt } : {}), seatFlavours: r.seatFlavours ?? [], seatFlavourIds: r.seatFlavourIds ?? [], ...(r.pacing ? { pacing: r.pacing } : {}), ...(r.timings ? { timings: r.timings } : {}), ...(r.served && r.served.total > 0 ? { served: r.served } : {}), ...all });
  }
  return out.sort((a, b) => a.standNumber - b.standNumber);
}

/** T-681 (v1 SessionCard): minutes since the table was seated, "2m" under an hour, "1h 05m" after. Null while the clock or the seating time is unknown. */
export function seatedFor(openedAt: string | null | undefined, nowMs: number): string | null {
  const at = openedAt ? Date.parse(openedAt) : NaN;
  if (!Number.isFinite(at) || nowMs <= 0) return null;
  const min = Math.max(0, Math.floor((nowMs - at) / 60_000));
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
}
