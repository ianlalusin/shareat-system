/**
 * T-701 S2 - the rows of the Branch tab on /prices: every item that has a branch price rule (`item_pricing`), every item with NO rule that a
 * commissary prices from its manual cost (the manual cost is the commissary's fallback, not a price), and every active item sold wholesale
 * (the item's own flag, or a store's exception) with no rule yet - so the FIRST price of a new item can be set from the tab. Read only.
 * The cost, the final price and the margin are worked out by the caller from `costBasisFor` and `computeBranchPrice` (one function each).
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';

export interface BranchPriceRow {
  itemId: string;
  name: string;
  /** null = no branch price rule yet; the item is here because a commissary prices it from a manual cost, or because it is sold wholesale. */
  rule: {
    pricingMode: 'fixed' | 'fixed_markup' | 'percent_markup';
    fixedAmount: string | null;
    fixedMarkupAmount: string | null;
    markupPercent: string | null;
    marginAlertThresholdPct: string | null;
  } | null;
  /** Active commissary offerings with a manual cost (shown as the source when there is no rule). */
  manual: { storeName: string; manualCost: string }[];
}

export async function listBranchPriceRows(tx: Tx, orgId: string): Promise<BranchPriceRow[]> {
  const rules = (await tx.execute(sql`
    select i.id as item_id, i.name, p.pricing_mode, p.fixed_amount::text as fixed_amount, p.fixed_markup_amount::text as fixed_markup_amount,
           p.markup_percent::text as markup_percent, p.margin_alert_threshold_pct::text as margin_alert_threshold_pct
    from item_pricing p join items i on i.id = p.item_id and i.org_id = ${orgId}
    where p.org_id = ${orgId} and i.status = 'active'
  `)) as unknown as Record<string, string | null>[];
  const manuals = (await tx.execute(sql`
    select o.item_id, i.name, s.name as store_name, o.manual_cost::text as manual_cost
    from commissary_item_offerings o
    join items i on i.id = o.item_id and i.org_id = ${orgId}
    join stores s on s.id = o.commissary_store_id and s.org_id = ${orgId}
    where o.org_id = ${orgId} and o.status = 'active' and o.manual_cost is not null and i.status = 'active'
    order by s.name asc
  `)) as unknown as Record<string, string>[];
  // Sold wholesale = what the item page asks before it offers a price (items.sellable_wholesale, or a store exception that says yes).
  const wholesale = (await tx.execute(sql`
    select i.id as item_id, i.name
    from items i
    where i.org_id = ${orgId} and i.status = 'active'
      and (i.sellable_wholesale or exists (
        select 1 from store_item_sellability o where o.item_id = i.id and o.org_id = ${orgId} and o.sellable_wholesale is true))
  `)) as unknown as Record<string, string>[];
  const byItem = new Map<string, BranchPriceRow>();
  for (const r of rules) {
    byItem.set(String(r.item_id), {
      itemId: String(r.item_id),
      name: String(r.name),
      rule: {
        pricingMode: r.pricing_mode as NonNullable<BranchPriceRow['rule']>['pricingMode'],
        fixedAmount: r.fixed_amount ?? null,
        fixedMarkupAmount: r.fixed_markup_amount ?? null,
        markupPercent: r.markup_percent ?? null,
        marginAlertThresholdPct: r.margin_alert_threshold_pct ?? null,
      },
      manual: [],
    });
  }
  for (const w of wholesale) {
    const id = String(w.item_id);
    if (!byItem.has(id)) byItem.set(id, { itemId: id, name: String(w.name), rule: null, manual: [] });
  }
  for (const m of manuals) {
    const id = String(m.item_id);
    const row = byItem.get(id) ?? { itemId: id, name: String(m.name), rule: null, manual: [] };
    row.manual.push({ storeName: String(m.store_name), manualCost: String(m.manual_cost) });
    byItem.set(id, row);
  }
  return [...byItem.values()].sort((a, b) => a.name.localeCompare(b.name));
}
