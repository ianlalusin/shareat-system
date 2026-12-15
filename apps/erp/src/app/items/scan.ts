/**
 * T-728 S3 - scan to find. A USB or Bluetooth scanner types the code and presses Enter, so a scan arrives as an ordinary search.
 * Pure, no I/O: kept apart from `lib.ts` (which reads the database) so a unit test can import it; `lib.ts` re-exports it.
 */

/** What a search can name exactly. */
export interface ScanTarget {
  id: string;
  code: string;
  barcode: string | null;
}

/**
 * The one item whose BARCODE or CODE equals `q` (case-insensitive, surrounding spaces ignored), or `undefined` when none does or more than
 * one does (a barcode that equals another item's code is ambiguous: show the list, never guess).
 */
export function findExactItem<T extends ScanTarget>(items: readonly T[], q: string): T | undefined {
  const needle = q.trim().toUpperCase();
  if (needle === '') return undefined;
  const hits = items.filter((i) => i.code.toUpperCase() === needle || (i.barcode !== null && i.barcode.toUpperCase() === needle));
  return hits.length === 1 ? hits[0] : undefined;
}
