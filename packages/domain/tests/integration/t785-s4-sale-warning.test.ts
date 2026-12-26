import { toBusinessDate } from '@shareat/core/datetime';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { stockroomView } from '../../src/stock/stockroom';
import { asOrg, closeAll, sql, world, actorOf } from './_fixtures/t531-day-close';
import { testItemCode } from './_fixtures/item-code';

/**
 * T-785 S4 (WO-25 point 3): which items the stockroom phone warns about. A sale of an à la carte item lowers stock by itself; a package or a refill line lowers
 * nothing (bible row 514), so a rule on those alone must not warn.
 */
config({ path: '.env.local' });
afterAll(async () => {
  await closeAll();
});

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));

async function setup(flag: boolean) {
  const f = await world('live', TODAY);
  const item = async () =>
    (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by) values (${f.orgId}, ${testItemCode()}, ${`Item ${crypto.randomUUID()}`}, 'raw_material', 'kg', ${f.personId}) returning id`)[0]!.id;
  const [porkItem, packageOnly, refillOnly] = [f.stockItemId, await item(), await item()];
  for (const [variantId, itemId] of [[f.menu.unli.variantId, packageOnly], [f.menu.refillRice.variantId, refillOnly]] as const) {
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by) values (${f.orgId}, ${variantId}, 'direct', ${itemId}, 0.2, ${f.personId})`;
  }
  if (flag) await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
  const view = await asOrg(f.orgId, (tx) => stockroomView(tx, actorOf(f.orgId, f.adminId), { storeId: f.storeId }));
  return { view, porkItem, packageOnly, refillOnly };
}

describe('the warning for Used', () => {
  it('names an item an à la carte sale takes, not one only a package or a refill rule names', async () => {
    const { view, porkItem, packageOnly, refillOnly } = await setup(true);
    expect(view.saleItems).toContain(porkItem);
    expect(view.saleItems).not.toContain(packageOnly);
    expect(view.saleItems).not.toContain(refillOnly);
  });

  it('names nothing where sales do not lower stock', async () => {
    const { view } = await setup(false);
    expect(view.saleItems).toEqual([]);
  });
});
