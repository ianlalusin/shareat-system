/**
 * T-672 S4 / T-794 - the À la carte tab: one row per category that opens to its items, one compact row each, with the store and online price typed in place.
 * Costs, menu-hour prices and prices priced from cost stay on /prices; the rows link there. Each control is gated by the viewer's rights (the server checks again).
 */
import Link from 'next/link';
import { BUTTON_LINK, NAV_LINK } from '@/components/action-link';
import { Badge, cell, Gap, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SignalTip, type SheetItem, EmptyNote } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';
import type { typedFor } from '@/lib/keep-typing';
import { matchesQuery } from '@/lib/search';
import { AddItemsHost } from './AddItemsModal';
import { CategoryActions } from './CategoryActions';
import { CategoryList, type Section } from './CategoryList';
import { AddToMenuButton, AUTO_CLEAR_NOTE, BatchBar, BatchProvider, CategoryPick, RowCheck, SelectCategory, SoldOutSwitch, type CategoryChoice } from './ItemControls';
import { ItemOnlineSwitch, ItemOnSwitch, OnlinePriceBox, PriceWords, RowDrafts, StorePriceBox } from './ItemPrices';
import { itemsWords, type ItemShow } from './items-helpers';
import { KitchenPick } from './PackageControls';
import { PAIR_WORDS } from './setup-helpers';
import type { ItemRow } from './items-data';
import type { CategoryRow, OverviewItem } from './lib';
import type { OnePageData } from './one-page-data';
import type { PriceView } from './row-price';

/* The column tracks, and which columns a narrow list drops, are in globals.css (`menu-list-items`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';
const ROW = `${GRID} md:min-h-11 md:py-0`;

function StatusDot({ row }: { row: ItemRow }) {
  if (row.status === 'off') {
    return <span role="img" aria-label="Off" title="Off" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-muted" />;
  }
  if (row.status === 'needs_setup') {
    const words = row.problems
      .filter((p) => !p.info)
      .map((p) => p.words)
      .join('; ');
    const label = words || 'Needs setup';
    return <span role="img" aria-label={label} title={label} className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-danger" />;
  }
  return <span role="img" aria-label="Ready" title="Ready" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-success" />;
}

export function SoldOutBadge({ why }: { why: ItemRow['soldOutWhy'] }) {
  if (!why) return <Badge tone="warning" label="Sold out" />;
  const hover = why.auto ? `Sold out by itself because stock at this store reached 0 (${why.at}).` : `Marked sold out by ${why.by} at ${why.at}.`;
  return (
    <span title={hover} data-sold-out={why.auto ? 'auto' : 'person'} data-row-tip="">
      <Badge tone="warning" label={why.auto ? 'Sold out · stock 0' : 'Sold out'} />
    </span>
  );
}

/** The store's price cell of a row is read-only for this person when it cannot be flipped: said in words. */
function priceLock(d: OnePageData, r: ItemRow): string | null {
  if (!d.canPrice) return 'You can see prices here but not change them.';
  if (!r.mayFlip) return PAIR_WORDS;
  return null;
}

const MANAGE_LOCK = (d: OnePageData): string | null => (d.canManage ? null : 'Only a menu manager can change this.');

const pricesHref = (data: OnePageData, r: ItemRow): string => `/prices?tab=menu&store=${data.storeId}&q=${encodeURIComponent(r.itemName)}`;

function EditLink({ r, column = false }: { r: ItemRow; column?: boolean }) {
  return (
    <Link href={`/menu/items/${r.itemId}`} className={BUTTON_LINK} data-erp-control="single" aria-label={`Edit ${r.name}`} title={`Edit ${r.name}`} data-edit-for={column ? r.itemId : undefined}>
      <ActionIcon name="edit" />
      Edit
    </Link>
  );
}

