/**
 * T-672 S4 - the Flavours tab: the ONE flavour list (T-653). One compact row per flavour: name, who uses it ("Used by 3 refills · 2 packages"), the price change at this
 * store (inline), status (Ready / Off / "Needs setup" when a package that is on here ticks a flavour that is off here), the on-at-this-store switch, and Rename (with Retire
 * inside the Rename modal). Managers drag rows to reorder. Which flavours a package or refill allows is ticked in its own Edit window; this tab is where a flavour exists and where a store offers it.
 * Read-only `Used by` stays in ⋯ for narrow screens only.
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, Gap, StatusBadge, RowActions, RowHead, SignalTip, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { AddFlavour, FlavourDeltaCell, FlavourSwitch, RenameFlavour, StartFlavourList } from './FlavourControls';
import { FlavourOrderList } from './FlavourOrderList';
import { deltaWords, flavourUsedWords } from './items-helpers';
import type { FlavourRow } from './items-data';
import type { OnePageData } from './one-page-data';

/* The column tracks, and which columns a narrow list drops, are in globals.css (`menu-list-flavours`). */
const GRID = 'menu-grid md:grid md:items-center md:gap-x-2';

function Status({ row, storeId }: { row: FlavourRow; storeId: string }) {
  if (row.setupWords) return <StatusBadge lines={[{ words: row.setupWords, fixHref: `/menu?store=${storeId}&tab=flavours` }]} />;
  if (!row.on) return <Badge tone="closed" label="Off" />;
  return <Badge tone="success" label="Ready" />;
}

function controls(data: OnePageData, f: FlavourRow): RowControl[] {
  const out: RowControl[] = [];
  if (data.canPrice) {
    out.push(
      {
        key: 'delta',
        node: (
          <div className={cell(3)}>
            <FlavourDeltaCell storeId={data.storeId} id={f.id} name={f.name} delta={f.priceDelta} on={f.on} lockedBecause={null} />
          </div>
        ),
      },
      {
        key: 'on',
        phoneClass: 'ml-auto',
        node: (
          <div className={`ml-auto md:ml-0 ${cell(5)}`}>
            <FlavourSwitch storeId={data.storeId} id={f.id} name={f.name} on={f.on} lockedBecause={null} />
          </div>
        ),
      },
    );
  }
  if (data.canManage) {
    out.push({
      key: 'rename',
      node: (
        <div className={cell(6)}>
          <RenameFlavour id={f.id} name={f.name} lockedBecause={null} canManage={data.canManage} />
        </div>
      ),
    });
  }
  return out;
}

export function FlavoursTab({ data, rows, hasAny }: { data: OnePageData; rows: FlavourRow[]; hasAny: boolean }) {
  if (data.flavourGroupId === null) {
    return (
      <section className="space-y-2 rounded-[14px] border border-surface-border px-2 py-2">
        <h2 className="text-base font-semibold">Start your flavour list</h2>
        <p className="text-sm">You have no flavour list yet. Start one, add your flavours, then switch each one on at the stores that offer it.</p>
        {data.canManage ? <StartFlavourList /> : <p className="text-sm text-muted">Only a menu manager can start it.</p>}
      </section>
    );
  }
  const groupId = data.flavourGroupId;
  return (
    <div className="space-y-2">
      {data.canManage && <AddFlavour disabledBecause={null} />}
      <div className="menu-list menu-list-flavours">
        <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
          <span data-col="name">Flavour</span>
          <span data-col="used">Used by</span>
          <span>Price change here</span>
          <span data-col="status">Status</span>
          <span>{`On at ${data.storeName}`}</span>
          <span />
          <span className="menu-narrow" />
        </div>
        <FlavourOrderList
          groupId={groupId}
          canManage={data.canManage}
          grid={GRID}
          items={rows.map((f) => ({
            id: f.id,
            muted: !f.on,
            node: (
              <>
                <RowHead>
                  <div data-col="name" className={`min-w-0 ${cell(1)}`}>
                    <p className="font-semibold">{f.name}</p>
                    <p className="menu-sub truncate text-xs text-muted md:hidden">{`${flavourUsedWords(f.refills, f.packages)} · ${deltaWords(f.priceDelta)}`}</p>
                  </div>
                  <span data-col="status" className={`shrink-0 ${cell(4)}`}>
                    <Status row={f} storeId={data.storeId} />
                  </span>
                </RowHead>
                <RowActions
                  controls={controls(data, f)}
                  moreOrder={7}
                  more={{
                    name: f.name,
                    items: [{ key: 'used', label: 'Used by', value: flavourUsedWords(f.refills, f.packages), node: null }] satisfies SheetItem[],
                  }}
                >
                  <span data-col="used" className={`hidden text-xs md:inline ${cell(2)}`}>{flavourUsedWords(f.refills, f.packages)}</span>
                  {!data.canPrice && <span className={`hidden text-xs md:inline ${cell(3)}`}>{deltaWords(f.priceDelta)}</span>}
                  {!data.canPrice && <Gap n={5} />}
                  {!data.canManage && <Gap n={6} />}
                </RowActions>
              </>
            ),
          }))}
        />
        {rows.length === 0 && <EmptyNote className="py-4">{hasAny ? 'No flavours match.' : 'No flavours yet. Add the first one above.'}</EmptyNote>}
      </div>
      <SignalTip kind="help" label="Flavours">
        Which flavours a package or a refill allows is ticked in its own Edit window. The list is the same at every store; only "On" and the price change are per store.{' '}
        <Link href="/menu/flavours" className={NAV_LINK}>
          Retire a flavour, or merge old flavour groups
        </Link>
        .
      </SignalTip>
    </div>
  );
}
