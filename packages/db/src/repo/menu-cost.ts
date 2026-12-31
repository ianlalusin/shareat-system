/**
 * T-701 S1 - what one SALE of a menu variant costs, for the Cost and Margin columns of /prices (Menu tab). Read only, advisory display.
 *
 * Source of every figure: `costBasisFor` (items repo; labour included for made items). A variant reaches stock through its depletion rule in force:
 *   direct     -> the item's cost basis x quantity per sale (the quantity is in the item's base unit, like the basis).
 *   recipe     -> (sum of each line's quantity x that line item's cost basis, plus the recipe's standard labour) / the recipe's output quantity.
 *                 One sale = one unit of the recipe's output. Any line with no cost makes the whole variant "no cost yet" (never a partial sum).
 *   no_stock / no rule -> no cost.
 * Display arithmetic only (JS numbers, rounded to centavos at the end); nothing here posts or stores a figure.
 */
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { compareDecimal, decimal, type Decimal } from '@shareat/core/money';
import type { Tx } from '../client';
import { menuVariantPricingRules, type MenuActivePriceSource, type MenuChannel, type MenuCostRuleMode } from '../../schema/menu';
import { productionRecipeLines, productionRecipes } from '../../schema/production';
import { costBasisFor } from './items';
import { rulesInForce } from './menu';

export type VariantCost = { cost: string } | { cost: null; why: 'no_rule' | 'no_stock' | 'no_cost' };

export interface VariantPricingRuleRow {
  id: string;
  orgId: string;
  storeId: string;
  variantId: string;
  manualCost: string | null;
  costRuleMode: MenuCostRuleMode | null;
  costRuleValue: string | null;
  activeSource: MenuActivePriceSource;
  inheritMainPrice: boolean;
  keptStorePrice: string | null;
  keptOnlinePrice: string | null;
  updatedBy: string;
  updatedAt: Date;
}

export interface UpsertPricingRuleInput {
  storeId: string;
  variantId: string;
  manualCost: Decimal<'14,2'> | null;
  costRuleMode: MenuCostRuleMode | null;
  costRuleValue: Decimal<'14,4'> | null;
  activeSource: MenuActivePriceSource;
  inheritMainPrice: boolean;
  updatedBy: string;
}

export async function listPricingRulesForStore(
  tx: Tx,
  orgId: string,
  storeId: string,
  variantIds: readonly string[],
): Promise<Map<string, VariantPricingRuleRow>> {
  const out = new Map<string, VariantPricingRuleRow>();
  if (variantIds.length === 0) return out;
  const rows = await tx
    .select()
    .from(menuVariantPricingRules)
    .where(
      and(
        eq(menuVariantPricingRules.orgId, orgId),
        eq(menuVariantPricingRules.storeId, storeId),
        inArray(menuVariantPricingRules.variantId, [...variantIds]),
      ),
    );
  for (const r of rows) out.set(r.variantId, r);
  return out;
}

export async function upsertPricingRule(tx: Tx, orgId: string, input: UpsertPricingRuleInput): Promise<void> {
  await tx
    .insert(menuVariantPricingRules)
    .values({
      orgId,
      storeId: input.storeId,
      variantId: input.variantId,
      manualCost: input.manualCost,
      costRuleMode: input.costRuleMode,
      costRuleValue: input.costRuleValue,
      activeSource: input.activeSource,
      inheritMainPrice: input.inheritMainPrice,
      updatedBy: input.updatedBy,
      updatedAt: sql`now()`,
    })
    .onConflictDoUpdate({
      target: [menuVariantPricingRules.storeId, menuVariantPricingRules.variantId],
      set: {
        manualCost: input.manualCost,
        costRuleMode: input.costRuleMode,
        costRuleValue: input.costRuleValue,
        activeSource: input.activeSource,
        inheritMainPrice: input.inheritMainPrice,
        updatedBy: input.updatedBy,
        updatedAt: sql`now()`,
      },
    });
}

