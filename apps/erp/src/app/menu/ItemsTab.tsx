/**
 * T-672 S4 + T-767 S2 + Step 2 menu/prices split - the À la carte & add-ons tab: dishes and drinks grouped by category, one compact row each.
 * Pricing lives exclusively on /prices and stock lives on /items & /inventory. Each row shows operational controls gated by capability:
 * checkbox + Item name, Kitchen station, Category, Status dot, Online switch, On at store switch, Sold out switch, and circular Edit link.
 * Desktop hides ⋯; narrow screens restore ⋯ for dropped columns (and the auto sold-out override note).
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, Gap, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SignalTip, type SheetItem, EmptyNote } from '@/components/ui';
import { AddToMenuButton, AUTO_CLEAR_NOTE, BatchBar, BatchProvider, CategoryPick, OnlineSwitch, RowCheck, SelectCategory, SoldOutSwitch } from './ItemControls';
import { KitchenPick, RowSwitch } from './PackageControls';
import { PAIR_WORDS } from './setup-helpers';
import type { ItemRow } from './items-data';
import type { OnePageData } from './one-page-data';
import type { CategoryChoice } from './ItemControls';

/* The column tracks, and which columns a narrow list drops, are in globals.css (`menu-list-items`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';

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

/** WHY a row is sold out: the system did it at zero stock ("Sold out · stock 0"), or a person did (their name and the time on hover). */
export function SoldOutBadge({ why }: { why: ItemRow['soldOutWhy'] }) {
  if (why?.auto) return <span data-row-tip="" title="Sold out by itself: the stock at this store reached 0. It clears when stock arrives."><Badge tone="warning" label="Sold out · stock 0" className="whitespace-nowrap" /></span>;
  return <span data-row-tip="" title={why ? `Marked sold out by ${why.by} at ${why.at}.` : 'Marked sold out today.'}><Badge tone="warning" label="Sold out" className="whitespace-nowrap" /></span>;
}

function priceLock(d: OnePageData, r: ItemRow): string | null {
  if (!d.canPrice) return 'You can see prices here but not change them.';
  if (!r.mayFlip) return PAIR_WORDS;
  return null;
}

const MANAGE_LOCK = (d: OnePageData): string | null => (d.canManage ? null : 'Only a menu manager can change this.');

const EDIT_LINK = 'inline-flex h-11 w-11 items-center justify-center rounded-full bg-ink text-canvas hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

function PencilIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

/** Narrow-screen ⋯ list: dropped columns (and the auto sold-out override note). Hidden on desktop via CSS. */
function moreItems(data: OnePageData, r: ItemRow, moveTo: CategoryChoice[]): SheetItem[] {
  const items: SheetItem[] = [];
  const read = (key: string, label: string, value: string): void => void items.push({ key, label, value, node: null });
  const stationName = data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station';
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
  if (!data.canPrice) read('online', 'Online', r.online.kind !== 'none' ? 'On' : 'Off');
  // T-673 rule 7: the staff override of a system sold-out has a consequence, said in a visible line (a tablet has no hover).
  if (r.soldOut && r.soldOutWhy?.auto === true) {
    items.push({ key: 'soldout-note', label: 'Sold out today', node: <p data-auto-clear-note className="text-xs text-muted">{AUTO_CLEAR_NOTE}</p> });
  }
  return items;
}

/** T-696 R4: stock items ticked "Sold à la carte" here that are not on the menu yet: name, code, status, and (for people who may price here) one button. */
function NotOnMenuYet({ data, rows }: { data: OnePageData; rows: ItemRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="Not on the menu yet" className="space-y-0">
      <h2 className="border-b border-surface-border pb-2 pt-2 text-xs font-semibold uppercase text-muted">Not on the menu yet</h2>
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
    </section>
  );
}

