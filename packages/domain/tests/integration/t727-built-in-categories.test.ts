/**
 * Ian, 15 Dec 2026: packages, refills and flavours are basic business assets, not categories the owner arranges. The data keeps them as
 * built-in categories (POS and the v1 replay may group by them); the domain refuses to add, rename or retire one, keeps an a la carte item
 * out of one, and files every new package / refill under its own, made on first use. Real Postgres. Each case says [kills: ...].
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createMenuCategory, createMenuItem, editMenuCategory, editMenuItem, reorderMenuCategories, retireMenuCategory } from '@shareat/domain';
import { asOrg, attempt, auditCount, cast, sql } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const refused = (r: { failed: boolean; message: string; error?: unknown }): string => {
  expect(r.failed, 'was refused').toBe(true);
  return (r.error as { userMessage?: string }).userMessage ?? '';
};
const builtIn = async (orgId: string, like: string) =>
  sql<{ id: string; name: string; status: string }[]>`select id, name, status from menu_categories where org_id = ${orgId} and lower(name) like ${like}`;

describe('built-in categories: the guards', () => {
  it('a category cannot be created with a built-in name, in any spelling [kills: guard missing / exact-case only]', async () => {
    const c = await cast('bi-create');
    for (const name of ['Packages', 'refill', 'FLAVORS', ' Flavour ']) {
      const r = await attempt(() => asOrg(c.orgId, (tx) => createMenuCategory(c.admin, { name }, tx)));
      expect(refused(r), name).toMatch(/built-in/);
    }
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from menu_categories where org_id = ${c.orgId}`;
    expect(n!.n, 'only the fixture category exists').toBe(1);
  });

  it('a category cannot be renamed to a built-in name [kills: edit path unguarded]', async () => {
    const c = await cast('bi-rename-into');
    const r = await attempt(() => asOrg(c.orgId, (tx) => editMenuCategory(c.admin, { id: c.categoryId, name: 'Refills' }, tx)));
    expect(refused(r)).toMatch(/built-in/);
  });

  it('a built-in category cannot be renamed or retired, but an ordinary one still can [kills: built-in editable / over-broad guard]', async () => {
    const c = await cast('bi-edit');
    const { id } = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Basic', itemType: 'package' }, tx));
    const [cat] = await builtIn(c.orgId, 'package%');
    expect(cat, 'the package category was made').toBeDefined();
    expect(id).toBeTruthy();
    expect(refused(await attempt(() => asOrg(c.orgId, (tx) => editMenuCategory(c.admin, { id: cat!.id, name: 'Meals' }, tx))))).toMatch(/built-in/);
    expect(refused(await attempt(() => asOrg(c.orgId, (tx) => retireMenuCategory(c.admin, { id: cat!.id }, tx))))).toMatch(/built-in/);
    const [after] = await builtIn(c.orgId, 'package%');
    expect(after).toMatchObject({ name: 'Packages', status: 'active' });
    const ok = await attempt(() => asOrg(c.orgId, (tx) => editMenuCategory(c.admin, { id: c.categoryId, name: 'Drinks' }, tx)));
    expect(ok.failed).toBe(false);
  });

  it('an a la carte item cannot be created in, or moved into, a built-in category [kills: a la carte allowed into built-in]', async () => {
    const c = await cast('bi-alc');
    await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Basic', itemType: 'refill' }, tx));
    const [cat] = await builtIn(c.orgId, 'refill%');
    const into = await attempt(() => asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { categoryId: cat!.id, name: 'Soda', itemType: 'a_la_carte' }, tx)));
    expect(refused(into)).toMatch(/built-in|packages, refills/);
    const made = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { categoryId: c.categoryId, name: 'Soda', itemType: 'a_la_carte' }, tx));
    const moved = await attempt(() => asOrg(c.orgId, (tx) => editMenuItem(c.admin, { id: made.id, categoryId: cat!.id }, tx)));
    expect(refused(moved)).toMatch(/packages, refills/);
    const missing = await attempt(() => asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Tea', itemType: 'a_la_carte' }, tx)));
    expect(refused(missing)).toMatch(/Choose a category/);
  });

  it('a package or refill cannot be moved to an ordinary category [kills: move allowed]', async () => {
    const c = await cast('bi-move');
    const p = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Basic', itemType: 'package' }, tx));
    const r = await attempt(() => asOrg(c.orgId, (tx) => editMenuItem(c.admin, { id: p.id, categoryId: c.categoryId }, tx)));
    expect(refused(r)).toMatch(/built-in group/);
  });
});

describe('built-in categories: a new package or refill is filed by the server', () => {
  it('the built-in category is made on first use (one audit row for it), reused after, and a sent categoryId is ignored [kills: form picks / duplicate made / no audit]', async () => {
    const c = await cast('bi-auto');
    const before = await auditCount(c.orgId);
    const p1 = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { categoryId: c.categoryId, name: 'Basic', itemType: 'package' }, tx));
    expect(await auditCount(c.orgId) - before, 'category create + item create').toBe(2);
    const p2 = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Premium', itemType: 'package' }, tx));
    const r1 = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Pork', itemType: 'refill' }, tx));
    const cats = await sql<{ id: string; name: string }[]>`select id, name from menu_categories where org_id = ${c.orgId} order by name`;
    expect(cats.map((x) => x.name)).toEqual([expect.stringMatching(/^Cat-/), 'Packages', 'Refills']);
    const items = await sql<{ id: string; category_id: string }[]>`select id, category_id from menu_items where id in ${sql([p1.id, p2.id, r1.id])}`;
    const catOf = new Map(items.map((i) => [i.id, i.category_id]));
    expect(catOf.get(p1.id)).toBe(cats.find((x) => x.name === 'Packages')!.id);
    expect(catOf.get(p2.id)).toBe(catOf.get(p1.id));
    expect(catOf.get(r1.id)).toBe(cats.find((x) => x.name === 'Refills')!.id);
  });

  it('an existing built-in category is reused, whatever its spelling [kills: a second "Package" made next to "Packages"]', async () => {
    const c = await cast('bi-reuse');
    const [old] = await sql<{ id: string }[]>`insert into menu_categories (org_id, name, sort_order, status, created_by) values (${c.orgId}, 'package', 5, 'active', ${c.admin.personId}) returning id`;
    const p = await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Basic', itemType: 'package' }, tx));
    const [row] = await sql<{ category_id: string }[]>`select category_id from menu_items where id = ${p.id}`;
    expect(row!.category_id).toBe(old!.id);
    expect(await builtIn(c.orgId, 'package%')).toHaveLength(1);
  });
});

describe('built-in categories: arranging', () => {
  it('the category order is the owner\'s categories only; a built-in one is neither required nor touched [kills: reorder demands the hidden rows]', async () => {
    const c = await cast('bi-reorder');
    await asOrg(c.orgId, (tx) => createMenuItem(c.superAdmin, { name: 'Basic', itemType: 'package' }, tx));
    const two = await asOrg(c.orgId, (tx) => createMenuCategory(c.admin, { name: 'Noodles' }, tx));
    const [pkgBefore] = await sql<{ sort_order: number }[]>`select sort_order from menu_categories where org_id = ${c.orgId} and name = 'Packages'`;
    const r = await asOrg(c.orgId, (tx) => reorderMenuCategories(c.admin, { ids: [two.id, c.categoryId] }, tx));
    expect(r.changed).toBe(true);
    const [pkgAfter] = await sql<{ sort_order: number }[]>`select sort_order from menu_categories where org_id = ${c.orgId} and name = 'Packages'`;
    expect(pkgAfter!.sort_order).toBe(pkgBefore!.sort_order);
  });
});
