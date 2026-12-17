/**
 * T-701 S2 (audit nit from S1) - variantCostsFor costs a recipe-mode variant from an ACTIVE recipe only, the same rule depletion uses.
 * A recipe set 'inactive' is not costed: the variant reads "no cost yet", never a figure from a recipe that no longer depletes stock.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';

import { variantCostsFor } from '../../src/repo/menu-cost';
import type { Tx } from '../../src/client';
import { menuFixture, sql } from './_fixtures/t401-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const tx = drizzle(sql) as unknown as Tx;

async function recipeVariant(hint: string, status: 'active' | 'inactive') {
  const f = await menuFixture(hint);
  // A labour-only recipe (no lines): one sale costs labour / output quantity = 12.00 / 2 = 6.00.
  await sql`update production_recipes set standard_labour_cost = 12, output_quantity = 2, status = ${status} where id = ${f.recipeId}`;
  await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, created_by) values (${f.orgId}, ${f.variantId}, 'recipe', ${f.recipeId}, ${f.personId})`;
  return f;
}

describe('T-701 S2: variantCostsFor uses active recipes only', () => {
  it('an active recipe is costed', async () => {
    const f = await recipeVariant('act', 'active');
    expect((await variantCostsFor(tx, f.orgId, [f.variantId])).get(f.variantId)).toEqual({ cost: '6.00' });
  });
  it('an inactive recipe is not costed: no cost yet', async () => {
    const f = await recipeVariant('ina', 'inactive');
    expect((await variantCostsFor(tx, f.orgId, [f.variantId])).get(f.variantId)).toEqual({ cost: null, why: 'no_cost' });
  });
});
