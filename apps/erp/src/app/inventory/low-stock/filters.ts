/**
 * Pure, DB-free view and multi-select category helpers for `/inventory/low-stock`.
 *
 * View tabs:
 *  - `low`   — items currently at or below their threshold (default)
 *  - `setup` — active stock items with no threshold set yet (moving items first)
 *  - `all`   — every active stock item with inline threshold controls
 *
 * Category pills are multi-select (comma-separated in `?cat=`): clicking "Noodles" then "Drinks"
 * shows low-stock noodles AND drinks together.
 */
export type LowStockView = 'low' | 'setup' | 'all';

/** Accepts an array too: the search form posts `view` from a hidden input and the phone select, so it can arrive twice. */
export function parseLowStockView(input: string | readonly string[] | undefined): LowStockView {
  const raw = typeof input === 'string' || input === undefined ? input : input[0];
  if (raw === 'setup' || raw === 'all') return raw;
  return 'low';
}

/** Setup view order: items that already move stock first, then by name. */
export function orderSetupItems<T extends { readonly threshold: string | null; readonly movingWithoutThreshold: boolean; readonly name: string }>(
  items: readonly T[],
): T[] {
  return items
    .filter((i) => i.threshold === null)
    .sort((a, b) => Number(b.movingWithoutThreshold) - Number(a.movingWithoutThreshold) || a.name.localeCompare(b.name));
}

export function categoryKeyOf(label: string): string {
  return (
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'other'
  );
}

/**
 * Resolves the user-facing category pill for an item:
 *   1. expense subcategory name (most specific, e.g. "Noodles", "Drinks")
 *   2. expense category name
 *   3. item kind label fallback (e.g. "Raw material", "Supply")
 */
export function resolveItemCategory(item: {
  readonly kind: string;
  readonly subcategoryName?: string | null;
  readonly categoryName?: string | null;
  readonly kindLabel: string;
}): { readonly key: string; readonly label: string } {
  const label = item.subcategoryName?.trim() || item.categoryName?.trim() || item.kindLabel.trim() || 'Other';
  return { key: categoryKeyOf(label), label };
}

export function parseSelectedCats(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const key = part.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** Additive multi-select toggle: adds `key` if missing, removes it if already active. */
export function toggleCategory(selected: readonly string[], key: string): string[] {
  const normalized = key.trim().toLowerCase();
  if (!normalized) return [...selected];
  if (selected.includes(normalized)) return selected.filter((k) => k !== normalized);
  return [...selected, normalized];
}

export function filterByCategories<T extends { readonly categoryKey: string }>(
  rows: readonly T[],
  selected: readonly string[],
): T[] {
  if (selected.length === 0) return [...rows];
  const allow = new Set(selected);
  return rows.filter((r) => allow.has(r.categoryKey));
}

export function lowStockHref(params: {
  readonly storeId: string;
  readonly view?: LowStockView;
  readonly cats?: readonly string[];
  readonly q?: string;
}): string {
  const sp = new URLSearchParams();
  sp.set('store', params.storeId);
  if (params.view && params.view !== 'low') sp.set('view', params.view);
  if (params.cats && params.cats.length > 0) sp.set('cat', params.cats.join(','));
  if (params.q && params.q.trim() !== '') sp.set('q', params.q.trim());
  return `/inventory/low-stock?${sp.toString()}`;
}

export interface CategoryPill {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly active: boolean;
  readonly href: string;
}

/**
 * Builds the category selector pills for the active view.
 * Counts come from `rows` (post-search, pre-category-filter) so sibling categories remain visible
 * and clickable while filtering. Selected categories with 0 matches stay visible so they can be untoggled.
 */
export function buildCategoryPills(
  rows: readonly { readonly categoryKey: string; readonly categoryLabel: string }[],
  allCategoryLabels: ReadonlyMap<string, string>,
  selected: readonly string[],
  base: { readonly storeId: string; readonly view: LowStockView; readonly q: string },
): CategoryPill[] {
  const counts = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const r of rows) {
    counts.set(r.categoryKey, (counts.get(r.categoryKey) ?? 0) + 1);
    if (!labels.has(r.categoryKey)) labels.set(r.categoryKey, r.categoryLabel);
  }
  for (const key of selected) {
    if (!counts.has(key)) counts.set(key, 0);
    if (!labels.has(key)) labels.set(key, allCategoryLabels.get(key) ?? key);
  }
  const activeSet = new Set(selected);
  return [...counts.entries()]
    .map(([key, count]) => ({
      key,
      label: labels.get(key) ?? key,
      count,
      active: activeSet.has(key),
      href: lowStockHref({
        storeId: base.storeId,
        view: base.view,
        cats: toggleCategory(selected, key),
        q: base.q,
      }),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
