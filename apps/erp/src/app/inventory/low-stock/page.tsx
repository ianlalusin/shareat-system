import Link from 'next/link';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { itemKindLabel, lowStockRepo, schema } from '@shareat/db';
import { setThresholdAction } from './actions';
import {
  buildCategoryPills,
  filterByCategories,
  lowStockHref,
  orderSetupItems,
  parseLowStockView,
  parseSelectedCats,
  resolveItemCategory,
} from './filters';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { atLeastZero, compareQuantity, quantity, waitingNote, waitingView } from '@shareat/domain';
import { INVENTORY_THRESHOLD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, DataTable, EmptyState, Field, FlashBanner, HelpTip, Input, Toolbar } from '@/components/ui';
import { LinkRowBar } from '../ui';
import { Page, PageHeader } from '@/components/shell/Page';
import { NoMatches, SearchCount } from '@/components/SearchBox';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { LOW_STOCK_THRESHOLD } from './typed-forms';
import { NAV_LINK } from '@/components/action-link';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Low stock — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  view?: string;
  cat?: string;
  error?: string;
  q?: string;
}

// Plain static string literals so the touch-target census resolves every pill as a 44px PASS.
const PILL_ACTIVE =
  'inline-flex min-h-11 items-center gap-2 rounded-full border border-ink bg-ink px-4 text-xs font-semibold text-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const PILL_IDLE =
  'inline-flex min-h-11 items-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-xs font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const SETUP_LINK =
  'inline-flex min-h-11 shrink-0 items-center text-sm font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

function plainQty(q: string): string {
  return q.includes('.') ? q.replace(/0+$/, '').replace(/\.$/, '') : q;
}

