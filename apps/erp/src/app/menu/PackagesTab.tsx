/**
 * T-672 S2 - the Packages tab: one line per package. Price per head per menu hour edits in place, the kitchen is a select, on/off is a switch, and the
 * status says Ready, Off, or "Needs setup" with a hover list that links to each fix. Edit opens the whole package in one window.
 */
import Link from 'next/link';
import { Badge } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { EditPackageWindow } from './EditPackageWindow';
import { KitchenPick, PriceCell, RowSwitch } from './PackageControls';
import { problemCount, willSeeLines, type SetupProblem } from './setup-helpers';
import type { OnePageData, PackageRow } from './one-page-data';

const GRID = 'md:grid md:grid-cols-[minmax(11rem,1.6fr)_minmax(13rem,2fr)_7rem_9rem_8rem_9rem_5rem_9rem] md:items-center md:gap-x-3';

export function NeedsSetupHover({ problems }: { problems: readonly SetupProblem[] }) {
  const real = problems.filter((p) => !p.info);
  return (
    <span className="group relative inline-block">
      <button type="button" className="inline-flex min-h-11 items-center" aria-label={`Needs setup, ${real.length} to fix. Show the list.`}>
        <Badge tone="warning" label={`Needs setup · ${problemCount(problems)}`} />
      </button>
      <span role="tooltip" className="invisible absolute right-0 top-full z-20 w-72 rounded-[12px] border border-surface-border bg-surface p-3 text-left text-xs shadow-lg group-focus-within:visible group-hover:visible">
        <span className="block font-semibold text-ink">{`${real.length === 1 ? 'This is' : 'These are'} missing:`}</span>
        <ul className="mt-1 list-disc space-y-1 pl-4 text-ink">
          {real.map((p, i) => (
            <li key={`${p.code}-${i}`}>
              {p.words}{' '}
              <Link href={p.fixHref} className={NAV_LINK}>
                Fix
              </Link>
            </li>
          ))}
        </ul>
      </span>
    </span>
  );
}

function Status({ row }: { row: PackageRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <NeedsSetupHover problems={row.problems} />;
  return <Badge tone="success" label="Ready" />;
}

function priceLock(d: OnePageData): string | null {
  return d.canPrice ? null : 'You can see prices here but not change them.';
}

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
            <li key={p.itemId} id={`row-${p.itemId}`} className={`flex flex-col gap-2 py-2 text-sm ${GRID} ${p.on ? '' : 'text-muted'}`}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/menu/items/${p.itemId}`} className="inline-flex min-h-6 items-center font-semibold underline-offset-4 hover:underline">
                    {p.name}
                  </Link>
                  {p.isBundle && <Badge tone="info" label="Bundle" />}
                </div>
                <p className="truncate text-xs text-muted">{see.other ? `${see.headline} + ${see.other.replace('Other refills: ', '')}` : see.headline}</p>
              </div>
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                {p.slots.map((s, i) => (
                  <PriceCell key={s.daypartId ?? 'all'} storeId={data.storeId} variantId={p.variantId} slots={p.slots} slotIndex={i} lockedBecause={priceLock(data) ?? (p.isBundle ? 'A bundle is priced in Edit.' : p.on ? null : 'It is off here. Switch it on, or open Edit to price it.')} />
                ))}
                {p.isBundle && p.slots[0]?.bundleHeads != null && <span className="self-center text-xs text-muted">{`for up to ${p.slots[0].bundleHeads}`}</span>}
              </div>
              <span className="text-xs">{p.hoursText}</span>
              <KitchenPick storeId={data.storeId} itemId={p.itemId} stationId={p.stationId} stations={data.stations} lockedBecause={data.canKitchen ? null : 'You can see the kitchen station but not change it.'} />
              <span className="text-xs tabular-nums">{`${p.refillItemIds.length} ${p.refillItemIds.length === 1 ? 'refill' : 'refills'} · ${p.flavourIds.length} ${p.flavourIds.length === 1 ? 'flavour' : 'flavours'}`}</span>
              <span>
                <Status row={p} />
              </span>
              <RowSwitch storeId={data.storeId} name={p.name} variantId={p.variantId} on={p.on} slots={p.slots} lockedBecause={flipLock} />
              <div className="flex items-center gap-2">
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
                <details className="relative">
                  <summary className="inline-flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-full text-muted hover:text-ink" aria-label={`More for ${p.name}`}>
                    ⋯
                  </summary>
                  <div className="absolute right-0 z-20 mt-1 flex w-56 flex-col rounded-[12px] border border-surface-border bg-surface p-2 text-sm shadow-lg">
                    <Link href={`/menu/items/${p.itemId}`} className={NAV_LINK}>
                      Open the item page (retire, sizes)
                    </Link>
                    <Link href={`/menu/arrange`} className={NAV_LINK}>
                      Move up or down
                    </Link>
                    <Link href={`/menu/prices?store=${data.storeId}`} className={NAV_LINK}>
                      Prices at every store
                    </Link>
                  </div>
                </details>
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 && <p className="py-4 text-sm text-muted">No packages match.</p>}
    </div>
  );
}
