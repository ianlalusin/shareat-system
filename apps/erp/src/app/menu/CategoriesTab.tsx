/**
 * T-680 / T-793 - the Categories tab of /menu: one row per category (retired ones too): name and active-item count, the items side by side, the position (a link to
 * Arrange order), Add items and Edit (rename, and Retire by typing the name). The header's "+ Category" and "+ Item" buttons live on the page (see page.tsx).
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { EditableRecord } from '@/components/forms';
import type { typedFor } from '@/lib/keep-typing';
import { MENU_CATEGORY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, cell, ConfirmDestructive, Field, FormGrid, Input, EmptyNote, MenuRow, RowActions, RowHead, type RowControl } from '@/components/ui';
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

/* The column tracks are in globals.css (`menu-list-categories`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';
const ROW = `${GRID} md:min-h-12 md:py-0`;

function EditCategory({ c, typed, refusal }: { c: CategoryRow; typed: ReturnType<typeof typedFor>; refusal: string | null }) {
  const retire = (
    <div className="w-full space-y-2 border-t border-surface-border pt-4 text-left">
      <p className="text-xs">Retiring a category hides it, and every item in it, from every store menu. It is refused while the category still holds active items.</p>
      <form action={retireCategoryAction}>
        <input type="hidden" name="id" value={c.id} />
        <ConfirmDestructive tier="retype" label="Retire category" consequence="Retires this category." expectedName={c.name} />
      </form>
    </div>
  );
  return (
    <EditableRecord action={editCategoryAction} rules={MENU_CATEGORY_RULES} label={c.name} hidden={{ id: c.id }} size="sm" typed={typed} errorText={refusal ?? undefined} extra={retire}>
      <FormGrid layout="fields">
        <Field label="Name" width="name" rule={MENU_CATEGORY_RULES.name}>
          <Input {...nativeAttrs(MENU_CATEGORY_RULES.name)} defaultValue={c.name} />
        </Field>
      </FormGrid>
    </EditableRecord>
  );
}

export function CategoriesTab({
  categories,
  allItems,
  rows,
  q,
  canManage,
  typed,
  refusal,
  redirectToken,
  storeId,
}: {
  categories: readonly CategoryRow[];
  /** Every item (any status), for the active-item count. */
  allItems: readonly OverviewItem[];
  /** The items the chip and the search left. */
  rows: readonly OverviewItem[];
  q: string;
  canManage: boolean;
  /** Keep-typing state per category id, computed in page.tsx (typedFor). */
  typed: Record<string, ReturnType<typeof typedFor>>;
  /** Why the last save was refused, shown inside the window that reopens. */
  refusal: string | null;
  /** New on every redirect: it remounts each window, so a refused Retire shuts it and the page's reason shows. */
  redirectToken: string;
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
      <div className="menu-list menu-list-categories" data-read={canManage ? undefined : ''}>
        <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
          <span>Category</span>
          <span data-col="items">Items</span>
          {canManage && (
            <>
              <span>Position</span>
              <span />
              <span />
            </>
          )}
        </div>
        <ul className="divide-y divide-surface-border">
          {categories.map((c) => {
            const inCategory = rows.filter((i) => i.categoryId === c.id);
            const holds = holdsCount.get(c.id) ?? 0;
            const manage = canManage && c.status === 'active';
            const controls: RowControl[] = manage
              ? [
                  {
                    key: 'add',
                    node: (
                      <div className={`whitespace-nowrap ${cell(4)}`}>
                        <AddItemsButton categoryId={c.id} name={c.name} />
                      </div>
                    ),
                  },
                  {
                    key: 'edit',
                    node: (
                      <div className={cell(5)}>
                        <EditCategory key={redirectToken} c={c} typed={typed[c.id] ?? null} refusal={refusal} />
                      </div>
                    ),
                  },
                ]
              : [];
            const arrange = `Arrange order: ${c.name}`;
            return (
              <MenuRow key={c.id} id={`category-${c.id}`} grid={ROW}>
                <RowHead>
                  <div className={`min-w-0 max-md:flex max-md:flex-wrap max-md:items-baseline max-md:gap-x-2 ${cell(1)}`}>
                    <h2 className="break-words text-sm font-semibold">{c.name}</h2>
                    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                      {holds === 0 ? 'No items' : `${holds} active ${holds === 1 ? 'item' : 'items'}`}
                      {c.status === 'retired' && <Badge status="retired" />}
                    </p>
                  </div>
                  <RowActions controls={controls}>
                    {manage && (
                      <div className={`shrink-0 whitespace-nowrap ${cell(3)}`}>
                        <Link href={`/menu/arrange?category=${c.id}`} aria-label={arrange} title={arrange} className={`${NAV_LINK} min-w-11 tabular-nums`}>
                          {`${activePosition.get(c.id)} of ${activeCategoryCount}`}
                        </Link>
                      </div>
                    )}
                  </RowActions>
                </RowHead>
                <div data-col="items" className={`min-w-0 ${cell(2)}`}>
                  {inCategory.length === 0 ? (
                    <EmptyNote>{q ? 'No items here match the search.' : 'No items to show here.'}</EmptyNote>
                  ) : (
                    <ul aria-label={`Items in ${c.name}`} className="flex flex-wrap gap-x-4">
                      {inCategory.map((i) => (
                        <li key={i.id} className="flex min-w-0 flex-wrap items-center gap-2">
                          <Link href={`/menu/items/${i.id}`} className="inline-flex min-h-11 min-w-11 items-center font-medium underline underline-offset-4 md:min-h-8">
                            {i.name}
                          </Link>
                          {i.itemType !== 'a_la_carte' && <span className="text-xs text-muted">{TYPE_LABEL[i.itemType] ?? i.itemType}</span>}
                          {i.missingRule && <Badge tone="warning" label="No stock rule" />}
                          {i.status === 'retired' && <Badge status="retired" />}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </MenuRow>
            );
          })}
        </ul>
      </div>
    </AddItemsHost>
  );
}