/** T-797: writes the two kept prices and nothing else (`upsertPricingRule` never does). A null amount clears, and never creates a row. */
export async function setKeptPrice(
  tx: Tx,
  orgId: string,
  input: { storeId: string; variantId: string; channel: MenuChannel; amount: Decimal<'14,2'> | null; updatedBy: string },
): Promise<void> {
  const stamp = { updatedBy: input.updatedBy, updatedAt: sql`now()` };
  const mine = and(eq(menuVariantPricingRules.orgId, orgId), eq(menuVariantPricingRules.storeId, input.storeId), eq(menuVariantPricingRules.variantId, input.variantId));
  if (input.amount === null) {
    if (input.channel === 'store') {
      await tx.update(menuVariantPricingRules).set({ keptStorePrice: sql`NULL`, ...stamp }).where(and(mine, isNotNull(menuVariantPricingRules.keptStorePrice)));
    } else {
      await tx.update(menuVariantPricingRules).set({ keptOnlinePrice: sql`NULL`, ...stamp }).where(and(mine, isNotNull(menuVariantPricingRules.keptOnlinePrice)));
    }
    return;
  }
  const target = [menuVariantPricingRules.storeId, menuVariantPricingRules.variantId];
  const row = { orgId, storeId: input.storeId, variantId: input.variantId, updatedBy: input.updatedBy };
  if (input.channel === 'store') {
    await tx.insert(menuVariantPricingRules).values({ ...row, keptStorePrice: input.amount }).onConflictDoUpdate({ target, set: { keptStorePrice: input.amount, ...stamp } });
  } else {
    await tx.insert(menuVariantPricingRules).values({ ...row, keptOnlinePrice: input.amount }).onConflictDoUpdate({ target, set: { keptOnlinePrice: input.amount, ...stamp } });
  }
}

const centavos = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);

export async function variantCostsFor(tx: Tx, orgId: string, variantIds: readonly string[]): Promise<Map<string, VariantCost>> {
  const out = new Map<string, VariantCost>();
  if (variantIds.length === 0) return out;
  const rules = await rulesInForce(tx, orgId, variantIds);
  const basisMemo = new Map<string, number | null>();
  const basisOf = async (itemId: string): Promise<number | null> => {
    if (!basisMemo.has(itemId)) {
      const b = await costBasisFor(tx, orgId, itemId);
      basisMemo.set(itemId, b ? Number(b.basis) : null);
    }
    return basisMemo.get(itemId) ?? null;
  };
  const recipeIds = [...new Set([...rules.values()].filter((r) => r.mode === 'recipe' && r.recipeId).map((r) => r.recipeId as string))];
  const recipes = recipeIds.length
    ? await tx.select({ id: productionRecipes.id, outputQuantity: productionRecipes.outputQuantity, labour: productionRecipes.standardLabourCost }).from(productionRecipes).where(and(inArray(productionRecipes.id, recipeIds), eq(productionRecipes.status, 'active')))
    : [];
  const lines = recipeIds.length
    ? await tx.select({ recipeId: productionRecipeLines.recipeId, itemId: productionRecipeLines.itemId, quantity: productionRecipeLines.quantity }).from(productionRecipeLines).where(inArray(productionRecipeLines.recipeId, recipeIds))
    : [];
  const recipeCost = new Map<string, number | null>();
  for (const rec of recipes) {
    let total = Number(rec.labour ?? 0);
    let complete = true;
    for (const l of lines.filter((x) => x.recipeId === rec.id)) {
      const b = await basisOf(l.itemId);
      if (b === null) { complete = false; break; }
      total += b * Number(l.quantity);
    }
    const yieldQty = decimal(rec.outputQuantity, '14,3');
    recipeCost.set(rec.id, complete && compareDecimal(yieldQty, decimal(0, '14,3')) > 0 ? total / Number(yieldQty) : null);
  }
  for (const id of variantIds) {
    const rule = rules.get(id);
    if (!rule) { out.set(id, { cost: null, why: 'no_rule' }); continue; }
    if (rule.mode === 'no_stock') { out.set(id, { cost: null, why: 'no_stock' }); continue; }
    if (rule.mode === 'direct' && rule.itemId && rule.quantityPerSale) {
      const b = await basisOf(rule.itemId);
      out.set(id, b === null ? { cost: null, why: 'no_cost' } : { cost: centavos(b * Number(rule.quantityPerSale)) });
      continue;
    }
    const c = rule.recipeId ? recipeCost.get(rule.recipeId) ?? null : null;
    out.set(id, c === null ? { cost: null, why: 'no_cost' } : { cost: centavos(c) });
  }
  return out;
}
