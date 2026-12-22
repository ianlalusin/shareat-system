/**
 * T-672 S3 + T-767 S2 - the Refills tab: MEAT REFILLS · 1 per order, then OTHER REFILLS · keep a quantity. One compact row per refill (two lines on a phone): name, flavours,
 * "in N packages", status, and three controls (board 5 = B, 3 at most): the On switch, Edit (the flavours this refill offers) and the kitchen station (red "Pick a station" when
 * missing). ⋯ holds "Other refill" (meat or other); the row shows it as plain text. Everything shared with Packages (row layout, switch, status badge) is the same component.
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, Gap, MenuRow, StatusBadge, RowActions, RowHead, RowNameLink, SignalTip, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { KitchenPick, RowSwitch } from './PackageControls';
import { EditRefillWindow, KindPick } from './RefillControls';
import { problemCount } from './setup-helpers';
import type { OnePageData, RefillRow } from './one-page-data';

const GRID = 'md:grid md:grid-cols-[minmax(7.5rem,1.6fr)_minmax(8.5rem,1.4fr)_9rem_6rem_6.5rem_7.5rem_6.5rem_5.5rem_2.75rem] md:items-center md:gap-x-2';

export const flavoursWords = (r: Pick<RefillRow, 'isSide' | 'flavourIds'>): string => (r.isSide ? 'No flavours' : r.flavourIds.length === 0 ? 'Plain' : `${r.flavourIds.length} ${r.flavourIds.length === 1 ? 'flavour' : 'flavours'}`);
export const packagesWords = (n: number): string => (n === 0 ? 'in no package' : `in ${n} ${n === 1 ? 'package' : 'packages'}`);

function Status({ row }: { row: RefillRow }) {
  if (row.status === 'off') return <Badge tone="closed" label="Off" />;
  if (row.status === 'needs_setup') return <StatusBadge lines={row.problems.filter((p) => !p.info)} />;
  return <Badge tone="success" label="Ready" />;
}

/** The row's controls, filtered to what this viewer may act on. "Other refill" (kind) is reached through ⋯ for menu managers. */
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
        <div className={`min-w-0 flex-1 basis-20 md:flex-none ${cell(2)}`}>
          <KitchenPick storeId={data.storeId} itemId={r.itemId} stationId={r.stationId} stations={data.stations} lockedBecause={null} />
        </div>
      ),
    });
  }
  return out;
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
                <p className="truncate text-xs text-muted md:hidden">{`${flavoursWords(r)} · ${packagesWords(r.packageCount)}`}</p>
              </div>
              <span className={`shrink-0 ${cell(6)}`}>
                <Status row={r} />
              </span>
            </RowHead>
            <RowActions
              controls={controls(data, r, openEdit === r.itemId)}
              moreOrder={9}
              more={
                data.canManage
                  ? {
                      name: r.name,
                      items: [{ key: 'kind', label: 'Other refill', value: r.isSide ? 'Yes' : 'No (meat)', node: <KindPick itemId={r.itemId} name={r.name} isSide={r.isSide} lockedBecause={null} /> }] satisfies SheetItem[],
                    }
                  : undefined
              }
            >
              {!data.canKitchen && <span className={`truncate text-xs max-md:hidden ${cell(2)}`}>{data.stations.find((x) => x.id === r.stationId)?.name ?? 'No station'}</span>}
              {!data.canPrice && <Gap n={7} />}
              {!data.canManage && <Gap n={8} />}
              <span className={`text-xs max-md:hidden ${cell(3)}`}>{r.isSide ? 'Yes' : 'No (meat)'}</span>
              <span className={`hidden text-xs tabular-nums md:inline ${cell(4)}`}>{flavoursWords(r)}</span>
              <span className={`hidden text-xs tabular-nums md:inline ${cell(5)}`}>{packagesWords(r.packageCount)}</span>
            </RowActions>
          </MenuRow>
        ))}
      </ul>
    </section>
  );
}

export function RefillsTab({ data, rows, openEdit }: { data: OnePageData; rows: RefillRow[]; openEdit: string | null }) {
  return (
    <div>
      <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
        <span>Refill</span>
        <span>Kitchen</span>
        <span>Other refill</span>
        <span>Flavours</span>
        <span>Packages</span>
        <span>Status</span>
        <span>{`On at ${data.storeName}`}</span>
        <span />
        <span />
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