/** One price column: a box for people who may price, else (and for prices with no box) words. */
function PriceColumn({ data, r, channel, view }: { data: OnePageData; r: ItemRow; channel: 'store' | 'online'; view: PriceView }) {
  const label = channel === 'store' ? `Store price of ${r.name}` : `Online price of ${r.name}`;
  if (view.kind === 'text') return <PriceWords view={view} label={label} href={data.canPrice ? pricesHref(data, r) : null} />;
  if (!data.canPrice) {
    return (
      <span className="tabular-nums" title={view.tip ?? undefined}>
        {view.value === '' ? '—' : `₱${view.value.replace(/\.00$/, '')}`}
      </span>
    );
  }
  const Box = channel === 'store' ? StorePriceBox : OnlinePriceBox;
  return <Box storeId={data.storeId} variantId={r.variantId} name={r.name} view={view} lockedBecause={priceLock(data, r)} />;
}

const onLockOf = (data: OnePageData, r: ItemRow): string | null =>
  r.mayFlip ? null : data.canPrice ? 'This store prices by menu hours, so only a super admin can switch it on or off.' : 'You can see this but not change it.';

function OnControl({ data, r }: { data: OnePageData; r: ItemRow }) {
  return <ItemOnSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.on} slots={r.slots} store={r.price.store} lockedBecause={onLockOf(data, r)} noKitchen={r.stationId === null} />;
}

function OnlineControl({ data, r }: { data: OnePageData; r: ItemRow }) {
  const followed = r.online.kind === 'pesos' || r.online.kind === 'percent' ? r.online.text : null;
  return (
    <ItemOnlineSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.online.kind !== 'none'} storeLive={r.storeLive} store={r.price.store} online={r.price.online} followed={followed} lockedBecause={priceLock(data, r)} />
  );
}

/** Narrow-screen ⋯ list: the columns a narrow list drops (and the auto sold-out note). Hidden on desktop via CSS. */
function moreItems(data: OnePageData, r: ItemRow, moveTo: CategoryChoice[]): SheetItem[] {
  const items: SheetItem[] = [];
  const read = (key: string, label: string, value: string): void => void items.push({ key, label, value, node: null });
  const stationName = data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station';
  if (data.canPrice) {
    items.push({ key: 'on', label: `On at ${data.storeName}`, node: <OnControl data={data} r={r} /> });
    items.push({ key: 'online', label: 'Online', node: <OnlineControl data={data} r={r} /> });
  } else {
    read('on', `On at ${data.storeName}`, r.on ? 'On' : 'Off');
    read('online', 'Online', r.online.kind !== 'none' ? 'On' : 'Off');
  }
  if (data.canKitchen) {
    items.push({ key: 'kitchen', label: 'Kitchen station', value: stationName, node: <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} /> });
  } else {
    read('kitchen', 'Kitchen station', stationName);
  }
  if (data.canManage && moveTo.length > 0) {
    items.push({ key: 'category', label: 'Category', value: r.categoryName, node: <CategoryPick itemId={r.itemId} name={r.name} categoryId={r.categoryId} categoryName={r.categoryName} options={moveTo} lockedBecause={null} /> });
  } else {
    read('category', 'Category', r.categoryName);
  }
  if (data.canManage) items.push({ key: 'edit', node: <EditLink r={r} /> });
  // T-673 rule 7: the staff override of a system sold-out has a consequence, said in a visible line (a tablet has no hover).
  if (r.soldOut && r.soldOutWhy?.auto === true) {
    items.push({ key: 'soldout-note', label: 'Sold out today', node: <p data-auto-clear-note className="text-xs text-muted">{AUTO_CLEAR_NOTE}</p> });
  }
  return items;
}

