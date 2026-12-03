/**
 * T-672 S2 - the Packages tab: one line per package. Price per head per menu hour edits in place, the kitchen is a select, on/off is a switch, and the
 * status says Ready, Off, or "Needs setup" with a hover list that links to each fix. Edit opens the whole package in one window.
 */
import Link from 'next/link';
import { Badge, cell, MenuRow, NeedsSetupBadge, RowControls, RowHead } from '@/components/ui';
import { EditPackageWindow } from './EditPackageWindow';
import { KitchenPick, PriceCell, RowMore, RowSwitch } from './PackageControls';
import { hiddenLine, PAIR_WORDS, willSeeLines } from './setup-helpers';
import type { OnePageData, PackageRow } from './one-page-data';

const GRID = 'md:grid md:grid-cols-[minmax(7.5rem,1.4fr)_minmax(8.5rem,1.6fr)_4.5rem_7.5rem_6.5rem_7.5rem_5.5rem_6.5rem] md:items-center md:gap-x-2';

function Status({ row }: { row: PackageRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <NeedsSetupBadge lines={row.problems.filter((p) => !p.info)} />;
  return <Badge tone="success" label="Ready" />;
}

/** Why a price cannot be typed here, in words (null = it can). A dayparted store's prices are a super admin's: the domain refuses anyone else, so the cell says so up front. */
export function priceLock(d: OnePageData, p: PackageRow): string | null {
  if (!d.canPrice) return 'You can see prices here but not change them.';
  if (!p.mayFlip) return PAIR_WORDS;
  return null;
}

const countsWords = (p: PackageRow): string => `${p.refillItemIds.length} ${p.refillItemIds.length === 1 ? 'refill' : 'refills'} · ${p.flavourIds.length} ${p.flavourIds.length === 1 ? 'flavour' : 'flavours'}`;

export function PackagesTab({ data, rows, openEdit }: { data: OnePageData; rows: PackageRow[]; openEdit: string | null }) {
  return (
    <div>
      <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
        <span>Package</span>
        <span>Price per head</span>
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
                    <Link href={`/menu/items/${p.itemId}`} className="inline-flex min-h-11 items-center font-semibold underline-offset-4 hover:underline md:min-h-6">
                      {p.name}
                    </Link>
                    {p.isBundle && <Badge tone="info" label="Bundle" />}
                  </div>
                  <p className="truncate text-xs text-muted">{see.other ? `${see.headline} + ${see.other.replace('Other refills: ', '')}` : see.headline}</p>
                  <p className="truncate text-xs text-muted md:hidden">{`${p.hoursText} · ${countsWords(p)}`}</p>
                  {hiddenLine(data.storeName, p.hidden) && <p className="truncate text-xs text-muted">{hiddenLine(data.storeName, p.hidden)}</p>}
                </div>
                <span className={`shrink-0 ${cell(6)}`}>
                  <Status row={p} />
                </span>
              </RowHead>
              <RowControls>
                <div className={`flex flex-wrap items-start gap-x-3 gap-y-1 ${cell(2)}`}>
                  {p.slots.map((s, i) => (
                    <PriceCell key={s.daypartId ?? 'all'} storeId={data.storeId} variantId={p.variantId} slots={p.slots} slotIndex={i} lockedBecause={priceLock(data, p) ?? (p.isBundle ? 'A bundle is priced in Edit.' : p.on ? null : 'It is off here. Switch it on, or open Edit to price it.')} />
                  ))}
                  {p.isBundle && p.slots[0]?.bundleHeads != null && <span className="self-center text-xs text-muted">{`for up to ${p.slots[0].bundleHeads}`}</span>}
                </div>
                <span className={`hidden text-xs md:inline ${cell(3)}`}>{p.hoursText}</span>
                <div className={`min-w-0 flex-1 basis-20 md:flex-none ${cell(4)}`}>
                  <KitchenPick storeId={data.storeId} itemId={p.itemId} stationId={p.stationId} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} />
                </div>
                <span className={`hidden text-xs tabular-nums md:inline ${cell(5)}`}>{countsWords(p)}</span>
                <div className={`ml-auto md:ml-0 ${cell(7)}`}>
                  <RowSwitch storeId={data.storeId} name={p.name} variantId={p.variantId} on={p.on} slots={p.slots} lockedBecause={flipLock} />
                </div>
                <div className={`flex items-center gap-1 ${cell(8)}`}>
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
                    defaultOpen={openEdit === p.itemId}
                  />
                  <RowMore storeId={data.storeId} itemId={p.itemId} name={p.name} variantId={p.variantId} slots={p.slots} otherStores={data.otherStores} canPrice={data.canPrice} canManage={data.canManage} />
                </div>
              </RowControls>
            </MenuRow>
          );
        })}
      </ul>
      {rows.length === 0 && <p className="py-4 text-sm text-muted">No packages match.</p>}
    </div>
  );
}