/** `moveTo`: the active owner categories an item can move to (built-ins left out). Empty = the row shows its category as plain text and the batch bar has no Move. */
export function ItemsTab({ data, rows: allRows, moveTo = [] }: { data: OnePageData; rows: ItemRow[]; moveTo?: CategoryChoice[] }) {
  const notYet = allRows.filter((r) => r.virtual !== null);
  const rows = allRows.filter((r) => r.virtual === null);
  const groups = data.itemCategories.map((c) => ({ category: c, rows: rows.filter((r) => r.categoryId === c.id) })).filter((g) => g.rows.length > 0);
  const priceBlock = data.canPrice ? null : 'You can see prices here but not change them.';
  return (
    <BatchProvider>
      <div className="menu-list menu-list-items">
        <div role="row" className={`hidden border-b border-surface-border pb-2 text-xs font-semibold text-muted ${GRID}`}>
          <span data-col="name">Item</span>
          <span data-col="kitchen">Kitchen station</span>
          <span data-col="category">Category</span>
          <span data-col="status" className="text-center">
            <span className="sr-only">Status</span>
          </span>
          <span data-col="online">Online</span>
          <span>{`On at ${data.storeName}`}</span>
          <span>Sold out</span>
          <span className="text-right">Edit</span>
          <span className="menu-narrow" />
        </div>
        <NotOnMenuYet data={data} rows={notYet} />
        {groups.map((g) => (
          <section key={g.category.id} aria-label={g.category.name} className="space-y-0">
            <h2 className="flex items-center justify-between gap-2 border-b border-surface-border pb-2 pt-2 text-xs font-semibold uppercase text-muted">
              {g.category.name}
              {data.canPrice && <SelectCategory ids={g.rows.filter((r) => priceLock(data, r) === null).map((r) => r.variantId)} category={g.category.name} />}
            </h2>
            <ul className="divide-y divide-surface-border">
              {g.rows.map((r) => {
                const more = moreItems(data, r, moveTo);
                const stationName = data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station';
                const onLock = r.mayFlip ? null : data.canPrice ? 'This store prices by menu hours, so only a super admin can switch it on or off.' : 'You can see this but not change it.';
                const onlineLock = priceLock(data, r);
                return (
                <MenuRow key={r.key} id={`row-${r.variantId}`} grid={GRID} muted={!r.on}>
                  <RowHead>
                    <div data-col="name" className={`flex min-w-0 items-center gap-2 ${cell(1)}`}>
                      {data.canPrice && (
                        <div className="shrink-0">
                          <RowCheck id={r.variantId} name={r.name} disabledBecause={priceLock(data, r)} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {data.canManage || data.canPrice ? (
                            <RowNameLink id={r.itemId} href={`/menu/items/${r.itemId}`}>
                              {r.name}
                            </RowNameLink>
                          ) : (
                            <span className="inline-flex min-h-11 items-center font-semibold md:min-h-6">{r.name}</span>
                          )}
                          {r.soldOut && <SoldOutBadge why={r.soldOutWhy} />}
                        </div>
                      </div>
                    </div>
                    <span data-col="status" className={`flex shrink-0 items-center md:justify-center ${cell(4)}`}>
                      <StatusDot row={r} />
                    </span>
                  </RowHead>
                  <RowActions moreOrder={9} more={more.length > 0 ? { name: r.name, items: more } : undefined}>
                    {data.canKitchen ? (
                      <div data-col="kitchen" className={`min-w-0 max-md:hidden ${cell(2)}`}>
                        <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} />
                      </div>
                    ) : (
                      <span data-col="kitchen" className={`truncate text-xs max-md:hidden ${cell(2)}`}>
                        {stationName}
                      </span>
                    )}
                    {data.canManage && moveTo.length > 0 ? (
                      <div data-col="category" className={`min-w-0 max-md:hidden ${cell(3)}`}>
                        <CategoryPick itemId={r.itemId} name={r.name} categoryId={r.categoryId} categoryName={r.categoryName} options={moveTo} lockedBecause={null} />
                      </div>
                    ) : (
                      <span data-col="category" className={`truncate text-xs max-md:hidden ${cell(3)}`}>
                        {r.categoryName}
                      </span>
                    )}
                    {data.canPrice ? (
                      <>
                        <div data-col="online" className={`flex items-center gap-2 ${cell(5)}`}>
                          <span className="text-xs text-muted md:hidden">Online</span>
                          <OnlineSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.online.kind !== 'none'} hasStorePrice={r.storePrice !== null} lockedBecause={onlineLock} />
                        </div>
                        <div className={cell(6)}>
                          <RowSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.on} slots={r.slots} lockedBecause={onLock} noKitchen={r.stationId === null} />
                        </div>
                      </>
                    ) : (
                      <>
                        <span data-col="online" className={`text-xs max-md:hidden ${cell(5)}`}>
                          {r.online.kind !== 'none' ? 'On' : 'Off'}
                        </span>
                        <Gap n={6} />
                      </>
                    )}
                    {data.canSell ? (
                      <div className={`flex items-center gap-2 ${cell(7)}`}>
                        <span className="text-xs text-muted md:hidden">Sold out</span>
                        <SoldOutSwitch storeId={data.storeId} itemId={r.itemId} variantId={r.soldOutVariantId} name={r.name} soldOut={r.soldOut} auto={r.soldOutWhy?.auto === true} lockedBecause={null} />
                      </div>
                    ) : (
                      <Gap n={7} />
                    )}
                    {data.canManage ? (
                      <div className={`flex md:justify-end ${cell(8)}`}>
                        <Link href={`/menu/items/${r.itemId}`} className={EDIT_LINK} aria-label={`Edit ${r.name}`} title={`Edit ${r.name}`} data-edit-for={r.itemId}>
                          <PencilIcon />
                        </Link>
                      </div>
                    ) : (
                      <Gap n={8} />
                    )}
                  </RowActions>
                </MenuRow>
                );
              })}
            </ul>
          </section>
        ))}
        {allRows.length === 0 && <EmptyNote className="py-4">No items match.</EmptyNote>}
        <SignalTip kind="help" label="Items">
          {`Only items that use a stock item marked "Sold à la carte" at ${data.storeName}, and dishes made here, are listed.`}
          {data.itemsLeftOut > 0 && ` ${data.itemsLeftOut} ${data.itemsLeftOut === 1 ? 'item is' : 'items are'} left out (wholesale only or no stock link): `}
          {data.itemsLeftOut > 0 && (
            <Link href={`/menu/stores/${data.storeId}`} className={NAV_LINK}>
              see the full list
            </Link>
          )}
        </SignalTip>
        {data.canPrice && (
          <BatchBar storeId={data.storeId} stations={data.stations} kitchenLockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} rows={rows.map((r) => ({ id: r.variantId, itemId: r.itemId, name: r.name, storeAmount: r.storePrice, needsSuperAdmin: data.canPrice && !r.mayFlip }))} lockedBecause={priceBlock} moveTo={moveTo} moveLockedBecause={MANAGE_LOCK(data)} />
        )}
      </div>
    </BatchProvider>
  );
}
