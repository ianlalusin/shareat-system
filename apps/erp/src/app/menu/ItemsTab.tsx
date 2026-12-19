/**
 * T-672 S4 - the À la carte & add-ons tab: dishes and drinks grouped by category, one compact row each. TWO prices on every row (Store price, an inline cell; Online price,
 * its rule in words with the peso amount and a small window to change it), stock on hand at this store, the kitchen select, the category select (T-730: quick edit; every à la carte item is an unli add-on, so there is no switch), "Sold out today", status, and the On switch. A checkbox column feeds the batch bar ("Online price for N items: Store price + 5").
 * On a phone a row is two lines: price, On, Edit, then ⋯ with everything else.
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SheetEditButton, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { AddToMenuButton, BatchBar, BatchProvider, CategoryPick, OnlinePriceCell, RowCheck, SelectCategory, SoldOutSwitch } from './ItemControls';
import { KitchenPick, PriceCell, RowSwitch } from './PackageControls';
import { stockWords } from './items-helpers';
import { PAIR_WORDS } from './setup-helpers';
import type { ItemRow } from './items-data';
import type { OnePageData } from './one-page-data';
import type { CategoryChoice } from './ItemControls';

const GRID =
  'md:grid md:grid-cols-[1.75rem_minmax(6rem,1.5fr)_6.5rem_6.5rem_3.5rem_minmax(6rem,1fr)_8rem_4.5rem_6rem_5rem_4rem] md:items-center md:gap-x-2';

function Status({ row }: { row: ItemRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <StatusBadge lines={row.problems.filter((p) => !p.info)} />;
  return <Badge tone="success" label="Ready" />;
}

/** WHY a row is sold out: the system did it at zero stock ("Sold out · stock 0"), or a person did (their name and the time on hover). */
export function SoldOutBadge({ why }: { why: ItemRow['soldOutWhy'] }) {
  if (why?.auto) return <span title="Sold out by itself: the stock at this store reached 0. It clears when stock arrives."><Badge tone="warning" label="Sold out · stock 0" className="whitespace-nowrap" /></span>;
  return <span title={why ? `Marked sold out by ${why.by} at ${why.at}.` : 'Marked sold out today.'}><Badge tone="warning" label="Sold out" className="whitespace-nowrap" /></span>;
}

function priceLock(d: OnePageData, r: ItemRow): string | null {
  if (!d.canPrice) return 'You can see prices here but not change them.';
  if (!r.mayFlip) return PAIR_WORDS;
  return null;
}

const MANAGE_LOCK = (d: OnePageData): string | null => (d.canManage ? null : 'Only a menu manager can change this.');

const EDIT_LINK = 'inline-flex min-h-11 items-center rounded-[12px] border border-field-border px-4 text-sm font-semibold hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink max-md:px-4';

