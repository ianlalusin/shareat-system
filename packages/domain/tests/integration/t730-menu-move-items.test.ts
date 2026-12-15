/**
 * T-730: the Add-on switch is gone (`sold_in_package_session` is derived from the type) and `moveMenuItemsToCategory` moves many a la carte items
 * into one category all or nothing. Real Postgres. Actors: admin holds manage_menu (the cast's admin); staff does not.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { createMenuItem, editMenuItem, moveMenuItemsToCategory, MENU_MOVE_MAX } from '@shareat/domain';

import { asOrg, attempt, auditCount, cast, expectSentence, rawItem, sql, uid } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const category = async (c: Awaited<ReturnType<typeof cast>>, name: string, status = 'active') => {
  const [r] = await sql<{ id: string }[]>`insert into menu_categories (org_id, name, sort_order, status, created_by) values (${c.orgId}, ${`${name} ${uid('c')}`}, 0, ${status}, ${c.admin.personId}) returning id`;
  return r!.id;
};
const where = async (itemId: string) => (await sql<{ category_id: string }[]>`select category_id from menu_items where id = ${itemId}`)[0]!.category_id;
const unli = async (itemId: string) => (await sql<{ s: boolean }[]>`select sold_in_package_session as s from menu_items where id = ${itemId}`)[0]!.s;

describe('the unli flag follows the type (no switch)', () => {
  it('createMenuItem: an a la carte item is orderable by unli tables, a package is not; no input can change it', async () => {
    const c = await cast('t730-flag');
    const a = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { categoryId: c.categoryId, name: 'Fries', itemType: 'a_la_carte' }, tx));
    const p = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Unli Pork', itemType: 'package' }, tx));
    expect(await unli(a.id)).toBe(true);
    expect(await unli(p.id)).toBe(false);
  });
  it('editMenuItem leaves it alone on an unrelated edit, and a rename of an a la carte item keeps it true', async () => {
    const c = await cast('t730-flag2');
    const { itemId } = await rawItem(c);
    await asOrg(c.orgId, (tx) => editMenuItem(c.admin, { id: itemId, name: 'Renamed' }, tx));
    expect(await unli(itemId)).toBe(true);
  });
});

describe('moveMenuItemsToCategory', () => {
  it('moves every item in ONE call, one audit row per item, and skips an item already there', async () => {
    const c = await cast('t730-move');
    const to = await category(c, 'Drinks');
    const a = await rawItem(c);
    const b = await rawItem(c);
    const already = await rawItem(c);
    await sql`update menu_items set category_id = ${to} where id = ${already.itemId}`;
    const before = await auditCount(c.orgId);
    const r = await asOrg(c.orgId, (tx) => moveMenuItemsToCategory(c.admin, { categoryId: to, itemIds: [a.itemId, b.itemId, already.itemId, a.itemId] }, tx));
    expect(r.moved).toBe(2);
    expect(await where(a.itemId)).toBe(to);
    expect(await where(b.itemId)).toBe(to);
    expect((await auditCount(c.orgId)) - before).toBe(2);
  });
  it('all or nothing: one package among the ticked items refuses the whole save in a sentence and nothing moves', async () => {
    const c = await cast('t730-atomic');
    const to = await category(c, 'Drinks');
    const a = await rawItem(c);
    const pkg = await rawItem(c, 'package');
    const before = await auditCount(c.orgId);
    const r = await attempt(() => asOrg(c.orgId, (tx) => moveMenuItemsToCategory(c.admin, { categoryId: to, itemIds: [a.itemId, pkg.itemId] }, tx)));
    expectSentence(r, 'package in the move');
    expect(await where(a.itemId)).toBe(c.categoryId);
    expect(await auditCount(c.orgId)).toBe(before);
  });
  it('a built-in target (Packages / Refills) and a retired target are refused', async () => {
    const c = await cast('t730-target');
    const a = await rawItem(c);
    const builtIn = await sql<{ id: string }[]>`insert into menu_categories (org_id, name, sort_order, status, created_by) values (${c.orgId}, 'Packages', 0, 'active', ${c.admin.personId}) returning id`;
    const retired = await category(c, 'Old', 'retired');
    for (const [id, what] of [[builtIn[0]!.id, 'built-in'], [retired, 'retired']] as const) {
      const r = await attempt(() => asOrg(c.orgId, (tx) => moveMenuItemsToCategory(c.admin, { categoryId: id, itemIds: [a.itemId] }, tx)));
      expectSentence(r, `${what} target`);
    }
    expect(await where(a.itemId)).toBe(c.categoryId);
  });
  it('needs manage_menu: staff is refused and nothing moves', async () => {
    const c = await cast('t730-gate');
    const to = await category(c, 'Drinks');
    const a = await rawItem(c);
    const r = await attempt(() => asOrg(c.orgId, (tx) => moveMenuItemsToCategory(c.staff, { categoryId: to, itemIds: [a.itemId] }, tx)));
    expect(r.failed).toBe(true);
    expect(await where(a.itemId)).toBe(c.categoryId);
  });
  it('no items, and more than the limit, are refused in a sentence', async () => {
    const c = await cast('t730-limit');
    const to = await category(c, 'Drinks');
    const none = await attempt(() => asOrg(c.orgId, (tx) => moveMenuItemsToCategory(c.admin, { categoryId: to, itemIds: [] }, tx)));
    expectSentence(none, 'no items');
    const ids = Array.from({ length: MENU_MOVE_MAX + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const many = await attempt(() => asOrg(c.orgId, (tx) => moveMenuItemsToCategory(c.admin, { categoryId: to, itemIds: ids }, tx)));
    expectSentence(many, 'too many');
  });
});
