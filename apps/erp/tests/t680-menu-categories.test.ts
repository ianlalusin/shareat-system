/**
 * T-680 (Ian, 5 Dec 2026: "/menu is live so catalogue is just a duplicate - delete that page and whatever might get lost transfer to menu page").
 * Pure and source-level pins for the move: the redirect map, the retired-item filter, and the wiring on /menu that carries each catalogue
 * function (T-794: on the À la carte tab). The rendered page is pinned in integration/t401-s4-catalog.test.ts and t794-menu-one-list.test.ts.
 * Each case says [kills: ...] the mutant it goes red on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { catalogueRedirect } from '../src/app/menu/catalogue/redirect';
import { retiredItems } from '../src/app/menu/ItemsTab';
import { ITEM_SHOWS } from '../src/app/menu/items-helpers';
import { readTab, TABS } from '../src/app/menu/one-page-data';
import type { OverviewItem } from '../src/app/menu/lib';

vi.mock('../src/app/menu/package-actions', () => ({}));
vi.mock('../src/app/menu/item-actions', () => ({}));
vi.mock('../src/app/menu/actions', () => ({}));

const src = (p: string): string => readFileSync(join(__dirname, '../src', p), 'utf8');
const S = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('/menu/catalogue redirects to /menu', () => {
  it('the old Type filter picks the matching tab [kills: type ignored / wrong tab]', () => {
    expect(catalogueRedirect({ type: 'a_la_carte' }).tab).toBe('items');
    expect(catalogueRedirect({ type: 'package' }).tab).toBe('packages');
    expect(catalogueRedirect({ type: 'refill' }).tab).toBe('refills');
    expect(catalogueRedirect({}).tab).toBe('items');
  });
  it('the old Status / Only filters become chips of the À la carte tab [kills: filter dropped]', () => {
    expect(catalogueRedirect({ status: 'retired' })).toEqual({ tab: 'items', show: 'retired' });
    expect(catalogueRedirect({ filter: 'no_rule' })).toEqual({ tab: 'items', show: 'needs' });
    expect(catalogueRedirect({ filter: 'not_offered', store: S })).toEqual({ tab: 'items', store: S, show: 'off' });
  });
  it('a forged type, status, filter or store falls back and never reaches the address [kills: raw value passed through]', () => {
    expect(catalogueRedirect({ type: '<script>', status: 'x', filter: 'y', store: 'nope' })).toEqual({ tab: 'items' });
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
    for (const t of ['items', 'packages', 'refills'] as const) {
      expect(tabRe.test(t), t).toBe(true);
      expect(readTab(t)).toBe(t);
    }
    expect(readTab('setup')).toBe('hours');
    for (const sh of ['needs', 'off', 'retired']) {
      expect(showRe.test(sh), sh).toBe(true);
      expect(ITEM_SHOWS).toContain(sh);
    }
  });
  it('an old bookmark or link to ?tab=categories lands on the À la carte tab, with its filter [kills: falls back to Packages]', () => {
    expect(readTab('categories')).toBe('items');
    expect(TABS).not.toContain('categories');
    expect(src('app/menu/page.tsx')).toContain("sp.show === 'norule' ? 'needs' : sp.show === 'notoffered' ? 'off' : sp.show");
  });
});

const item = (o: Partial<OverviewItem>): OverviewItem => ({ id: 'i', categoryId: 'c', name: 'X', itemType: 'a_la_carte', status: 'active', missingRule: false, offeredAtStore: true, variantLabels: [], ...o });
describe('the Retired view', () => {
  const categories = [{ id: 'c', name: 'Drinks', status: 'active' }] as never;
  const overview = [item({ id: 'ok' }), item({ id: 'old', name: 'Old Cola', status: 'retired' }), item({ id: 'set', status: 'retired', itemType: 'package' })];
  it('shows retired à la carte items only, and the search narrows it [kills: active items or packages listed]', () => {
    expect(retiredItems({ categories, overview, q: '' }).map((i) => i.id)).toEqual(['old']);
    expect(retiredItems({ categories, overview, q: 'drinks' }).map((i) => i.id)).toEqual(['old']);
    expect(retiredItems({ categories, overview, q: 'tea' })).toEqual([]);
  });
});

describe('what the catalogue carried is wired on /menu', () => {
  const page = src('app/menu/page.tsx');
  const tab = src('app/menu/ItemsTab.tsx');
  const actionsRow = src('app/menu/CategoryActions.tsx');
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
  it('the category rows keep rename, retire (type the name), Arrange, the badges and the empty message [kills: any dropped]', () => {
    expect(actionsRow).toContain('action={editCategoryAction}');
    expect(actionsRow).toMatch(/tier="retype"[\s\S]*expectedName=\{c\.name\}/);
    expect(actionsRow).toContain('/menu/arrange?category=${c.id}');
    expect(tab).toContain('<Badge status="retired" />');
    expect(tab).toContain('There are no categories yet.');
    expect(tab).toContain('href={`/menu/items/${i.id}`}');
  });
  it('the category controls are for manage_menu only [kills: gate dropped]', () => {
    expect(tab).toContain("data.canManage && c.status === 'active' ? <CategoryActions");
  });
  it('search matches the item name and category name, and the retired view the variant labels too [kills: a field dropped]', () => {
    expect(page).toMatch(/matchesQuery\(q, `\$\{r\.name\} \$\{r\.categoryName\}`\)/);
    expect(tab).toContain('matchesQuery(view.q, i.name, nameOf.get(i.categoryId), ...i.variantLabels)');
  });
  it('Add package / Add refill open the + Item window on that type, not the deleted page [kills: link to /menu/catalogue]', () => {
    expect(page).toContain("add=${tab === 'packages' ? 'package' : 'refill'}");
    expect(page).toContain("initialType={addType ?? 'a_la_carte'}"); // the type select lives in AddItemFields (T-727 built-in categories)
    expect(page).not.toContain('/menu/catalogue');
  });
  it('every category action returns to the À la carte tab of /menu [kills: still redirecting to the deleted page]', () => {
    const a = src('app/menu/actions.ts');
    expect(a).toContain("const PATH = '/menu';");
    expect(a).toContain("const BACK_TAB = 'items';");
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
