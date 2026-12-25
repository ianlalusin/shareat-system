/**
 * T-680 - the Categories tab of /menu: what the old /menu/catalogue page did, moved here. One card per category (retired ones too): its name (rename in place),
 * "Position n of N" with an Arrange link, "Holds N active items", Retire (type the name), and the items in it, each a link to its own page with a type and the
 * "No stock rule" / Retired badges. The header's "+ Category" and "+ Item" buttons live on the page (see page.tsx).
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { EditableRecord } from '@/components/forms';
import { typedFor } from '@/lib/keep-typing';
import { MENU_CATEGORY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, ConfirmDestructive, Field, FormGrid, HelpTip, Input, EmptyNote, MENU_ROW_TAP } from '@/components/ui';
import { ROW_LINK_STRETCH } from '@/components/ui/Table';
import { editCategoryAction, retireCategoryAction } from './actions';
import { AddItemsButton, AddItemsHost } from './AddItemsModal';
import type { CategoryRow, OverviewItem } from './lib';

export const CAT_SHOWS = ['all', 'norule', 'notoffered', 'retired'] as const;
export type CatShow = (typeof CAT_SHOWS)[number];
export const CAT_SHOW_LABEL = (storeName: string): Record<CatShow, string> => ({
  all: 'Active',
  norule: 'Missing a stock rule',
  notoffered: `Not sold at ${storeName}`,
  retired: 'Retired',
});

export const TYPE_LABEL: Record<string, string> = { a_la_carte: 'À la carte', package: 'Package', refill: 'Refill' };

/** The rows the chip leaves (Active is the default; Retired shows retired items). */
export function itemsForShow(items: readonly OverviewItem[], show: CatShow): OverviewItem[] {
  return items.filter(
    (i) =>
      i.status === (show === 'retired' ? 'retired' : 'active') &&
      (show !== 'norule' || i.missingRule) &&
      (show !== 'notoffered' || i.offeredAtStore === false),
  );
}

export function CategoriesTab({
  categories,
  allItems,
  rows,
  q,
  canManage,
  typed,
  storeId,
}: {
  categories: readonly CategoryRow[];
  /** Every item (any status), for "Holds N active items". */
  allItems: readonly OverviewItem[];
  /** The items the chip and the search left. */
  rows: readonly OverviewItem[];
  q: string;
  canManage: boolean;
  /** Keep-typing state per category id, computed in page.tsx (typedFor). */
  typed: Record<string, ReturnType<typeof typedFor>>;
  /** The store the page is on, so "Add items" comes back to it. */
  storeId: string;
}) {
  const activePosition = new Map(categories.filter((c) => c.status === 'active').map((c, i) => [c.id, i + 1]));
  const activeCategoryCount = activePosition.size;
  const holdsCount = new Map<string, number>();
  for (const i of allItems) if (i.status === 'active') holdsCount.set(i.categoryId, (holdsCount.get(i.categoryId) ?? 0) + 1);

  // T-730 S3: the checklist of "Add items" - every active à la carte item with the category it is in now (built-in categories are never in `categories`).
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const movable = allItems.filter((i) => i.itemType === 'a_la_carte' && i.status === 'active').map((i) => ({ id: i.id, name: i.name, categoryId: i.categoryId, categoryName: categoryName.get(i.categoryId) ?? '' }));

  if (categories.length === 0) return <EmptyNote>There are no categories yet.</EmptyNote>;
  return (
    <AddItemsHost categories={categories.map((c) => ({ id: c.id, name: c.name }))} items={movable} tab="categories" store={storeId}>
      <div className="space-y-2">
        {categories.map((c) => {
          const inCategory = rows.filter((i) => i.categoryId === c.id);
          const holds = holdsCount.get(c.id) ?? 0;
          return (
            <section key={c.id} aria-label={c.name} className="space-y-2 rounded-[14px] border border-surface-border px-2 py-2">
              <div className="flex flex-wrap items-center gap-4">
                <h2 className="text-base font-semibold">{c.name}</h2>
                {c.status === 'retired' && <Badge status="retired" />}
                {c.status === 'active' && holds > 0 && <span className="text-sm text-muted">{`Holds ${holds} active ${holds === 1 ? 'item' : 'items'}`}</span>}
                {canManage && c.status === 'active' && <AddItemsButton categoryId={c.id} name={c.name} />}
                {canManage && c.status === 'active' && (
                  <form action={retireCategoryAction}>
                    <input type="hidden" name="id" value={c.id} />
                    <ConfirmDestructive tier="retype" label="Retire category" consequence="Retires this category." expectedName={c.name} />
                  </form>
                )}
              </div>
              {canManage && c.status === 'active' && (
                <>
                  <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
                    {`Position ${activePosition.get(c.id)} of ${activeCategoryCount} ·`}
                    <Link href={`/menu/arrange?category=${c.id}`} className={NAV_LINK}>
                      Arrange order
                    </Link>
                  </p>
                  <div className="flex items-center gap-1 text-xs text-muted">
                    Retiring a category
                    <HelpTip label="Retiring a category">Retiring a category hides it, and every item in it, from every store menu. It is refused while the category still holds active items.</HelpTip>
                  </div>
                  <EditableRecord action={editCategoryAction} rules={MENU_CATEGORY_RULES} label={c.name} summary={[{ label: 'Name', value: c.name }]} hidden={{ id: c.id }} typed={typed[c.id] ?? null}>
                    <FormGrid layout="fields">
                      <Field label="Name" width="name" rule={MENU_CATEGORY_RULES.name}>
                        <Input {...nativeAttrs(MENU_CATEGORY_RULES.name)} defaultValue={c.name} />
                      </Field>
                    </FormGrid>
                  </EditableRecord>
                </>
              )}
              {inCategory.length === 0 ? (
                <EmptyNote>{q ? 'No items here match the search.' : 'No items to show here.'}</EmptyNote>
              ) : (
                <ul className="divide-y divide-surface-border">
                  {inCategory.map((i) => (
                    <li key={i.id} data-menu-row="" className={`${MENU_ROW_TAP} flex flex-wrap items-center gap-2 py-0 text-sm`}>
                      <Link href={`/menu/items/${i.id}`} data-row-link="" className={`inline-flex min-h-11 items-center font-medium underline underline-offset-4 ${ROW_LINK_STRETCH}`}>
                        {i.name}
                      </Link>
                      <span className="text-muted">{TYPE_LABEL[i.itemType] ?? i.itemType}</span>
                      {i.missingRule && <Badge tone="warning" label="No stock rule" />}
                      {i.status === 'retired' && <Badge status="retired" />}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </AddItemsHost>
  );
}
