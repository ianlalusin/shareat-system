/**
 * T-672 S2 + T-767 S2 - the Packages tab: one line per package. EVERY control on a row counts toward Ian's 3 (board 5 = B): a row shows the On switch and Edit; Edit opens the
 * whole package in one window and holds the price per head. ⋯ holds Online price, Kitchen station, and the rarer actions (copy price, move, retire). Price, Online price,
 * Kitchen and Hours are read-only text in the row. The status says Ready, Off, or "Needs setup" with a hover list that links to each fix.
 */
import { Badge, cell, Gap, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { EditPackageWindow } from './EditPackageWindow';
import { KitchenPick, MoreActions, RowSwitch } from './PackageControls';
import { OnlinePriceCell } from './ItemControls';
import { hiddenLine, PAIR_WORDS, willSeeLines } from './setup-helpers';
import type { OnePageData, PackageRow } from './one-page-data';

/* The column tracks, and which columns a narrow list drops, are in globals.css (`menu-list-packages`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';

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

const peso = (v: string): string => `₱${v.replace(/\.00$/, '')}`;

/** The price per head as plain words: "₱320", or "Lunch ₱320 · Dinner ₱340" per menu hour, plus "for up to N" on a bundle; a dash when none is set. */
function priceText(p: PackageRow): string {
  const parts = p.slots.map((s) => (s.amount === null ? null : `${s.daypartName ? `${s.daypartName} ` : ''}${peso(s.amount)}${s.bundleHeads != null ? ` for up to ${s.bundleHeads}` : ''}`));
  const set = parts.filter((x): x is string => x !== null);
  return set.length === 0 ? '—' : set.join(' · ');
}

/** The row's controls, filtered to what this viewer may act on. */
function controls(data: OnePageData, p: PackageRow, flipLock: string | null, defaultOpen: boolean): RowControl[] {
  const out: RowControl[] = [];
  if (data.canPrice) {
    out.push({
      key: 'on',
      node: (
        <div className={cell(8)}>
          <RowSwitch storeId={data.storeId} name={p.name} variantId={p.variantId} on={p.on} slots={p.slots} lockedBecause={flipLock} noKitchen={p.stationId === null} />
        </div>
      ),
    });
  }
  if (data.canManage || data.canPrice || data.canKitchen) {
    out.push({
      key: 'edit',
      node: (
        <div className={cell(9)}>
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
        </div>
      ),
    });
  }
  return out;
}

export function PackagesTab({ data, rows, openEdit }: { data: OnePageData; rows: PackageRow[]; openEdit: string | null }) {
  return (
    <div className="menu-list menu-list-packages">
      <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
        <span>Package</span>
        <span data-col="price">Price per head</span>
        <span data-col="online">Online price</span>
        <span data-col="hours">Hours</span>
        <span data-col="kitchen">Kitchen</span>
        <span data-col="counts">Refills · flavours</span>
        <span>Status</span>
        <span>{`On at ${data.storeName}`}</span>
        <span />
        <span />
      </div>
      <ul className="divide-y divide-surface-border">
        {rows.map((p) => {
          const see = willSeeLines(p.willSee);
          const flipLock = p.mayFlip ? null : data.canPrice ? 'This store prices by menu hours, so only a super admin can switch a package on or off.' : 'You can see this but not change it.';
          const more: SheetItem[] = [];
          const online = `${p.online.text}${p.online.amount ? ` · ${peso(p.online.amount)}` : ''}`;
          const read = (key: string, label: string, value: string): void => void more.push({ key, label, value, node: null });
          read('hours', 'Hours', p.hoursText);
          if (!data.canPrice) read('online', 'Online price', online);
          if (!data.canKitchen) read('kitchen', 'Kitchen station', data.stations.find((x) => x.id === p.stationId)?.name ?? 'No station');
          if (data.canPrice) {
            more.push({ key: 'online', label: 'Online price', value: online, node: <OnlinePriceCell storeId={data.storeId} name={p.name} variantIds={p.variantIds} view={p.online} storePrice={p.slots[0]?.amount ?? null} lockedBecause={priceLock(data, p)} /> });
          }
          if (data.canKitchen) {
            more.push({ key: 'kitchen', label: 'Kitchen station', value: data.stations.find((x) => x.id === p.stationId)?.name ?? 'Pick a station', node: <KitchenPick storeId={data.storeId} itemId={p.itemId} stationId={p.stationId} stations={data.stations} lockedBecause={null} /> });
          }
          if (data.canPrice || data.canManage) {
            more.push({ key: 'more', node: <div className="flex flex-col"><MoreActions storeId={data.storeId} itemId={p.itemId} name={p.name} variantId={p.variantId} slots={p.slots} otherStores={data.otherStores} canPrice={data.canPrice} canManage={data.canManage} /></div> });
          }
          return (
            <MenuRow key={p.itemId} id={`row-${p.itemId}`} grid={GRID} muted={!p.on}>
              <RowHead>
                <div className={`min-w-0 ${cell(1)}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    {data.canManage || data.canPrice ? (
                      <RowNameLink id={p.itemId} href={`/menu/items/${p.itemId}`}>
                        {p.name}
                      </RowNameLink>
                    ) : (
                      <span className="inline-flex min-h-11 items-center font-semibold md:min-h-6">{p.name}</span>
                    )}
                    {p.isBundle && <Badge tone="info" label="Bundle" />}
                  </div>
                  <p className="truncate text-xs text-muted">{see.other ? `${see.headline} + ${see.other.replace('Other refills: ', '')}` : see.headline}</p>
                  <p className="menu-sub truncate text-xs text-muted md:hidden">{`${priceText(p)} · ${p.hoursText} · ${countsWords(p)}`}</p>
                  {hiddenLine(data.storeName, p.hidden) && <p className="truncate text-xs text-muted">{hiddenLine(data.storeName, p.hidden)}</p>}
                </div>
                <span className={`shrink-0 ${cell(7)}`}>
                  <Status row={p} />
                </span>
              </RowHead>
              <RowActions
                controls={controls(data, p, flipLock, openEdit === p.itemId)}
                moreOrder={10}
                more={more.length > 0 ? { name: p.name, items: more } : undefined}
              >
                <span data-col="price" className={`text-xs tabular-nums max-md:hidden ${cell(2)}`}>{priceText(p)}</span>
                <span data-col="online" className={`min-w-0 text-xs max-md:hidden ${cell(3)}`}>
                  <span className="block truncate">{p.online.text}</span>
                  {p.online.amount !== null && <span className="font-semibold tabular-nums">{peso(p.online.amount)}</span>}
                </span>
                <span data-col="hours" className={`text-xs max-md:hidden ${cell(4)}`}>{p.hoursText}</span>
                <span data-col="kitchen" className={`truncate text-xs max-md:hidden ${cell(5)}`}>{data.stations.find((x) => x.id === p.stationId)?.name ?? 'No station'}</span>
                <span data-col="counts" className={`text-xs tabular-nums max-md:hidden ${cell(6)}`}>{countsWords(p)}</span>
                {!data.canPrice && <Gap n={8} />}
                {!(data.canManage || data.canPrice || data.canKitchen) && <Gap n={9} />}
              </RowActions>
            </MenuRow>
          );
        })}
      </ul>
      {rows.length === 0 && <EmptyNote className="py-4">No packages match.</EmptyNote>}
    </div>
  );
}
