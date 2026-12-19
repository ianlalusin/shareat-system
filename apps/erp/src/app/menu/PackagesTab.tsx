/**
 * T-672 S2 - the Packages tab: one line per package. Price per head per menu hour edits in place, the kitchen is a select, on/off is a switch, and the
 * status says Ready, Off, or "Needs setup" with a hover list that links to each fix. Edit opens the whole package in one window.
 */
import { Badge, cell, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SheetEditButton, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { EditPackageWindow } from './EditPackageWindow';
import { KitchenPick, MoreActions, PriceCell, RowMore, RowSwitch } from './PackageControls';
import { OnlinePriceCell } from './ItemControls';
import { hiddenLine, PAIR_WORDS, willSeeLines } from './setup-helpers';
import type { OnePageData, PackageRow } from './one-page-data';

/**
 * T-687 fix pass: 16 px between columns on a laptop (8 on a tablet, where the row is tighter). The tracks are what the content needs, the name takes the rest:
 * price 10.25rem = the fixed menu-hour slot (T-682) + peso + 96 px box; kitchen 8.4rem = "Pick a station" in full with 8 px select sides; last 5.6rem =
 * Edit + the 44 px ⋯ target with no gap (the glyph is centred in its target, so it still reads as separate), which ends exactly at the page gutter.
 */
const GRID = 'md:grid md:grid-cols-[minmax(6.5rem,1fr)_10.25rem_4.25rem_3.25rem_8.4rem_3.5rem_4.5rem_4.25rem_5.6rem] md:items-center md:gap-x-2 xl:gap-x-4';

function Status({ row }: { row: PackageRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <StatusBadge lines={row.problems.filter((p) => !p.info)} />;
  return <Badge tone="success" label="Ready" />;
}

/** Why a price cannot be typed here, in words (null = it can). A dayparted store's prices are a super admin's: the domain refuses anyone else, so the cell says so up front. */
export function priceLock(d: OnePageData, p: PackageRow): string | null {
  if (!d.canPrice) return 'You can see prices here but not change them.';
  if (!p.mayFlip) return PAIR_WORDS;
  return null;
}

const countsWords = (p: PackageRow): string => `${p.refillItemIds.length} ${p.refillItemIds.length === 1 ? 'refill' : 'refills'} · ${p.flavourIds.length} ${p.flavourIds.length === 1 ? 'flavour' : 'flavours'}`;

/** The row's controls in PHONE priority order (price, On switch, Edit); the kitchen is reached through the ⋯ sheet on a phone. */
function controls(data: OnePageData, p: PackageRow, flipLock: string | null, defaultOpen: boolean): RowControl[] {
  return [
    {
      key: 'price',
      node: (
        <div className={`flex flex-wrap items-start gap-x-4 gap-y-1 ${cell(2)}`}>
          {p.slots.map((s, i) => (
            <PriceCell key={s.daypartId ?? 'all'} storeId={data.storeId} variantId={p.variantId} slots={p.slots} slotIndex={i} lockedBecause={priceLock(data, p) ?? (p.isBundle ? 'A bundle is priced in Edit.' : p.on ? null : 'It is off here. Switch it on, or open Edit to price it.')} />
          ))}
          {p.isBundle && p.slots[0]?.bundleHeads != null && <span className="self-center text-xs text-muted">{`for up to ${p.slots[0].bundleHeads}`}</span>}
        </div>
      ),
    },
    {
      key: 'on',
      phoneClass: 'ml-auto',
      node: (
        <div className={`ml-auto md:ml-0 ${cell(8)}`}>
          <RowSwitch storeId={data.storeId} name={p.name} variantId={p.variantId} on={p.on} slots={p.slots} lockedBecause={flipLock} noKitchen={p.stationId === null} />
        </div>
      ),
    },
    {
      key: 'edit',
      node: (
        <div className={`flex items-center gap-1 md:gap-0 ${cell(9)}`}>
          <EditPackageWindow
            storeId={data.storeId}
            storeName={data.storeName}
            pkg={p}
            stations={data.stations}
            refillChoices={data.refillChoices}
            flavourChoices={data.flavourChoices}
            canPrice={data.canPrice}
            canKitchen={data.canKitchen}
            canManage={data.canManage}
            defaultOpen={defaultOpen}
          />
          <span className="max-md:hidden">
            <RowMore storeId={data.storeId} itemId={p.itemId} name={p.name} variantId={p.variantId} slots={p.slots} otherStores={data.otherStores} canPrice={data.canPrice} canManage={data.canManage} />
          </span>
        </div>
      ),
    },
    {
      key: 'online',
      node: (
        <div className={`min-w-0 ${cell(3)}`}>
          <OnlinePriceCell storeId={data.storeId} name={p.name} variantIds={p.variantIds} view={p.online} storePrice={p.slots[0]?.amount ?? null} lockedBecause={priceLock(data, p)} />
        </div>
      ),
    },
    {
      key: 'kitchen',
      node: (
        <div className={`min-w-0 md:flex-none ${cell(5)}`}>
          <KitchenPick storeId={data.storeId} itemId={p.itemId} stationId={p.stationId} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} />
        </div>
      ),
    },
  ];
}

export function PackagesTab({ data, rows, openEdit }: { data: OnePageData; rows: PackageRow[]; openEdit: string | null }) {
  return (
    <div>
      <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
        <span>Package</span>
        <span>Price per head</span>
        <span>Online price</span>
        <span>Hours</span>
        <span>Kitchen</span>
        <span>Refills · flavours</span>
        <span>Status</span>
        <span>{`On at ${data.storeName}`}</span>
        <span />
      </div>
      <ul className="divide-y divide-surface-border">
        {rows.map((p) => {
          const see = willSeeLines(p.willSee);
          const flipLock = p.mayFlip ? null : data.canPrice ? 'This store prices by menu hours, so only a super admin can switch a package on or off.' : 'You can see this but not change it.';
          return (
            <MenuRow key={p.itemId} id={`row-${p.itemId}`} grid={GRID} muted={!p.on}>
              <RowHead>
                <div className={`min-w-0 ${cell(1)}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <RowNameLink id={p.itemId} href={`/menu/items/${p.itemId}`}>
                      {p.name}
                    </RowNameLink>
                    {p.isBundle && <Badge tone="info" label="Bundle" />}
                  </div>
                  <p className="truncate text-xs text-muted">{see.other ? `${see.headline} + ${see.other.replace('Other refills: ', '')}` : see.headline}</p>
                  <p className="truncate text-xs text-muted md:hidden">{`${p.hoursText} · ${countsWords(p)}`}</p>
                  {hiddenLine(data.storeName, p.hidden) && <p className="truncate text-xs text-muted">{hiddenLine(data.storeName, p.hidden)}</p>}
                </div>
                <span className={`shrink-0 ${cell(7)}`}>
                  <Status row={p} />
                </span>
              </RowHead>
              <RowActions
                controls={controls(data, p, flipLock, openEdit === p.itemId)}
                more={{
                  name: p.name,
                  items: [
                    { key: 'online', label: 'Online price', value: `${p.online.text}${p.online.amount ? ` · ₱${p.online.amount.replace(/.00$/, '')}` : ''}`, node: <OnlinePriceCell storeId={data.storeId} name={p.name} variantIds={p.variantIds} view={p.online} storePrice={p.slots[0]?.amount ?? null} lockedBecause={priceLock(data, p)} /> },
                    { key: 'kitchen', label: 'Kitchen station', value: data.stations.find((x) => x.id === p.stationId)?.name ?? 'Pick a station', node: <KitchenPick storeId={data.storeId} itemId={p.itemId} stationId={p.stationId} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} /> },
                    { key: 'edit', node: <SheetEditButton id={p.itemId} label="Edit package" /> },
                    { key: 'more', node: <div className="flex flex-col"><MoreActions storeId={data.storeId} itemId={p.itemId} name={p.name} variantId={p.variantId} slots={p.slots} otherStores={data.otherStores} canPrice={data.canPrice} canManage={data.canManage} /></div> },
                  ] satisfies SheetItem[],
                }}
              >
                <span className={`hidden text-xs md:inline ${cell(4)}`}>{p.hoursText}</span>
                <span className={`hidden text-xs tabular-nums md:inline ${cell(6)}`}>{countsWords(p)}</span>
              </RowActions>
            </MenuRow>
          );
        })}
      </ul>
      {rows.length === 0 && <EmptyNote className="py-4">No packages match.</EmptyNote>}
    </div>
  );
}
