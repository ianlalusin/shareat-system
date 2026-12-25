/**
 * T-672 S4 + T-767 S2 - the À la carte & add-ons tab: dishes and drinks grouped by category, one compact row each. Ian's rule (board 5 = B): EVERY control on a row counts, 3 at most.
 * So a row shows exactly three: the On switch, Edit, and the Sold out switch; then ⋯ holds Store price, Online price, Kitchen station and Category (each still saves in place there).
 * Those four columns, and Stock, are read-only text in the row. A checkbox column feeds the batch bar (online price, category and kitchen for many items at once).
 * The item's Edit link opens the item page, which does not hold the store price, so the price editor lives in the ⋯ list.
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, Gap, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SignalTip, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { AddToMenuButton, AUTO_CLEAR_NOTE, BatchBar, BatchProvider, CategoryPick, OnlinePriceCell, RowCheck, SelectCategory, SoldOutSwitch } from './ItemControls';
import { KitchenPick, PriceCell, RowSwitch } from './PackageControls';
import { stockWords } from './items-helpers';
import { PAIR_WORDS } from './setup-helpers';
import type { ItemRow } from './items-data';
import type { OnePageData } from './one-page-data';
import type { CategoryChoice } from './ItemControls';

/* The column tracks, and which columns a narrow list drops, are in globals.css (`menu-list-items`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';

function Status({ row }: { row: ItemRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <StatusBadge lines={row.problems.filter((p) => !p.info)} />;
  return <Badge tone="success" label="Ready" />;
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

const peso = (v: string): string => `₱${v.replace(/\.00$/, '')}`;

/** The store price(s) as plain words: "₱120", or "Lunch ₱120 · Dinner ₱140" when it follows menu hours; a dash when none is set. */
function storePriceText(r: ItemRow): string {
  const parts = r.slots.map((s) => (s.amount === null ? null : s.daypartName ? `${s.daypartName} ${peso(s.amount)}` : peso(s.amount)));
  const set = parts.filter((p): p is string => p !== null);
  return set.length === 0 ? '—' : set.join(' · ');
}

const EDIT_LINK = 'inline-flex min-h-11 items-center rounded-[12px] border border-field-border px-4 text-sm font-semibold hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink max-md:px-4';

/** The row's controls, filtered to what this viewer may act on: On (`canPrice`), Edit (`canManage`), Sold out (`canSell`). Everything else is in the ⋯ list (`moreItems`). */
function controls(data: OnePageData, r: ItemRow): RowControl[] {
  const onLock = r.mayFlip ? null : data.canPrice ? 'This store prices by menu hours, so only a super admin can switch it on or off.' : 'You can see this but not change it.';
  const out: RowControl[] = [];
  if (data.canPrice) {
    out.push({
      key: 'on',
      node: (
        <div className={cell(10)}>
          <RowSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.on} slots={r.slots} lockedBecause={onLock} noKitchen={r.stationId === null} />
        </div>
      ),
    });
  }
  if (data.canManage) {
    out.push({
      key: 'edit',
      node: (
        <div className={cell(11)}>
          <Link href={`/menu/items/${r.itemId}`} className={EDIT_LINK} aria-label={`Edit ${r.name}`} data-edit-for={r.itemId}>
            Edit
          </Link>
        </div>
      ),
    });
  }
  if (data.canSell) {
    out.push({
      key: 'soldout',
      node: (
        <div className={`flex items-center gap-1 ${cell(8)}`}>
          <span className="text-xs text-muted md:hidden">Sold out</span>
          <SoldOutSwitch storeId={data.storeId} itemId={r.itemId} variantId={r.soldOutVariantId} name={r.name} soldOut={r.soldOut} auto={r.soldOutWhy?.auto === true} lockedBecause={null} />
        </div>
      ),
    });
  }
  return out;
}

