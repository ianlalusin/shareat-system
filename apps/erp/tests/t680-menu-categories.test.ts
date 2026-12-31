/**
 * T-680 (Ian, 5 Dec 2026: "/menu is live so catalogue is just a duplicate - delete that page and whatever might get lost transfer to menu page").
 * Pure and source-level pins for the move: the redirect map, the Categories tab's item filters, and the wiring on /menu that carries each catalogue
 * function. The rendered page (who sees which control, search, Holds N, Position n of N, retired) is pinned in integration/t401-s4-catalog.test.ts.
 * Each case says [kills: ...] the mutant it goes red on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogueRedirect } from '../src/app/menu/catalogue/redirect';
import { CAT_SHOWS, itemsForShow } from '../src/app/menu/CategoriesTab';
import { readTab, TABS } from '../src/app/menu/one-page-data';
import type { OverviewItem } from '../src/app/menu/lib';

const src = (p: string): string => readFileSync(join(__dirname, '../src', p), 'utf8');
const S = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('/menu/catalogue redirects to /menu', () => {
  it('the old Type filter picks the matching tab [kills: type ignored / wrong tab]', () => {
    expect(catalogueRedirect({ type: 'a_la_carte' }).tab).toBe('items');
    expect(catalogueRedirect({ type: 'package' }).tab).toBe('packages');
    expect(catalogueRedirect({ type: 'refill' }).tab).toBe('refills');
    expect(catalogueRedirect({}).tab).toBe('categories');
  });
  it('the old Status / Only filters ride on the Categories tab [kills: filter dropped]', () => {
    expect(catalogueRedirect({ status: 'retired' })).toEqual({ tab: 'categories', show: 'retired' });
    expect(catalogueRedirect({ filter: 'no_rule' })).toEqual({ tab: 'categories', show: 'norule' });
    expect(catalogueRedirect({ filter: 'not_offered', store: S })).toEqual({ tab: 'categories', store: S, show: 'notoffered' });
  });
  it('a forged type, status, filter or store falls back and never reaches the address [kills: raw value passed through]', () => {
    expect(catalogueRedirect({ type: '<script>', status: 'x', filter: 'y', store: 'nope' })).toEqual({ tab: 'categories' });
    expect(catalogueRedirect({ type: 'package', store: '../../evil' })).toEqual({ tab: 'packages' });
  });
  it('the page itself is only a redirect, behind the same page access [kills: the old page left in place]', () => {
    const s = src('app/menu/catalogue/page.tsx');
    expect(s).toContain("redirectWithFlash('/menu', catalogueRedirect(");
    expect(s).toContain("requirePageAccess('/menu/catalogue')");
    expect(s).not.toMatch(/<Page\b|FormModal|retireCategoryAction/);
  });
  it('every redirect target is a tab /menu reads and a value the flash address allows [kills: tab/show missing from the closed lists]', () => {
    const flash = src('lib/flash.ts');
    const tabRe = new RegExp(flash.match(/^\s*tab: (\/.*\/),$/m)![1]!.slice(1, -1));
    const showRe = new RegExp(flash.match(/^\s*show: (\/.*\/),$/m)![1]!.slice(1, -1));
    for (const t of ['items', 'packages', 'refills', 'categories'] as const) {
      expect(tabRe.test(t), t).toBe(true);
      expect(readTab(t)).toBe(t);
    }
    expect(readTab('setup')).toBe('hours');
    for (const sh of ['norule', 'notoffered', 'retired']) expect(showRe.test(sh), sh).toBe(true);
    expect(TABS).toContain('categories');
  });
});

const item = (o: Partial<OverviewItem>): OverviewItem => ({ id: 'i', categoryId: 'c', name: 'X', itemType: 'a_la_carte', status: 'active', missingRule: false, offeredAtStore: true, variantLabels: [], ...o });
describe('Categories tab item filters (the old catalogue Status / Only)', () => {
  const rows = [
    item({ id: 'ok' }),
    item({ id: 'norule', missingRule: true }),
    item({ id: 'off', offeredAtStore: false }),
    item({ id: 'old', status: 'retired', missingRule: true, offeredAtStore: false }),
  ];
  const ids = (show: (typeof CAT_SHOWS)[number]) => itemsForShow(rows, show).map((r) => r.id);
  it('Active hides retired items [kills: status ignored]', () => expect(ids('all')).toEqual(['ok', 'norule', 'off']));
  it('Missing a stock rule keeps only those, and not retired ones [kills: filter ignored]', () => expect(ids('norule')).toEqual(['norule']));
  it('Not sold at the store keeps only items not offered there [kills: filter ignored; null offered counts as offered]', () => {
    expect(ids('notoffered')).toEqual(['off']);
    expect(itemsForShow([item({ id: 'n', offeredAtStore: null })], 'notoffered')).toEqual([]);
  });
  it('Retired shows the retired items only [kills: retired chip shows active]', () => expect(ids('retired')).toEqual(['old']));
});

describe('what the catalogue carried is wired on /menu', () => {
  const page = src('app/menu/page.tsx');
  const tab = src('app/menu/CategoriesTab.tsx');
  it('+ Category (manage_menu) and + Item (add_menu_item) are header buttons posting the same actions [kills: modal dropped / ungated]', () => {
    expect(page).toMatch(/data\.canManage && \(\s*<FormModal trigger="\+ Category"[\s\S]*?action=\{createCategoryAction\}/);
    expect(page).toMatch(/canAddItem && \(\s*<FormModal trigger="\+ Item"[\s\S]*?action=\{createItemAction\}/);
    expect(page).toContain("extra.held.has('add_menu_item')");
  });
  it('the Uses-no-stock banner shows only with set_menu_depletion and a count above 0 [kills: ungated / always shown]', () => {
    expect(page).toContain("extra.held.has('set_menu_depletion') && extra.needNoStock > 0");
    expect(page).toContain('action={setNoStockForPackagesAndRefillsAction}');
    expect(page).toContain("held.has('set_menu_depletion') ? await countPackageRefillVariantsNeedingNoStock");
  });
  it('the header links: Prices, Arrange order (manage_menu), Request an item [kills: link dropped / ungated]', () => {
    expect(page).toContain('href="/prices"');
    expect(page).toMatch(/data\.canManage && \(\s*<Link href="\/menu\/arrange"/);
    expect(page).toContain('href="/menu/requests"');
  });
  it('the Categories tab keeps rename, retire (type the name), position + Arrange, the active count, badges, empty message [kills: any dropped]', () => {
    expect(tab).toContain('action={editCategoryAction}');
    expect(tab).toMatch(/tier="retype"[\s\S]*expectedName=\{c\.name\}/);
    expect(tab).toContain('`${activePosition.get(c.id)} of ${activeCategoryCount}`');
    expect(tab).toContain('/menu/arrange?category=${c.id}');
    expect(tab).toContain('`${holds} active');
    expect(tab).toContain('label="No stock rule"');
    expect(tab).toContain('There are no categories yet.');
    expect(tab).toContain('href={`/menu/items/${i.id}`}');
  });
  it('the category controls are for manage_menu only [kills: gate dropped]', () => {
    expect(tab).toContain("const manage = canManage && c.status === 'active';");
    expect(tab).toMatch(/const controls: RowControl\[\] = manage\s*\?/); // Add items and Edit (which holds Retire)
    expect(tab).toMatch(/\{manage && \(\s*<div[^>]*>\s*<Link href=\{`\/menu\/arrange/);
  });
  it('search matches the item name, its variant labels and the category name [kills: a field dropped]', () => {
    expect(page).toMatch(/matchesQuery\(q, i\.name, catName\.get\(i\.categoryId\), \.\.\.i\.variantLabels\)/);
  });
  it('Add package / Add refill open the + Item window on that type, not the deleted page [kills: link to /menu/catalogue]', () => {
    expect(page).toContain("add=${tab === 'packages' ? 'package' : 'refill'}");
    expect(page).toContain("initialType={addType ?? 'a_la_carte'}"); // the type select lives in AddItemFields (T-727 built-in categories)
    expect(page).not.toContain('/menu/catalogue');
  });
  it('every category action returns to the Categories tab of /menu [kills: still redirecting to the deleted page]', () => {
    const a = src('app/menu/actions.ts');
    expect(a).toContain("const PATH = '/menu';");
    expect(a).toContain("const BACK = { tab: 'categories' }");
    expect(a).not.toMatch(/redirectWithFlash\(PATH, \{\}/);
  });
  it('nothing in the app still links to /menu/catalogue (the nav has no Catalogue entry)', () => {
    expect(src('components/nav.tsx')).not.toContain('/menu/catalogue');
    expect(src('app/menu/setup-helpers.ts')).not.toContain('/menu/catalogue');
    expect(src('app/menu/PackageControls.tsx')).not.toContain('/menu/catalogue');
  });
});

describe('built-in categories stay out of the owner\'s screens (Ian, 15 Dec 2026)', () => {
  it('the category list every /menu screen reads leaves built-in names out [kills: Packages/Refills/Flavours shown under Categories]', () => {
    expect(src('app/menu/lib.ts')).toMatch(/all\.filter\(\(c\) => !builtInCategoryKind\(c\.name\)\)/);
    expect(src('app/menu/one-page-data.ts')).toContain("c.status === 'active' && !builtInCategoryKind(c.name)");
  });
  it('/menu/arrange lists only the owner\'s categories [kills: built-in rows in the arrange list]', () => {
    expect(src('app/menu/arrange/page.tsx')).toContain('everyCategory.filter((c) => !builtInCategoryKind(c.label))');
  });
  it('the + Item window and the item page ask for a category only for an a la carte item [kills: picker shown for a package or refill]', () => {
    expect(src('app/menu/AddItemFields.tsx')).toContain("{type === 'a_la_carte' && children}");
    const itemPage = src('app/menu/items/[id]/page.tsx');
    expect(itemPage).toContain("{item.itemType === 'a_la_carte' && (\n                <Field label=\"Category\"");
    // [kills: a hidden built-in current category missing from the select, so saving another field silently moves the item]
    expect(itemPage).toContain('!data.categories.some((c) => c.id === data.category!.id)');
    expect(src('app/menu/actions.ts')).toContain("itemType === 'a_la_carte' ? requireId(fd, 'categoryId'");
  });
});
