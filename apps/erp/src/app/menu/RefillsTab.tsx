/**
 * T-672 S3 + T-767 S2 - the Refills tab: MEAT REFILLS · 1 per order, then OTHER REFILLS · keep a quantity. One compact row per refill (two lines on a phone): name, flavours,
 * "in N packages", status, the inline "Other refill" switch (for menu managers; plain text otherwise), the On switch, Edit (the flavours this refill offers) and the kitchen station
 * (red "Pick a station" when missing). Everything shared with Packages (row layout, switch, status badge) is the same component.
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, Gap, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SignalTip, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { KitchenPick, RowSwitch } from './PackageControls';
import { EditRefillWindow, KindPick } from './RefillControls';
import { problemCount } from './setup-helpers';
import type { OnePageData, RefillRow } from './one-page-data';

/* The column tracks, and which columns a narrow list drops, are in globals.css (`menu-list-refills`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';

export const flavoursWords = (r: Pick<RefillRow, 'isSide' | 'flavourIds'>): string => (r.isSide ? 'No flavours' : r.flavourIds.length === 0 ? 'Plain' : `${r.flavourIds.length} ${r.flavourIds.length === 1 ? 'flavour' : 'flavours'}`);
export const packagesWords = (n: number): string => (n === 0 ? 'in no package' : `in ${n} ${n === 1 ? 'package' : 'packages'}`);

function Status({ row }: { row: RefillRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <StatusBadge lines={row.problems.filter((p) => !p.info)} />;
  return <Badge tone="success" label="Ready" />;
}

/** The row's controls, filtered to what this viewer may act on. "Other refill" (kind) renders inline in the Other refill column for menu managers. */
function controls(data: OnePageData, r: RefillRow, defaultOpen: boolean): RowControl[] {
  const out: RowControl[] = [];
  if (data.canPrice) {
    out.push({
      key: 'on',
      node: (
        <div className={cell(7)}>
          <RowSwitch storeId={data.storeId} name={r.name} variantId={r.variantId} on={r.on} slots={[]} free noKitchen={r.stationId === null} lockedBecause={null} />
        </div>
      ),
    });
  }
  if (data.canManage) {
    out.push({
      key: 'edit',
      node: (
        <div className={cell(8)}>
          <EditRefillWindow storeName={data.storeName} refill={r} flavourChoices={data.flavourChoices} canManage={data.canManage} defaultOpen={defaultOpen} />
        </div>
      ),
    });
  }
  if (data.canKitchen) {
    out.push({
      key: 'kitchen',
      phoneClass: 'flex-1',
      node: (
        <div data-col="kitchen" className={`min-w-0 flex-1 basis-20 md:flex-none ${cell(2)}`}>
          <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} />
        </div>
      ),
    });
  }
  return out;
}

/** The ⋯ list: what a narrow list drops from the row is here, to change if this viewer may, else to read. */
function moreItems(data: OnePageData, r: RefillRow): SheetItem[] {
  const items: SheetItem[] = [];
  if (data.canKitchen) {
    items.push({
      key: 'kitchen',
      node: (
        <div className="menu-narrow flex-col gap-2">
          <span className="text-xs text-muted">Kitchen station</span>
          <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} />
        </div>
      ),
    });
  } else items.push({ key: 'kitchen', label: 'Kitchen station', value: data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station', node: null });
  if (!data.canManage) items.push({ key: 'kind', label: 'Other refill', value: r.isSide ? 'Yes' : 'No (meat)', node: null });
  return items;
}

function Group({ title, rows, data, openEdit }: { title: string; rows: RefillRow[]; data: OnePageData; openEdit: string | null }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-0">
      <h2 className="border-b border-surface-border pb-1 pt-2 text-xs font-semibold uppercase text-muted">{title}</h2>
      <ul className="divide-y divide-surface-border">
        {rows.map((r) => (
          <MenuRow key={r.itemId} id={`row-${r.itemId}`} grid={GRID} muted={!r.on}>
            <RowHead>
              <div className={`min-w-0 ${cell(1)}`}>
                {data.canManage || data.canPrice ? (
                  <RowNameLink id={r.itemId} href={`/menu/items/${r.itemId}`}>
                    {r.name}
                  </RowNameLink>
                ) : (
                  <span className="inline-flex min-h-11 items-center font-semibold md:min-h-6">{r.name}</span>
                )}
                <p className="menu-sub truncate text-xs text-muted">{`${flavoursWords(r)} · ${packagesWords(r.packageCount)}`}</p>
              </div>
              <span className={`shrink-0 ${cell(6)}`}>
                <Status row={r} />
              </span>
            </RowHead>
            <RowActions
              controls={controls(data, r, openEdit === r.itemId)}
              moreOrder={9}
              more={{ name: r.name, items: moreItems(data, r) }}
            >
              {!data.canKitchen && <span data-col="kitchen" className={`truncate text-xs max-md:hidden ${cell(2)}`}>{data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station'}</span>}
              {!data.canPrice && <Gap n={7} />}
              {!data.canManage && <Gap n={8} />}
              {data.canManage ? (
                <div data-col="other" data-inline-kind className={`max-md:basis-full ${cell(3)}`}>
                  <KindPick itemId={r.itemId} name={r.name} isSide={r.isSide} lockedBecause={null} />
                </div>
              ) : (
                <span data-col="other" className={`text-xs max-md:hidden ${cell(3)}`}>{r.isSide ? 'Yes' : 'No (meat)'}</span>
              )}
              <span data-col="flavours" className={`hidden text-xs tabular-nums md:inline ${cell(4)}`}>{flavoursWords(r)}</span>
              <span data-col="packages" className={`hidden text-xs tabular-nums md:inline ${cell(5)}`}>{packagesWords(r.packageCount)}</span>
            </RowActions>
          </MenuRow>
        ))}
      </ul>
    </section>
  );
}

export function RefillsTab({ data, rows, openEdit }: { data: OnePageData; rows: RefillRow[]; openEdit: string | null }) {
  return (
    <div className="menu-list menu-list-refills">
      <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
        <span>Refill</span>
        <span data-col="kitchen">Kitchen</span>
        <span data-col="other">Other refill</span>
        <span data-col="flavours">Flavours</span>
        <span data-col="packages">Packages</span>
        <span>Status</span>
        <span>{`On at ${data.storeName}`}</span>
        <span />
        <span className="menu-narrow" />
      </div>
      <Group title="MEAT REFILLS · 1 per order" rows={rows.filter((r) => !r.isSide)} data={data} openEdit={openEdit} />
      <Group title="OTHER REFILLS · keep a quantity" rows={rows.filter((r) => r.isSide)} data={data} openEdit={openEdit} />
      {rows.length === 0 && <EmptyNote className="py-4">No refills match.</EmptyNote>}
      {rows.length > 0 && (
        <SignalTip kind="help" label="Refills">
          {`${rows.filter((r) => problemCount(r.problems) > 0 && r.on).length} need setup. Which refills a package allows is set in the package's Edit window. `}
          <Link href={`/menu/refill-rules?store=${data.storeId}`} className={NAV_LINK}>
            Refill rules
          </Link>
        </SignalTip>
      )}
    </div>
  );
}