/** The row's controls in PHONE priority order (store price, On, Edit); online price, kitchen, category and sold out are reached through the ⋯ sheet on a phone. */
function controls(data: OnePageData, r: ItemRow, moveTo: CategoryChoice[]): RowControl[] {
  const lock = priceLock(data, r);
  const onLock = r.mayFlip ? null : data.canPrice ? 'This store prices by menu hours, so only a super admin can switch it on or off.' : 'You can see this but not change it.';
  return [
    {
      key: 'price',
      node: (
        <div className={`flex flex-wrap items-start gap-x-4 gap-y-1 ${cell(3)}`}>
          {r.slots.map((s, i) => (
            <PriceCell key={s.daypartId ?? 'all'} storeId={data.storeId} variantId={r.variantId} slots={r.slots} slotIndex={i} lockedBecause={lock} each />
          ))}
        </div>
      ),
    },
    {
      key: 'on',
      phoneClass: 'ml-auto',
      node: (
        <div className={`ml-auto md:ml-0 ${cell(10)}`}>
          <RowSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.on} slots={r.slots} lockedBecause={onLock} noKitchen={r.stationId === null} />
        </div>
      ),
    },
    {
      key: 'edit',
      node: (
        <div className={cell(11)}>
          <Link href={`/menu/items/${r.itemId}`} className={EDIT_LINK} aria-label={`Edit ${r.name}`} data-edit-for={r.itemId}>
            Edit
          </Link>
        </div>
      ),
    },
    {
      key: 'online',
      node: (
        <div className={`min-w-0 ${cell(4)}`}>
          <OnlinePriceCell storeId={data.storeId} name={r.name} variantIds={[r.variantId]} view={r.online} storePrice={r.storePrice} lockedBecause={lock} />
        </div>
      ),
    },
    {
      key: 'kitchen',
      node: (
        <div className={`min-w-0 md:flex-none ${cell(6)}`}>
          <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} />
        </div>
      ),
    },
    {
      key: 'category',
      node: (
        <div className={`min-w-0 ${cell(7)}`}>
          <CategoryPick itemId={r.itemId} name={r.name} categoryId={r.categoryId} categoryName={r.categoryName} options={moveTo} lockedBecause={MANAGE_LOCK(data)} />
        </div>
      ),
    },
    {
      key: 'soldout',
      node: (
        <div className={cell(8)}>
          <SoldOutSwitch storeId={data.storeId} itemId={r.itemId} variantId={r.soldOutVariantId} name={r.name} soldOut={r.soldOut} auto={r.soldOutWhy?.auto === true} lockedBecause={data.canSell ? null : 'Only people who take orders at this store can mark an item sold out.'} />
        </div>
      ),
    },
  ];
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
      <div>
        <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
          <span />
          <span>Item</span>
          <span>Store price</span>
          <span>Online price</span>
          <span>Stock (base unit)</span>
          <span>Kitchen</span>
          <span>Category</span>
          <span>Sold out</span>
          <span>Status</span>
          <span>{`On at ${data.storeName}`}</span>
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
              {g.rows.map((r) => (
                <MenuRow key={r.key} id={`row-${r.variantId}`} grid={GRID} muted={!r.on}>
                  <RowHead>
                    <div className="flex min-w-0 items-start gap-1 md:contents">
                      <div className={`shrink-0 ${cell(1)}`}>
                        <RowCheck id={r.variantId} name={r.name} disabledBecause={priceLock(data, r)} />
                      </div>
                      <div className={`min-w-0 ${cell(2)}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <RowNameLink id={r.itemId} href={`/menu/items/${r.itemId}`}>
                            {r.name}
                          </RowNameLink>
                          {r.soldOut && <SoldOutBadge why={r.soldOutWhy} />}
                        </div>
                        <p className="truncate text-xs text-muted md:hidden">{`Online ${r.online.text}${r.online.amount ? ` ₱${r.online.amount.replace(/\.00$/, '')}` : ''} · Stock ${stockWords(r.onHand, r.onHandUnit)}`}</p>
                      </div>
                    </div>
                    <span className={`shrink-0 ${cell(9)}`}>
                      <Status row={r} />
                    </span>
                  </RowHead>
                  <RowActions
                    controls={controls(data, r, moveTo)}
                    more={{
                      name: r.name,
                      items: [
                        { key: 'online', label: 'Online price', value: `${r.online.text}${r.online.amount ? ` · ₱${r.online.amount.replace(/\.00$/, '')}` : ''}`, node: <OnlinePriceCell storeId={data.storeId} name={r.name} variantIds={[r.variantId]} view={r.online} storePrice={r.storePrice} lockedBecause={priceLock(data, r)} /> },
                        { key: 'kitchen', label: 'Kitchen station', value: data.stations.find((x) => x.id === r.stationId)?.name ?? 'Pick a station', node: <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} /> },
                        { key: 'category', label: 'Category', value: r.categoryName, node: <CategoryPick itemId={r.itemId} name={r.name} categoryId={r.categoryId} categoryName={r.categoryName} options={moveTo} lockedBecause={MANAGE_LOCK(data)} /> },
                        { key: 'soldout', label: 'Sold out today', node: <SoldOutSwitch storeId={data.storeId} itemId={r.itemId} variantId={r.soldOutVariantId} name={r.name} soldOut={r.soldOut} auto={r.soldOutWhy?.auto === true} explain lockedBecause={data.canSell ? null : 'Only people who take orders at this store can mark an item sold out.'} /> },
                        { key: 'edit', node: <SheetEditButton id={r.itemId} label="Edit item" /> },
                      ] satisfies SheetItem[],
                    }}
                  >
                    <span className={`hidden text-xs tabular-nums md:inline ${cell(5)}`} title="On hand at this store. A dash means stock is not counted for it.">
                      {stockWords(r.onHand, r.onHandUnit)}
                    </span>
                  </RowActions>
                </MenuRow>
              ))}
            </ul>
          </section>
        ))}
        {allRows.length === 0 && <EmptyNote className="py-4">No items match.</EmptyNote>}
        <p className="pt-2 text-xs text-muted">
          {`Only items that use a stock item marked "Sold à la carte" at ${data.storeName}, and dishes made here, are listed.`}
          {data.itemsLeftOut > 0 && ` ${data.itemsLeftOut} ${data.itemsLeftOut === 1 ? 'item is' : 'items are'} left out (wholesale only or no stock link): `}
          {data.itemsLeftOut > 0 && (
            <Link href={`/menu/stores/${data.storeId}`} className={NAV_LINK}>
              see the full list
            </Link>
          )}
        </p>
        <BatchBar storeId={data.storeId} rows={rows.map((r) => ({ id: r.variantId, itemId: r.itemId, name: r.name, storeAmount: r.storePrice, needsSuperAdmin: data.canPrice && !r.mayFlip }))} lockedBecause={priceBlock} moveTo={moveTo} moveLockedBecause={MANAGE_LOCK(data)} />
      </div>
    </BatchProvider>
  );
}
