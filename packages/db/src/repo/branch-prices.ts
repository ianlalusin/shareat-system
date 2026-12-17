/**
 * T-701 S2 - the rows of the Branch tab on /prices: every item that has a branch price rule (`item_pricing`), plus every item with NO rule that a
 * commissary prices from its manual cost (read only there; the manual cost is the commissary's fallback, not a price). Read only.
 * The cost, the final price and the margin are worked out by the caller from `costBasisFor` and `computeBranchPrice` (one function each).
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';

export interface BranchPriceRow {
  itemId: string;
  name: string;
  /** null = no branch price rule; the item is here only because a commissary prices it from a manual cost. */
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
  for (const m of manuals) {
    const id = String(m.item_id);
    const row = byItem.get(id) ?? { itemId: id, name: String(m.name), rule: null, manual: [] };
    row.manual.push({ storeName: String(m.store_name), manualCost: String(m.manual_cost) });
    byItem.set(id, row);
  }
  return [...byItem.values()].sort((a, b) => a.name.localeCompare(b.name));
}
