/**
 * T-672 S4 - the Flavours tab: the ONE flavour list (T-653). One compact row per flavour: name, who uses it ("Used by 3 refills · 2 packages"), the price change at this
 * store (inline), status (Ready / Off / "Needs setup" when a package that is on here ticks a flavour that is off here), the on-at-this-store switch, Rename, and a ⋯ with
 * Move up / Move down / Retire. Which flavours a package or refill allows is ticked in its own Edit window; this tab is where a flavour exists and where a store offers it.
 */
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { Badge, cell, MenuRow, StatusBadge, RowActions, RowHead, type RowControl, type SheetItem, EmptyNote } from '@/components/ui';
import { AddFlavour, FlavourDeltaCell, FlavourMore, FlavourSwitch, RenameFlavour, StartFlavourList } from './FlavourControls';
import { deltaWords, flavourUsedWords } from './items-helpers';
import type { FlavourRow } from './items-data';
import type { OnePageData } from './one-page-data';

const GRID = 'md:grid md:grid-cols-[minmax(7rem,1.4fr)_minmax(9rem,1.6fr)_7.5rem_6.5rem_5rem_6rem_2.75rem] md:items-center md:gap-x-2';

function Status({ row, storeId }: { row: FlavourRow; storeId: string }) {
  if (row.setupWords) return <StatusBadge lines={[{ words: row.setupWords, fixHref: `/menu?store=${storeId}&tab=flavours` }]} />;
  if (!row.on) return <Badge tone="closed" label="Off" />;
  return <Badge tone="success" label="Ready" />;
}

function controls(data: OnePageData, f: FlavourRow): RowControl[] {
  const priceLock = data.canPrice ? null : 'You can see prices here but not change them.';
  return [
    {
      key: 'delta',
      node: (
        <div className={cell(3)}>
          <FlavourDeltaCell storeId={data.storeId} id={f.id} name={f.name} delta={f.priceDelta} on={f.on} lockedBecause={priceLock} />
        </div>
      ),
    },
    {
      key: 'on',
      phoneClass: 'ml-auto',
      node: (
        <div className={`ml-auto md:ml-0 ${cell(5)}`}>
          <FlavourSwitch storeId={data.storeId} id={f.id} name={f.name} on={f.on} lockedBecause={priceLock} />
        </div>
      ),
    },
    {
      key: 'rename',
      node: (
        <div className={cell(6)}>
          <RenameFlavour id={f.id} name={f.name} lockedBecause={data.canManage ? null : 'Only a menu manager can rename flavours.'} />
        </div>
      ),
    },
  ];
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
      <AddFlavour disabledBecause={data.canManage ? null : 'Only a menu manager can add flavours.'} />
      <div>
        <div role="row" className={`hidden border-b border-surface-border pb-1 text-xs font-semibold text-muted ${GRID}`}>
          <span>Flavour</span>
          <span>Used by</span>
          <span>Price change here</span>
          <span>Status</span>
          <span>{`On at ${data.storeName}`}</span>
          <span />
          <span />
        </div>
        <ul className="divide-y divide-surface-border">
          {rows.map((f) => (
            <MenuRow key={f.id} id={`row-${f.id}`} grid={GRID} muted={!f.on}>
              <RowHead>
                <div className={`min-w-0 ${cell(1)}`}>
                  <p className="font-semibold">{f.name}</p>
                  <p className="truncate text-xs text-muted md:hidden">{`${flavourUsedWords(f.refills, f.packages)} · ${deltaWords(f.priceDelta)}`}</p>
                </div>
                <span className={`shrink-0 ${cell(4)}`}>
                  <Status row={f} storeId={data.storeId} />
                </span>
              </RowHead>
              <RowActions
                controls={controls(data, f)}
                more={{
                  name: f.name,
                  items: [{ key: 'more', node: <FlavourMore groupId={groupId} id={f.id} name={f.name} canManage={data.canManage} /> }] satisfies SheetItem[],
                }}
              >
                <span className={`hidden text-xs md:inline ${cell(2)}`}>{flavourUsedWords(f.refills, f.packages)}</span>
                <span className={`hidden md:inline-flex ${cell(7)}`}>
                  <details className="relative">
                    <summary className="inline-flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-full text-muted hover:text-ink" aria-label={`More for ${f.name}`}>
                      ⋯
                    </summary>
                    <div className="absolute right-0 z-20 mt-1 w-56 rounded-[12px] border border-surface-border bg-surface p-2 text-sm shadow-lg">
                      <FlavourMore groupId={groupId} id={f.id} name={f.name} canManage={data.canManage} />
                    </div>
                  </details>
                </span>
              </RowActions>
            </MenuRow>
          ))}
        </ul>
        {rows.length === 0 && <EmptyNote className="py-4">{hasAny ? 'No flavours match.' : 'No flavours yet. Add the first one above.'}</EmptyNote>}
      </div>
      <p className="text-xs text-muted">
        Which flavours a package or a refill allows is ticked in its own Edit window. The list is the same at every store; only "On" and the price change are per store.{' '}
        <Link href="/menu/flavours" className={NAV_LINK}>
          Retire a flavour, or merge old flavour groups
        </Link>
        .
      </p>
    </div>
  );
}
