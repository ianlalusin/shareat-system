import Link from 'next/link';
import { storePageScope } from '@/lib/store-scope';
import { CONVERSION_DATE, countedItemIds, listStores, loadRooms, loadSheetItems } from '../../lib';
import { Page } from '@/components/shell/Page';
import { ACTION_LINK } from '@/components/action-link';
import { withFlash } from '@/lib/flash';
import { CountSheet } from '@/components/stock-count/CountSheet';
import { PrintButton } from '@/components/PrintButton';
import { SectionTabs } from '@/components/ui';

export const metadata = { title: 'Opening stock count sheet — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  room?: string;
}

/** The count date: the day before the conversion date, e.g. 31 December 2026. */
function countDateText(): string {
  const d = new Date(`${CONVERSION_DATE}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * T-390 S5 / WO-18: the printable count sheet, one compact two-column A4 pack for one room at a time.
 *
 * ⛔ A BLIND COUNT. The sheet lists every active stocked item (the same set as the count screen),
 * ordered by category then name, and leaves the quantity box empty. It reads no quantity from the
 * ledger, so it cannot tell the counter what he is "supposed" to find.
 */
export default async function CountSheetPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-771 S3: the top bar's store (`?store=` wins for one load); a store this viewer cannot count at is one sentence, never the first store.
  const scope = await storePageScope('/opening-balances/stock-count/sheet', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor } = scope;
  const store = (await listStores(actor.orgId)).find((s) => s.id === scope.storeId);
  if (!store) {
    return (
      <Page density="table" className="">
        <p className="text-sm">There are no stores to count yet.</p>
      </Page>
    );
  }

  const rooms = await loadRooms(actor.orgId, store.id);
  // Same choice as the count screen: the asked-for room of this store, else the default, else the first.
  const room = rooms.find((r) => r.id === sp.room) ?? rooms.find((r) => r.isDefault) ?? rooms[0];
  // The same list the count screen shows for this room, in the same order.
  const items = await loadSheetItems(actor.orgId, room ? await countedItemIds(actor.orgId, store.id, room.id) : undefined);
  const sheetHref = (roomId: string) => `/opening-balances/stock-count/sheet?store=${store.id}&room=${roomId}`;
  const date = countDateText();

  return (
    <Page density="table">
      <div className="no-print">
        <Link data-screen-return href={`/opening-balances/stock-count?store=${store.id}`} className={`${ACTION_LINK} text-neutral-500 dark:text-neutral-400`}>
          Back to the count
        </Link>
        {room && rooms.length > 1 && (
          <SectionTabs label="Rooms" current={sheetHref(room.id)} items={rooms.map((r) => ({ href: sheetHref(r.id), label: r.name }))} />
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-neutral-600 dark:text-neutral-400">{items.length} items. Prints on A4 portrait.</p>
          {room && <PrintButton />}
        </div>
      </div>

      {!room ? (
        <p className="text-sm">This store has no stock rooms.</p>
      ) : (
        <CountSheet storeName={store.name} date={date} packs={[{ room, items }]} />
      )}
    </Page>
  );
}