/** T-696 R4: stock items ticked "Sold à la carte" here that are not on the menu yet: name, code, status, and (for people who may price here) one button. */
function NotOnMenuYet({ data, rows }: { data: OnePageData; rows: ItemRow[] }) {
  return (
    <ul className="divide-y divide-surface-border">
      {rows.map((r) => (
        <li key={r.key} data-not-on-menu={r.virtual?.stockItemId} className="flex flex-col gap-2 py-2 text-sm md:flex-row md:items-center md:justify-between md:gap-4">
          <div className="min-w-0">
            <Link href={`/items/${r.itemId}`} className={`${NAV_LINK} font-semibold`}>
              {r.name}
            </Link>
            {r.virtual?.code && <p className="text-xs text-muted">{r.virtual.code}</p>}
            <p className="text-xs text-muted">{r.problems.find((p) => !p.info)?.words}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge lines={r.problems.filter((p) => !p.info)} />
            {r.virtual?.canAdd && <AddToMenuButton storeId={data.storeId} stockItemId={r.itemId} name={r.name} stations={data.stations} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

const PHONE_LABEL = 'text-xs text-muted md:hidden';

function ItemLine({ data, r, moveTo }: { data: OnePageData; r: ItemRow; moveTo: CategoryChoice[] }) {
  const stationName = data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station';
  return (
    <MenuRow id={`row-${r.variantId}`} grid={ROW} muted={!r.on}>
      <RowDrafts>
        <RowHead>
          <div data-col="name" className={`flex min-w-0 items-center gap-2 ${cell(1)}`}>
            {data.canPrice && (
              <div className="shrink-0">
                <RowCheck id={r.variantId} name={r.name} disabledBecause={priceLock(data, r)} />
              </div>
            )}
            <StatusDot row={r} />
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              {data.canManage || data.canPrice ? (
                <RowNameLink id={r.itemId} href={`/menu/items/${r.itemId}`}>
                  <span className="line-clamp-2 break-words">{r.name}</span>
                </RowNameLink>
              ) : (
                <span className="inline-flex min-h-11 items-center font-semibold md:min-h-6">
                  <span className="line-clamp-2 break-words">{r.name}</span>
                </span>
              )}
              {r.soldOut && <SoldOutBadge why={r.soldOutWhy} />}
            </div>
          </div>
        </RowHead>
        <RowActions moreOrder={9} more={{ name: r.name, items: moreItems(data, r, moveTo) }}>
          <div data-col="storeprice" className={`min-w-0 max-md:flex max-md:flex-1 max-md:flex-col ${cell(2)}`}>
            <span className={PHONE_LABEL}>Store</span>
            <PriceColumn data={data} r={r} channel="store" view={r.price.store} />
          </div>
          <div data-col="onlineprice" className={`min-w-0 max-md:flex max-md:flex-1 max-md:flex-col ${cell(3)}`}>
            <span className={PHONE_LABEL}>Online</span>
            <PriceColumn data={data} r={r} channel="online" view={r.price.online} />
          </div>
          {data.canKitchen ? (
            <div data-col="kitchen" className={`min-w-0 max-md:hidden ${cell(4)}`}>
              <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} />
            </div>
          ) : (
            <span data-col="kitchen" className={`truncate text-xs max-md:hidden ${cell(4)}`}>
              {stationName}
            </span>
          )}
          {data.canPrice ? (
            <div data-col="on" className={`max-md:hidden ${cell(5)}`}>
              <OnControl data={data} r={r} />
            </div>
          ) : (
            <span data-col="on" className={`text-xs max-md:hidden ${cell(5)}`}>
              {r.on ? 'On' : 'Off'}
            </span>
          )}
          {data.canPrice ? (
            <div data-col="online" className={`max-md:hidden ${cell(6)}`}>
              <OnlineControl data={data} r={r} />
            </div>
          ) : (
            <span data-col="online" className={`text-xs max-md:hidden ${cell(6)}`}>
              {r.online.kind !== 'none' ? 'On' : 'Off'}
            </span>
          )}
          {data.canSell ? (
            <div className={`flex flex-col md:flex-row md:items-center ${cell(7)}`}>
              <span className={PHONE_LABEL}>Sold out</span>
              <SoldOutSwitch storeId={data.storeId} itemId={r.itemId} variantId={r.soldOutVariantId} name={r.name} soldOut={r.soldOut} auto={r.soldOutWhy?.auto === true} lockedBecause={null} />
            </div>
          ) : (
            <Gap n={7} />
          )}
          {data.canManage ? (
            <div className={`flex max-md:hidden md:justify-end ${cell(8)}`}>
              <EditLink r={r} column />
            </div>
          ) : (
            <Gap n={8} />
          )}
        </RowActions>
      </RowDrafts>
    </MenuRow>
  );
}

function ColumnNames({ data, rows }: { data: OnePageData; rows: ItemRow[] }) {
  const tickable = rows.filter((r) => priceLock(data, r) === null).map((r) => r.variantId);
  return (
    <div role="row" className={`items-center border-b border-surface-border py-2 text-xs font-semibold text-muted ${data.canPrice ? 'flex' : 'hidden'} ${GRID}`}>
      <span data-col="name" className="flex min-w-0 items-center gap-4">
        <span className="max-md:hidden">Item</span>
        {data.canPrice && <SelectCategory ids={tickable} category={rows[0]!.categoryName} />}
      </span>
      <span data-col="storeprice" className="max-md:hidden">Store price</span>
      <span data-col="onlineprice" className="max-md:hidden">Online price</span>
      <span data-col="kitchen" className="max-md:hidden">Kitchen</span>
      <span data-col="on" className="max-md:hidden">
        On<span className="sr-only">{` at ${data.storeName}`}</span>
      </span>
      <span data-col="online" className="max-md:hidden">Online</span>
      <span className="max-md:hidden">Sold out</span>
      <span className="max-md:hidden md:text-right">{data.canManage ? 'Edit' : ''}</span>
      <span className="menu-narrow" />
    </div>
  );
}

function CategoryBody({ data, rows, notListed, moveTo }: { data: OnePageData; rows: ItemRow[]; notListed: number; moveTo: CategoryChoice[] }) {
  return (
    <>
      {rows.length > 0 && (
        <div className="menu-list menu-list-items">
          <ColumnNames data={data} rows={rows} />
          <ul className="divide-y divide-surface-border">
            {rows.map((r) => (
              <ItemLine key={r.key} data={data} r={r} moveTo={moveTo} />
            ))}
          </ul>
        </div>
      )}
      {notListed > 0 && (
        <p data-not-listed className="py-2 text-xs text-muted">
          {`${notListed} more ${notListed === 1 ? 'item is' : 'items are'} not listed here. `}
          <Link href={`/menu/stores/${data.storeId}`} className={`${NAV_LINK} text-xs`}>
            See the full list
          </Link>
        </p>
      )}
      {rows.length === 0 && notListed === 0 && <EmptyNote className="py-2">No items yet.</EmptyNote>}
    </>
  );
}

function RetiredItems({ items, linked }: { items: readonly OverviewItem[]; linked: boolean }) {
  if (items.length === 0) return <EmptyNote className="py-2">No retired items here.</EmptyNote>;
  return (
    <ul className="divide-y divide-surface-border">
      {items.map((i) => (
        <li key={i.id} className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
          {linked ? (
            <Link href={`/menu/items/${i.id}`} className={`${NAV_LINK} font-semibold`}>
              {i.name}
            </Link>
          ) : (
            <span className="font-semibold">{i.name}</span>
          )}
          <Badge status="retired" />
        </li>
      ))}
    </ul>
  );
}

/** What the list needs beside the rows: the catalogue it counts from, the view it is in, and what the category windows keep. */
export interface ItemsView {
  /** The owner's categories in menu order, retired ones too. */
  categories: readonly CategoryRow[];
  /** Every catalogue item, any status: what the counts and the Retired view read. */
  overview: readonly OverviewItem[];
  show: ItemShow;
  q: string;
  typed: Record<string, ReturnType<typeof typedFor>>;
  refusal: string | null;
  redirectToken: string;
}

const alacarte = (i: OverviewItem): boolean => i.itemType === 'a_la_carte';

/** The retired items the search leaves, by category. */
export function retiredItems(view: Pick<ItemsView, 'categories' | 'overview' | 'q'>): OverviewItem[] {
  const nameOf = new Map(view.categories.map((c) => [c.id, c.name]));
  return view.overview.filter((i) => alacarte(i) && i.status === 'retired' && matchesQuery(view.q, i.name, nameOf.get(i.categoryId), ...i.variantLabels));
}

function sectionsOf(data: OnePageData, rows: ItemRow[], moveTo: CategoryChoice[], view: ItemsView): Section[] {
  const filtering = view.show !== 'all' || view.q !== '';
  const sections: Section[] = [];
  const actions = (c: CategoryRow) =>
    data.canManage && c.status === 'active' ? <CategoryActions c={c} storeId={data.storeId} typed={view.typed[c.id] ?? null} refusal={view.refusal} redirectToken={view.redirectToken} /> : undefined;
  const holds = (categoryId: string): number => view.overview.filter((i) => i.categoryId === categoryId && alacarte(i) && i.status === 'active').length;
  const countWords = (n: number): string => (n === 0 ? 'No items' : itemsWords(n));

  if (view.show === 'retired') {
    const gone = retiredItems(view);
    for (const c of view.categories) {
      const mine = gone.filter((i) => i.categoryId === c.id);
      const retiredHere = c.status !== 'active' && matchesQuery(view.q, c.name);
      if (mine.length === 0 && !retiredHere) continue;
      sections.push({
        id: c.id,
        name: c.name,
        count: countWords(holds(c.id)),
        needs: null,
        badge: c.status === 'active' ? undefined : <Badge status="retired" />,
        actions: actions(c),
        openByDefault: true,
        body: <RetiredItems items={mine} linked={data.canManage || data.canPrice} />,
      });
    }
    return sections;
  }

  const notYet = rows.filter((r) => r.virtual !== null);
  if (notYet.length > 0) {
    sections.push({ id: 'not-on-menu', name: 'Not on the menu yet', count: itemsWords(notYet.length), needs: null, openByDefault: true, body: <NotOnMenuYet data={data} rows={notYet} /> });
  }
  let first = true;
  for (const c of view.categories.filter((x) => x.status === 'active')) {
    const shown = rows.filter((r) => r.virtual === null && r.categoryId === c.id);
    const count = holds(c.id);
    if (filtering ? shown.length === 0 : count === 0 && shown.length === 0 && !data.canManage) continue;
    const all = data.items.filter((r) => r.virtual === null && r.categoryId === c.id);
    // On All, an item not sold here is counted above but has no row: the line below says so.
    const listed = new Set((filtering ? all : shown).map((r) => r.itemId));
    const needs = new Set(all.filter((r) => r.status === 'needs_setup').map((r) => r.itemId)).size;
    sections.push({
      id: c.id,
      name: c.name,
      count: countWords(count),
      needs: needs === 0 ? null : `${needs} ${needs === 1 ? 'needs' : 'need'} setup`,
      actions: actions(c),
      openByDefault: filtering || first,
      body: <CategoryBody data={data} rows={shown} notListed={Math.max(0, count - listed.size)} moveTo={moveTo} />,
    });
    first = false;
  }
  return sections;
}

/** `moveTo`: the active owner categories an item can move to (built-ins left out). Empty = the row shows its category as plain text and the batch bar has no Move. */
export function ItemsTab({ data, rows: allRows, moveTo = [], view }: { data: OnePageData; rows: ItemRow[]; moveTo?: CategoryChoice[]; view: ItemsView }) {
  const rows = allRows.filter((r) => r.virtual === null);
  const priceBlock = data.canPrice ? null : 'You can see prices here but not change them.';
  const sections = sectionsOf(data, allRows, moveTo, view);
  const nameOf = new Map(view.categories.map((c) => [c.id, c.name]));
  const movable = view.overview.filter((i) => alacarte(i) && i.status === 'active').map((i) => ({ id: i.id, name: i.name, categoryId: i.categoryId, categoryName: nameOf.get(i.categoryId) ?? '' }));
  return (
    <AddItemsHost categories={view.categories.map((c) => ({ id: c.id, name: c.name }))} items={movable} tab="items" store={data.storeId}>
      <BatchProvider>
        <CategoryList viewKey={`${view.show}|${view.q}`} sections={sections} />
        {sections.length === 0 && <EmptyNote className="py-4">{view.categories.length === 0 ? 'There are no categories yet.' : view.show === 'retired' ? 'Nothing is retired.' : 'No items match.'}</EmptyNote>}
        <SignalTip kind="help" label="Items">
          {`Only items that use a stock item marked "Sold à la carte" at ${data.storeName}, and dishes made here, are listed.`}
        </SignalTip>
        {data.canPrice && (
          <BatchBar storeId={data.storeId} stations={data.stations} kitchenLockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} rows={rows.map((r) => ({ id: r.variantId, itemId: r.itemId, name: r.name, storeAmount: r.storePrice, needsSuperAdmin: data.canPrice && !r.mayFlip }))} lockedBecause={priceBlock} moveTo={moveTo} moveLockedBecause={MANAGE_LOCK(data)} />
        )}
      </BatchProvider>
    </AddItemsHost>
  );
}
