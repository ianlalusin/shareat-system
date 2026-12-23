/** T-775 - the pure half of the seating sheet. */
import { SEATING_COUNTS_MAX, type SeatingCount, type SnapshotReason } from '@shareat/domain/pos/rules-leaf';

/** What the company counts at seating (Settings > Reason lists, "Seating counts"). A snapshot without the list gives none. */
export const seatingCountLabels = (snapshot: { reasons?: readonly SnapshotReason[] } | null | undefined): string[] =>
  (snapshot?.reasons ?? []).filter((r) => r.kind === 'seating_count').map((r) => r.label).slice(0, SEATING_COUNTS_MAX);

/** v1: each count equals the heads and follows them until the cashier changes that one. */
export const countsOf = (labels: readonly string[], heads: number, touched: Readonly<Record<string, number>>): SeatingCount[] =>
  labels.map((label) => ({ label, qty: touched[label] ?? heads }));

/** Why the take-out Send button is off, or null. The name rule is this screen's only: the server still accepts an old event without one. */
export const takeOutHint = (items: number, name: string): string | null => (items === 0 ? 'Pick at least one item first.' : name.trim() === '' ? 'Enter a name first.' : null);
