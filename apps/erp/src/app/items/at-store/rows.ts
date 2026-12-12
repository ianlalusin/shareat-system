/**
 * T-696 - the rows of "Items at this store": pure (no database, no React), so the page, the client table and the tests share one definition
 * of "what this store answers", "differs from the company default" and each chip.
 */
import { arrangeFamilies } from '../arrange-families';

export type TickFlag = 'purchasable' | 'retail' | 'wholesale';
export const TICK_FLAGS: readonly TickFlag[] = ['purchasable', 'retail', 'wholesale'];

export type Ticks = Record<TickFlag, boolean>;

export interface TickItem {
  id: string;
  name: string;
  code: string;
  kind: string;
  status: string;
  variantOfItemId: string | null;
  categoryLabel: string | null;
  /** The company default (items.*). */
  orgDefault: Ticks;
  /** What this store answers right now (override, else the company default). */
  ticks: Ticks;
  /** True per flag when this store's answer is its own and differs from the company default. */
  differs: Ticks;
  isService: boolean;
}

export const SHOWS = ['all', 'bought', 'retail', 'wholesale', 'changed'] as const;
export type Show = (typeof SHOWS)[number];
export const SHOW_LABEL: Record<Show, string> = {
  all: 'All',
  bought: 'Bought',
  retail: 'Sold à la carte',
  wholesale: 'Sold to other stores',
  changed: 'Changed for this store',
};
export const STATUSES = ['active', 'inactive', 'all'] as const;
export type StatusFilter = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<StatusFilter, string> = { active: 'Active', inactive: 'Inactive', all: 'All' };

export function parseShow(v: string | undefined): Show {
  return SHOWS.find((s) => s === v) ?? 'all';
}
export function parseStatus(v: string | undefined): StatusFilter {
  return STATUSES.find((s) => s === v) ?? 'active';
}

interface ItemLike {
  id: string;
  name: string;
  code: string;
  kind: string;
  status: string;
  variantOfItemId: string | null;
  expenseCategoryId: string | null;
  isPurchasable: boolean;
  sellableRetail: boolean;
  sellableWholesale: boolean;
}
interface OverrideLike {
  itemId: string;
  isPurchasable: boolean | null;
  sellableRetail: boolean | null;
  sellableWholesale: boolean | null;
}

/** One row per item that is not merged. A service is always bought and never sold, whatever a stray flag says. */
export function buildTickItems(items: readonly ItemLike[], overrides: readonly OverrideLike[], categoryLabel: ReadonlyMap<string, string>): TickItem[] {
  const byItem = new Map(overrides.map((o) => [o.itemId, o]));
  return items
    .filter((i) => i.status !== 'merged')
    .map((i) => {
      const o = byItem.get(i.id);
      const orgDefault: Ticks = { purchasable: i.isPurchasable, retail: i.sellableRetail, wholesale: i.sellableWholesale };
      const own: Record<TickFlag, boolean | null> = { purchasable: o?.isPurchasable ?? null, retail: o?.sellableRetail ?? null, wholesale: o?.sellableWholesale ?? null };
      const isService = i.kind === 'service';
      const ticks: Ticks = {
        purchasable: isService ? true : own.purchasable ?? orgDefault.purchasable,
        retail: isService ? false : own.retail ?? orgDefault.retail,
        wholesale: isService ? false : own.wholesale ?? orgDefault.wholesale,
      };
      const differs: Ticks = {
        purchasable: !isService && own.purchasable !== null && own.purchasable !== orgDefault.purchasable,
        retail: !isService && own.retail !== null && own.retail !== orgDefault.retail,
        wholesale: !isService && own.wholesale !== null && own.wholesale !== orgDefault.wholesale,
      };
      return {
        id: i.id, name: i.name, code: i.code, kind: i.kind, status: i.status, variantOfItemId: i.variantOfItemId,
        categoryLabel: i.expenseCategoryId ? categoryLabel.get(i.expenseCategoryId) ?? null : null,
        orgDefault, ticks, differs, isService,
      };
    });
}

/** Merged items never reach here: buildTickItems leaves them out. */
export function statusMatches(status: string, filter: StatusFilter): boolean {
  return filter === 'all' || status === filter;
}

export function showMatches(r: Pick<TickItem, 'ticks' | 'differs'>, show: Show): boolean {
  switch (show) {
    case 'all': return true;
    case 'bought': return r.ticks.purchasable;
    case 'retail': return r.ticks.retail;
    case 'wholesale': return r.ticks.wholesale;
    case 'changed': return r.differs.purchasable || r.differs.retail || r.differs.wholesale;
  }
}

export function arrangeTickRows(rows: readonly TickItem[]) {
  return arrangeFamilies(rows);
}
