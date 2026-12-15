/**
 * T-730 S1 (migration 0326): `menu_items.sold_in_package_session` is derived from the type. CHECK menu_items_unli_order_matches_type:
 * an a la carte item is always orderable by an unli table, a package or refill never. Real Postgres, raw SQL as the migration role.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { menuFixture, refusal, sql, uid } from './_fixtures/t401-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const ins = (f: { orgId: string; categoryId: string; personId: string }, type: string, soldALaCarte: boolean, unli: boolean) =>
  sql`insert into menu_items (org_id, category_id, name, item_type, sold_a_la_carte, sold_in_package_session, diner_orderable, sort_order, status, created_by)
      values (${f.orgId}, ${f.categoryId}, ${uid('I')}, ${type}, ${soldALaCarte}, ${unli}, true, 0, 'active', ${f.personId})`;

describe('menu_items_unli_order_matches_type', () => {
  it('a la carte true is accepted; a la carte false is refused (23514)', async () => {
    const f = await menuFixture('t730a');
    expect(await refusal(() => ins(f, 'a_la_carte', true, true))).toBeUndefined();
    expect((await refusal(() => ins(f, 'a_la_carte', true, false)))?.code).toBe('23514');
  });
  it('a package or refill can never be true (23514); false is accepted [kills: a check that only guards one direction]', async () => {
    const f = await menuFixture('t730b');
    expect(await refusal(() => ins(f, 'package', false, false))).toBeUndefined();
    expect(await refusal(() => ins(f, 'refill', false, false))).toBeUndefined();
    expect((await refusal(() => ins(f, 'package', false, true)))?.code).toBe('23514');
    expect((await refusal(() => ins(f, 'refill', false, true)))?.code).toBe('23514');
  });
  it('an update that would break it is refused: flipping the flag on an existing a la carte item', async () => {
    const f = await menuFixture('t730c');
    const err = await refusal(() => sql`update menu_items set sold_in_package_session = false where id = ${f.itemId}`);
    expect(err?.code).toBe('23514');
  });
});