export default async function LowStockPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/low-stock', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Low stock</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [{ low: lowStored, missing, thresholds, items, categories, subcategories, onHandRows: onHandStored, view: waitingSeen }, may] = await Promise.all([
    withOrgPrincipal(actor.orgId, async (tx) => {
      const [lowRows, missingRows, thresholdRows, itemRows, categoryRows, subcategoryRows, stockRows] =
        await Promise.all([
          lowStockRepo.lowStock(tx, actor.orgId, storeId),
          lowStockRepo.itemsWithoutThreshold(tx, actor.orgId, storeId),
          tx
            .select({
              itemId: schema.storeItemThresholds.itemId,
              threshold: schema.storeItemThresholds.lowStockThreshold,
            })
            .from(schema.storeItemThresholds)
            .where(eq(schema.storeItemThresholds.storeId, storeId)),
          tx
            .select({
              id: schema.items.id,
              name: schema.items.name,
              code: schema.items.code,
              baseUnit: schema.items.baseUnit,
              kind: schema.items.kind,
              expenseCategoryId: schema.items.expenseCategoryId,
              expenseSubcategoryId: schema.items.expenseSubcategoryId,
            })
            .from(schema.items)
            .where(
              and(
                eq(schema.items.orgId, actor.orgId),
                eq(schema.items.status, 'active'),
                ne(schema.items.kind, 'service'),
              ),
            )
            .orderBy(asc(schema.items.name)),
          tx
            .select({ id: schema.expenseCategories.id, category: schema.expenseCategories.category })
            .from(schema.expenseCategories)
            .where(eq(schema.expenseCategories.orgId, actor.orgId)),
          tx
            .select({ id: schema.expenseSubcategories.id, name: schema.expenseSubcategories.name })
            .from(schema.expenseSubcategories)
            .where(eq(schema.expenseSubcategories.orgId, actor.orgId)),
          tx
            .select({
              itemId: schema.stockMovements.itemId,
              qty: sql<string>`coalesce(sum(${schema.stockMovements.quantity}), 0)::text`,
            })
            .from(schema.stockMovements)
            .where(and(eq(schema.stockMovements.orgId, actor.orgId), eq(schema.stockMovements.storeId, storeId)))
            .groupBy(schema.stockMovements.itemId),
        ]);
      return {
        view: await waitingView(tx, actor, storeId),
        low: lowRows,
        missing: missingRows,
        thresholds: thresholdRows,
        items: itemRows,
        categories: categoryRows,
        subcategories: subcategoryRows,
        onHandRows: stockRows,
      };
    }),
    actionsAllowed(actor, ['inventory/low-stock/actions.ts:setThresholdAction'], storeId),
  ]);
  const canSetThreshold = may['inventory/low-stock/actions.ts:setThresholdAction'];

  const thresholdByItem = new Map(thresholds.map((t) => [t.itemId, t.threshold]));
  const missingIds = new Set(missing.map((m) => m.itemId));
  const categoryNameById = new Map(categories.map((c) => [c.id, c.category]));
  const subcategoryNameById = new Map(subcategories.map((s) => [s.id, s.name]));
  // T-785: for someone who may not see the waiting number, everything here counts only what is in rooms.
  const inRooms = (itemId: string, total: string): string => atLeastZero(quantity(total), waitingSeen.waiting.get(itemId)!.onHand);
  const onHandByItem = new Map(onHandStored.map((r) => [r.itemId, waitingSeen.hiddenItems.has(r.itemId) ? inRooms(r.itemId, r.qty) : r.qty]));
  const low = [
    ...lowStored.filter((r) => !waitingSeen.hiddenItems.has(r.itemId)),
    ...items.flatMap((item) => {
      const threshold = thresholdByItem.get(item.id);
      if (!waitingSeen.hiddenItems.has(item.id) || !threshold) return [];
      const onHand = quantity(onHandByItem.get(item.id) ?? '0');
      if (compareQuantity(onHand, quantity(threshold)) > 0) return [];
      return [{ itemId: item.id, itemName: item.name, baseUnit: item.baseUnit, onHand: onHand as string, threshold, shortfall: atLeastZero(quantity(threshold), onHand) as string }];
    }),
  ];
  const allCategoryLabels = new Map<string, string>();

  const enrichedItems = items.map((item) => {
    const cat = resolveItemCategory({
      kind: item.kind,
      subcategoryName: item.expenseSubcategoryId ? subcategoryNameById.get(item.expenseSubcategoryId) : null,
      categoryName: item.expenseCategoryId ? categoryNameById.get(item.expenseCategoryId) : null,
      kindLabel: itemKindLabel(item.kind),
    });
    allCategoryLabels.set(cat.key, cat.label);
    return {
      ...item,
      categoryKey: cat.key,
      categoryLabel: cat.label,
      threshold: thresholdByItem.get(item.id) ?? null,
      onHand: plainQty(onHandByItem.get(item.id) ?? '0'),
      waiting: waitingNote(waitingSeen, item.id),
      movingWithoutThreshold: missingIds.has(item.id),
    };
  });
  const itemById = new Map(enrichedItems.map((i) => [i.id, i]));

  const lowRows = low.map((r) => {
    const info = itemById.get(r.itemId);
    const cat = info
      ? { key: info.categoryKey, label: info.categoryLabel }
      : { key: 'other', label: 'Other' };
    allCategoryLabels.set(cat.key, cat.label);
    return {
      ...r,
      code: info?.code ?? '',
      categoryKey: cat.key,
      categoryLabel: cat.label,
      onHandShown: plainQty(r.onHand),
      waiting: waitingNote(waitingSeen, r.itemId),
      shortShown: plainQty(r.shortfall),
    };
  });

  // Items with no threshold yet; moving items surface first so managers fix blind spots first.
  const setupItems = orderSetupItems(enrichedItems);
  const allItems = enrichedItems;

  const view = parseLowStockView(sp.view);
  const selectedCats = parseSelectedCats(sp.cat);
  const q = readQ(sp.q);

  // Search first so category pill counts reflect the active view + search term.
  const lowSearched = lowRows.filter((r) => matchesQuery(q, r.itemName, r.code, r.categoryLabel));
  const setupSearched = setupItems.filter((i) => matchesQuery(q, i.name, i.code, i.categoryLabel));
  const allSearched = allItems.filter((i) => matchesQuery(q, i.name, i.code, i.categoryLabel));

  const lowShown = filterByCategories(lowRows, selectedCats).filter((r) => matchesQuery(q, r.itemName, r.code, r.categoryLabel));
  const setupShown = filterByCategories(setupItems, selectedCats).filter((i) => matchesQuery(q, i.name, i.code, i.categoryLabel));
  const allShown = filterByCategories(allItems, selectedCats).filter((i) => matchesQuery(q, i.name, i.code, i.categoryLabel));

  const activeSearched = view === 'setup' ? setupSearched : view === 'all' ? allSearched : lowSearched;
  const activeCount = view === 'setup' ? setupItems.length : view === 'all' ? allItems.length : low.length;
  const categoryPills = buildCategoryPills(activeSearched, allCategoryLabels, selectedCats, {
    storeId,
    view,
    q,
  });

  const viewChips = [
    { key: 'low', label: `Low stock (${low.length})`, href: lowStockHref({ storeId, view: 'low', cats: selectedCats, q }) },
    {
      key: 'setup',
      label: `Setup needed (${setupItems.length})`,
      href: lowStockHref({ storeId, view: 'setup', cats: selectedCats, q }),
    },
    { key: 'all', label: `All items (${allItems.length})`, href: lowStockHref({ storeId, view: 'all', cats: selectedCats, q }) },
  ];

  // A search submit must keep the category filter and the view, not rely on the phone-only select.
  const toolbarHidden: Record<string, string> = { store: storeId };
  if (selectedCats.length > 0) toolbarHidden.cat = selectedCats.join(',');
  if (view !== 'low') toolbarHidden.view = view;

  const clearHref = clearSearchHref('/inventory/low-stock', {
    store: storeId,
    view: view === 'low' ? undefined : view,
    cat: selectedCats.length > 0 ? selectedCats.join(',') : undefined,
  });

  const viewHeading =
    view === 'setup' ? 'Setup needed' : view === 'all' ? 'All items & thresholds' : 'At or below threshold';

  const thresholdEditor = (item: { id: string; name: string; threshold: string | null }) =>
    !canSetThreshold ? (
      <span className="tabular-nums">{item.threshold ?? '—'}</span>
    ) : item.threshold !== null ? (
      <div className="flex items-center justify-end gap-2">
        <span className="tabular-nums">{item.threshold}</span>
        <EditableRecord
          action={setThresholdAction}
          rules={INVENTORY_THRESHOLD_RULES}
          label={`${item.name} threshold`}
          quiet
          hidden={{ storeId, itemId: item.id }}
          typed={typedFor(sp, LOW_STOCK_THRESHOLD, item.id, actor.personId)}
        >
          <Field label={<span className="sr-only">{`${item.name} threshold`}</span>} rule={INVENTORY_THRESHOLD_RULES.threshold}>
            <Input
              {...nativeAttrs(INVENTORY_THRESHOLD_RULES.threshold)}
              aria-label={`${item.name} threshold`}
              defaultValue={item.threshold}
              placeholder="Not set"
              className="w-full max-w-28 tabular-nums"
            />
          </Field>
        </EditableRecord>
      </div>
    ) : (
      <CheckedForm rules={INVENTORY_THRESHOLD_RULES} action={setThresholdAction} className="flex flex-nowrap items-center justify-end gap-2">
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="itemId" value={item.id} />
        <Field label={<span className="sr-only">{`${item.name} threshold`}</span>} rule={INVENTORY_THRESHOLD_RULES.threshold}>
          <Input
            {...nativeAttrs(INVENTORY_THRESHOLD_RULES.threshold)}
            aria-label={`${item.name} threshold`}
            defaultValue=""
            placeholder="Not set"
            className="w-full max-w-24 tabular-nums"
          />
        </Field>
        <SubmitButton variant="secondary" className="text-xs">
          Save
        </SubmitButton>
      </CheckedForm>
    );

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Low stock"
        description={<>Items running low at this store, worked out fresh on load.</>}
      />
      <LinkRowBar>
        <Link data-screen-return href="/inventory" className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      <Toolbar hidden={toolbarHidden} q={q} noun="items" show={view} chips={viewChips} param="view" />

      {categoryPills.length > 0 && (
        <nav aria-label="Filter by category" className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href={lowStockHref({ storeId, view, cats: [], q })}
            aria-current={selectedCats.length === 0 ? 'true' : undefined}
            className={selectedCats.length === 0 ? PILL_ACTIVE : PILL_IDLE}
          >
            <span>All</span>
            <span className="opacity-75 tabular-nums">{activeSearched.length}</span>
          </Link>
          {categoryPills.map((p) => (
            <Link
              key={p.key}
              href={p.href}
              aria-current={p.active ? 'true' : undefined}
              className={p.active ? PILL_ACTIVE : PILL_IDLE}
            >
              <span>{p.label}</span>
              <span className="opacity-75 tabular-nums">{p.count}</span>
            </Link>
          ))}
        </nav>
      )}

      {view === 'low' && missing.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning bg-warning-soft px-4 py-1 text-sm">
          <span className="text-warning-ink">
            <strong>{missing.length}</strong> moving item{missing.length === 1 ? '' : 's'} ha{missing.length === 1 ? 's' : 've'} no threshold yet.
          </span>
          <Link href={lowStockHref({ storeId, view: 'setup', cats: selectedCats, q })} className={SETUP_LINK}>
            Set up
          </Link>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1 text-base font-semibold">
          {viewHeading}
          {/* Exactly one HelpTip on this page (t674-b2-audit). */}
          <HelpTip label="Thresholds">
            A threshold is a number of 0 or more. 0 means “tell me the moment it runs out”. Clearing the box removes the threshold entirely — the item then moves to Setup needed.
          </HelpTip>
        </h2>
        {view === 'setup' ? (
          <SearchCount q={q} shown={setupShown.length} total={activeCount} />
        ) : view === 'all' ? (
          <SearchCount q={q} shown={allShown.length} total={activeCount} />
        ) : (
          <SearchCount q={q} shown={lowShown.length} total={activeCount} />
        )}
      </div>

      {view === 'low' &&
        (q && low.length > 0 && lowSearched.length === 0 ? (
          <NoMatches q={q} clearHref={clearHref} />
        ) : low.length === 0 ? (
          <EmptyState
            size="sm"
            illustration="boxes"
            title="Nothing is low"
            body="Every item with a threshold is above it. Switch to Setup needed to add thresholds to more items."
          />
        ) : lowShown.length === 0 ? (
          <EmptyState
            size="sm"
            illustration="magnifier"
            title="No low stock in selected categories"
            body="Pick another category above or click All."
          />
        ) : (
          <DataTable
            toolbar
            noun="items"
            label="Items at or below threshold"
            rows={lowShown}
            rowKey={(row) => row.itemId}
            emptyWords="Nothing is low."
            columns={[
              {
                key: 'item',
                header: 'Item',
                cell: (row) => (
                  <div className="leading-tight">
                    <span className="font-medium">{row.itemName}</span>
                    <span className="ml-2 text-xs text-muted">{row.categoryLabel}</span>
                  </div>
                ),
              },
              {
                key: 'short',
                header: 'Short by',
                numeric: true,
                phoneRight: true,
                sortValue: (row) => Number(row.shortfall),
                cell: (row) => <span className="font-medium tabular-nums text-warning-ink">{row.shortShown}</span>,
              },
              {
                key: 'onhand',
                header: 'On hand',
                numeric: true,
                sortValue: (row) => Number(row.onHand),
                cell: (row) => (
                  <span className="tabular-nums">
                    {row.onHandShown} <span className="text-muted">{row.baseUnit} {row.waiting}</span>
                  </span>
                ),
              },
              {
                key: 'threshold',
                header: 'Threshold',
                numeric: true,
                sortable: false,
                cell: (row) => thresholdEditor({ id: row.itemId, name: row.itemName, threshold: row.threshold }),
              },
            ]}
          />
        ))}

      {view === 'setup' &&
        (q && setupItems.length > 0 && setupSearched.length === 0 ? (
          <NoMatches q={q} clearHref={clearHref} />
        ) : setupItems.length === 0 ? (
          <EmptyState
            size="sm"
            illustration="boxes"
            title="Every item has a threshold"
            body="All active stock items at this store are being watched."
          />
        ) : setupShown.length === 0 ? (
          <EmptyState
            size="sm"
            illustration="magnifier"
            title="No items needing setup in selected categories"
            body="Pick another category above or click All."
          />
        ) : (
          <DataTable
            toolbar
            noun="items"
            label="Items needing a threshold"
            rows={setupShown}
            rowKey={(item) => item.id}
            emptyWords="Every item has a threshold."
            columns={[
              {
                key: 'item',
                header: 'Item',
                cell: (item) => (
                  <div className="flex flex-wrap items-center gap-2 leading-tight">
                    <span className="font-medium">{item.name}</span>
                    <span className="font-mono text-xs text-muted">{item.code}</span>
                    {item.movingWithoutThreshold && <Badge tone="warning" label="Moving" />}
                  </div>
                ),
              },
              {
                key: 'category',
                header: 'Category',
                cell: (item) => <span className="text-xs text-muted">{item.categoryLabel}</span>,
              },
              {
                key: 'onhand',
                header: 'On hand',
                numeric: true,
                sortValue: (item) => Number(item.onHand),
                cell: (item) => (
                  <span className="tabular-nums">
                    {item.onHand} <span className="text-muted">{item.baseUnit} {item.waiting}</span>
                  </span>
                ),
              },
              {
                key: 'threshold',
                header: 'Set threshold',
                numeric: true,
                sortable: false,
                cell: (item) => thresholdEditor({ id: item.id, name: item.name, threshold: null }),
              },
            ]}
          />
        ))}

      {view === 'all' &&
        (q && allItems.length > 0 && allSearched.length === 0 ? (
          <NoMatches q={q} clearHref={clearHref} />
        ) : allShown.length === 0 ? (
          <EmptyState
            size="sm"
            illustration="magnifier"
            title="No items in selected categories"
            body="Pick another category above or click All."
          />
        ) : (
          <DataTable
            toolbar
            noun="items"
            label="Thresholds"
            rows={allShown}
            rowKey={(item) => item.id}
            emptyWords="No items yet."
            columns={[
              {
                key: 'item',
                header: 'Item',
                cell: (item) => (
                  <div className="leading-tight">
                    <span className="font-medium">{item.name}</span>
                    <span className="ml-2 font-mono text-xs text-muted">{item.code}</span>
                  </div>
                ),
              },
              {
                key: 'category',
                header: 'Category',
                cell: (item) => <span className="text-xs text-muted">{item.categoryLabel}</span>,
              },
              {
                key: 'onhand',
                header: 'On hand',
                numeric: true,
                sortValue: (item) => Number(item.onHand),
                cell: (item) => (
                  <span className="tabular-nums">
                    {item.onHand} <span className="text-muted">{item.baseUnit} {item.waiting}</span>
                  </span>
                ),
              },
              {
                key: 'threshold',
                header: 'Threshold',
                numeric: true,
                sortable: false,
                cell: (item) => thresholdEditor({ id: item.id, name: item.name, threshold: item.threshold }),
              },
            ]}
          />
        ))}
    </Page>
  );
}
