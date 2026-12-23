/**
 * The one item list of a count, on screen and on paper, and the A4 two-column paginator of the printed sheet (T-390 / WO-18, T-783).
 *
 * Strictly blind: carries no quantity field anywhere, so the sheet can never print an expected count.
 */
import { itemKindLabel, type BaseUnit, type ItemKind, type ItemStatus, type PurchaseUnit } from '@shareat/db/schema';

export interface RawSheetItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: ItemKind;
  readonly baseUnit: BaseUnit;
  readonly status: ItemStatus;
  readonly expenseCategoryId: string | null;
  readonly purchaseUnit: PurchaseUnit | null;
  readonly purchaseFactor: string | null;
}

export interface SheetItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly baseUnit: string;
  readonly category: string;
  readonly purchaseHint: string | null;
}

export const SHEET_ROWS_PER_COLUMN = 32;
export const SHEET_BLANK_ROWS = 10;

export type SheetRow =
  | { readonly kind: 'category'; readonly label: string }
  | { readonly kind: 'item'; readonly item: SheetItem }
  | { readonly kind: 'blank'; readonly index: number };

export interface SheetPage {
  readonly pageNumber: number;
  readonly totalPages: number;
  readonly left: readonly SheetRow[];
  readonly right: readonly SheetRow[];
}

function formatFactor(raw: string): string {
  return raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw;
}

const byText = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });

/** Active stocked items, plus any in `also` (still on the books or already counted), ordered by category then name. */
export function toSheetItems(
  items: readonly RawSheetItem[],
  categoryById: ReadonlyMap<string, string>,
  also?: ReadonlySet<string>,
): SheetItem[] {
  return items
    .filter((i) => i.kind !== 'service' && (i.status === 'active' || also?.has(i.id)))
    .map((i) => ({
      id: i.id,
      code: i.code,
      name: i.name,
      baseUnit: i.baseUnit,
      category: (i.expenseCategoryId ? categoryById.get(i.expenseCategoryId) : undefined) ?? itemKindLabel(i.kind),
      purchaseHint:
        i.purchaseUnit && i.purchaseFactor
          ? `1 ${i.purchaseUnit} = ${formatFactor(i.purchaseFactor)} ${i.baseUnit}`
          : null,
    }))
    .sort((a, b) => byText(a.category, b.category) || byText(a.name, b.name) || byText(a.code, b.code));
}

/**
 * Splits items (grouped by category) plus the trailing blank rows into explicit A4 two-column pages.
 * Never orphans a category heading at the bottom of a column, and labels continued categories at the
 * top of the next column so every page reads clearly on its own.
 */
export function paginateSheetRows(
  items: readonly SheetItem[],
  options?: { readonly rowsPerColumn?: number; readonly blankRows?: number },
): SheetPage[] {
  const rowsPerColumn = Math.max(4, options?.rowsPerColumn ?? SHEET_ROWS_PER_COLUMN);
  const blankRows = Math.max(0, options?.blankRows ?? SHEET_BLANK_ROWS);

  const flat: { row: SheetRow; category: string }[] = [];
  let lastCategory: string | null = null;
  for (const item of items) {
    if (item.category !== lastCategory) {
      flat.push({ row: { kind: 'category', label: item.category }, category: item.category });
      lastCategory = item.category;
    }
    flat.push({ row: { kind: 'item', item }, category: item.category });
  }

  if (blankRows > 0) {
    const blankLabel = 'Found here, not listed';
    flat.push({ row: { kind: 'category', label: blankLabel }, category: blankLabel });
    for (let k = 0; k < blankRows; k++) {
      flat.push({ row: { kind: 'blank', index: k }, category: blankLabel });
    }
  }

  const columns: SheetRow[][] = [];
  let col: SheetRow[] = [];

  for (let i = 0; i < flat.length; i++) {
    const entry = flat[i]!;
    // Never place a category heading as the last row of a column with no item beneath it.
    if (entry.row.kind === 'category' && col.length === rowsPerColumn - 1) {
      columns.push(col);
      col = [];
    }
    if (col.length === rowsPerColumn) {
      columns.push(col);
      col = [];
    }
    if (col.length === 0 && entry.row.kind !== 'category') {
      col.push({ kind: 'category', label: `${entry.category} (cont.)` });
    }
    col.push(entry.row);
  }
  if (col.length > 0 || columns.length === 0) {
    columns.push(col);
  }

  const totalPages = Math.max(1, Math.ceil(columns.length / 2));
  const pages: SheetPage[] = [];
  for (let p = 0; p < totalPages; p++) {
    pages.push({
      pageNumber: p + 1,
      totalPages,
      left: columns[p * 2] ?? [],
      right: columns[p * 2 + 1] ?? [],
    });
  }
  return pages;
}
