import Link from 'next/link';
import { storePageScope } from '@/lib/store-scope';
import { CONVERSION_DATE, listStores, loadRooms, loadSheetItems } from '../../lib';
import { Page } from '@/components/shell/Page';
import { ACTION_LINK } from '@/components/action-link';
import { withFlash } from '@/lib/flash';
import { CountSheet } from './CountSheet';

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
 * T-390 S5 / WO-18: the printable count sheet, one compact two-column A4 pack per room (or one room).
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

  const [allRooms, items] = await Promise.all([
    loadRooms(actor.orgId, store.id),
    loadSheetItems(actor.orgId),
  ]);
  const chosen = allRooms.find((r) => r.id === sp.room);
  const rooms = chosen ? [chosen] : allRooms;
  const date = countDateText();

  return (
    <Page density="table">
      <div className="no-print">
        <Link data-screen-return href={`/opening-balances/stock-count?store=${store.id}`} className={`${ACTION_LINK} text-neutral-500 dark:text-neutral-400`}>
          Back to the count
        </Link>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
          Print this page (Ctrl+P) on A4 portrait. {items.length} active stocked items, two columns per page. Navigation is hidden on paper.
        </p>
      </div>

      {rooms.length === 0 ? (
        <p className="text-sm">This store has no stock rooms.</p>
      ) : (
        <CountSheet storeName={store.name} date={date} rooms={rooms} items={items} />
      )}
    </Page>
  );
}
