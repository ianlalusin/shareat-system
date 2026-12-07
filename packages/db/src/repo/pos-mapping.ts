/**
 * T-177 wrote POS item mapping and the daily usage pull here. T-685 (Ian, 5 Dec 2026: no store runs ERP v2 with POS v1) retired both writers; the tables
 * (`pos_item_maps`, `pos_map_requests`, `pos_usage_pulls`, `pos_usage_pull_lines`) stay untouched in the database as history. What is left here is the two
 * reads the v2 path still makes: the recipes a rule explodes into (per-sale stock, auto sold-out, the usage tolerance) and the snapshot a historic pull
 * draft holds (the usage tolerance check judges such a draft against it; with no pull draft it returns nothing).
 */
import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { items } from '../../schema/items';
import { productionRecipeLines, productionRecipes } from '../../schema/production';
import { posUsagePullLines, posUsagePulls } from '../../schema/pos-mapping';

// production_recipes / production_recipe_lines - a narrow projection for exploding a rule into stock items.
export interface RecipeForExplosion {
  readonly id: string;
  readonly status: string;
  readonly outputQuantity: string;
  readonly lines: readonly { itemId: string; quantity: string; unit: string; itemBaseUnit: string }[];
}

export async function getRecipesForExplosion(tx: Tx, orgId: string, recipeIds: readonly string[]): Promise<RecipeForExplosion[]> {
  if (recipeIds.length === 0) return [];
  const recipeRows = await tx
    .select({ id: productionRecipes.id, status: productionRecipes.status, outputQuantity: productionRecipes.outputQuantity })
    .from(productionRecipes)
    .where(and(eq(productionRecipes.orgId, orgId), inArray(productionRecipes.id, [...recipeIds])));

  const lineRows = await tx
    .select({
      recipeId: productionRecipeLines.recipeId,
      itemId: productionRecipeLines.itemId,
      quantity: productionRecipeLines.quantity,
      unit: productionRecipeLines.unit,
      itemBaseUnit: items.baseUnit,
    })
    .from(productionRecipeLines)
    .innerJoin(items, eq(items.id, productionRecipeLines.itemId))
    .where(inArray(productionRecipeLines.recipeId, [...recipeIds]))
    // DEF-622: the plan keys an ingredient line by its INDEX, so the read order must not be heap order. Line ids are
    // `uuidv7()` (time-ordered), so id order is the order the lines were written.
    .orderBy(productionRecipeLines.id);

  return recipeRows.map((r) => ({
    id: r.id,
    status: r.status,
    outputQuantity: r.outputQuantity,
    lines: lineRows.filter((l) => l.recipeId === r.id).map((l) => ({ itemId: l.itemId, quantity: l.quantity, unit: l.unit, itemBaseUnit: l.itemBaseUnit })),
  }));
}

/**
 * T-401 S6 A3/A4: what the pull expected of each item in one usage record, summed over the record's linked lines of NON-void pulls
 * (only lines that carry a snapshot). Empty for a record no pull made, and for one made before S6.
 */
export async function draftExpectedByItem(tx: Tx, recordId: string): Promise<Map<string, string>> {
  const rows = await tx
    .select({ itemId: posUsagePullLines.itemId, total: sql<string>`sum(${posUsagePullLines.draftExpectedQty})::text` })
    .from(posUsagePullLines)
    .innerJoin(posUsagePulls, eq(posUsagePulls.id, posUsagePullLines.pullId))
    .where(and(eq(posUsagePullLines.usageRecordId, recordId), ne(posUsagePulls.status, 'void'), isNotNull(posUsagePullLines.draftExpectedQty)))
    .groupBy(posUsagePullLines.itemId);
  return new Map(rows.filter((r) => r.itemId !== null).map((r) => [r.itemId!, r.total]));
}