/** What the ⋯ list holds: each editor is shown only to a viewer who holds its capability. */
function moreItems(data: OnePageData, r: ItemRow, moveTo: CategoryChoice[]): SheetItem[] {
  const lock = priceLock(data, r);
  const items: SheetItem[] = [];
  const read = (key: string, label: string, value: string): void => void items.push({ key, label, value, node: null });
  const online = `${r.online.text}${r.online.amount ? ` · ${peso(r.online.amount)}` : ''}`;
  if (!data.canPrice) read('online', 'Online price', online);
  if (!data.canKitchen) read('kitchen', 'Kitchen station', data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station');
  if (!data.canManage) read('category', 'Category', r.categoryName);
  read('stock', 'Stock (base unit)', stockWords(r.onHand, r.onHandUnit));
  if (data.canPrice) {
    items.push(
      {
        key: 'price',
        label: 'Store price',
        value: storePriceText(r),
        node: (
          <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
            {r.slots.map((s, i) => (
              <PriceCell key={s.daypartId ?? 'all'} storeId={data.storeId} variantId={r.variantId} slots={r.slots} slotIndex={i} lockedBecause={lock} each />
            ))}
          </div>
        ),
      },
      { key: 'online', label: 'Online price', value: online, node: <OnlinePriceCell storeId={data.storeId} name={r.name} variantIds={[r.variantId]} view={r.online} storePrice={r.storePrice} lockedBecause={lock} /> },
    );
  }
  if (data.canKitchen) {
    items.push({ key: 'kitchen', label: 'Kitchen station', value: data.stations.find((x) => x.id === r.stationId)?.name ?? 'Pick a station', node: <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} /> });
  }
  if (data.canManage) {
    items.push({ key: 'category', label: 'Category', value: r.categoryName, node: <CategoryPick itemId={r.itemId} name={r.name} categoryId={r.categoryId} categoryName={r.categoryName} options={moveTo} lockedBecause={null} /> });
  }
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
        <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
          <span />
          <span data-col="name">Item</span>
          <span data-col="price">Store price</span>
          <span data-col="online">Online price</span>
          <span data-col="stock">Stock (base unit)</span>
          <span data-col="kitchen">Kitchen</span>
          <span data-col="category">Category</span>
          <span>Sold out</span>
          <span data-col="status">Status</span>
          <span>{`On at ${data.storeName}`}</span>
          <span />
          <span />
        </div>
        <NotOnMenuYet data={data} rows={notYet} />
        {groups.map((g) => (
          <section key={g.category.id} aria-label={g.category.name} className="space-y-0">
            <h2 className="flex items-center justify-between gap-2 border-b border-surface-border pb-1 pt-2 text-xs font-semibold uppercase text-muted">
              {g.category.name}
              {data.canPrice && <SelectCategory ids={g.rows.filter((r) => priceLock(data, r) === null).map((r) => r.variantId)} category={g.category.name} />}
            </h2>
            <ul className="divide-y divide-surface-border">
              {g.rows.map((r) => {
                const more = moreItems(data, r, moveTo);
                return (
                <MenuRow key={r.key} id={`row-${r.variantId}`} grid={GRID} muted={!r.on}>
                  <RowHead>
                    <div className="flex min-w-0 items-start gap-1 md:contents">
                      <div className={`shrink-0 ${cell(1)}`}>
                        {data.canPrice && <RowCheck id={r.variantId} name={r.name} disabledBecause={priceLock(data, r)} />}
                      </div>
                      <div data-col="name" className={`min-w-0 ${cell(2)}`}>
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
                        <p className="menu-sub truncate text-xs text-muted md:hidden">{`Store ${storePriceText(r)} · Online ${r.online.text}${r.online.amount ? ` ${peso(r.online.amount)}` : ''} · Stock ${stockWords(r.onHand, r.onHandUnit)}`}</p>
                      </div>
                    </div>
                    <span data-col="status" className={`shrink-0 ${cell(9)}`}>
                      <Status row={r} />
                    </span>
                  </RowHead>
                  <RowActions controls={controls(data, r)} moreOrder={12} more={more.length > 0 ? { name: r.name, items: more } : undefined}>
                    <span data-col="price" className={`text-xs tabular-nums max-md:hidden ${cell(3)}`}>{storePriceText(r)}</span>
                    <span data-col="online" className={`min-w-0 text-xs max-md:hidden ${cell(4)}`}>
                      <span className="block truncate">{r.online.text}</span>
                      {r.online.amount !== null && <span className="font-semibold tabular-nums">{peso(r.online.amount)}</span>}
                    </span>
                    <span data-col="stock" className={`text-xs tabular-nums max-md:hidden ${cell(5)}`} title="On hand at this store. A dash means stock is not counted for it.">
                      {stockWords(r.onHand, r.onHandUnit)}
                    </span>
                    <span data-col="kitchen" className={`truncate text-xs max-md:hidden ${cell(6)}`}>{data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station'}</span>
                    <span data-col="category" className={`truncate text-xs max-md:hidden ${cell(7)}`}>{r.categoryName}</span>
                    {!data.canSell && <Gap n={8} />}
                    {!data.canPrice && <Gap n={10} />}
                    {!data.canManage && <Gap n={11} />}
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
