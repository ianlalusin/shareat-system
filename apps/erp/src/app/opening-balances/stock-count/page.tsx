import Link from 'next/link';
import { storePageScope } from '@/lib/store-scope';
import { unlockOpeningCountAction } from '../actions';
import { countedValueFor, loadCountLock, loadOpeningPosted, loadOtherRooms, loadRoomCountSheet, loadRooms } from '../lib';
import { Page } from '@/components/shell/Page';
import { ACTION_LINK } from '@/components/action-link';
import { PageDescription } from '@/components/shell/PageDescription';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { PrintLink } from '@/components/stock-count/PrintLink';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { Banner, FlashBanner, SectionTabs } from '@/components/ui';
import { OpeningCountList } from './OpeningCountList';

export const metadata = { title: 'Opening stock count — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  room?: string;
  error?: string;
}

export default async function CountPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-771 S1: the page shows the top-bar store, or says it cannot (stores = where this viewer holds the route's word).
  const scope = await storePageScope('/opening-balances/stock-count', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Opening stock count</h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
          There are no stores to count yet.
        </p>
      </Page>
    );
  }

  // T-390 DEF-630: one ROOM at a time. No `room` (or one that is not this store's) = the store's default room.
  const rooms = await loadRooms(actor.orgId, storeId);
  const room = rooms.find((r) => r.id === sp.room) ?? rooms.find((r) => r.isDefault) ?? rooms[0];
  if (!room) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Opening stock count</h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">This store has no stock room to count in yet.</p>
      </Page>
    );
  }
  const roomId = room.id;

  // Taken before the reads: a save that lands during them must not look older than this page.
  const readAt = Date.now();
  const [allRows, countedValue, others, opened, lock] = await Promise.all([
    loadRoomCountSheet(actor.orgId, storeId, roomId),
    countedValueFor(actor.orgId, storeId),
    loadOtherRooms(actor.orgId, storeId, roomId),
    loadOpeningPosted(actor.orgId),
    loadCountLock(actor.orgId, storeId),
  ]);
  const store = stores.find((s) => s.id === storeId)!;
  // T-591 B: once the books are open the page shows the counts and takes none. T-783: a locked count is shown in its boxes, read-only.
  const mode = opened.posted ? 'text' : lock ? 'locked' : 'edit';
  const roomHref = `/opening-balances/stock-count?store=${storeId}&room=${roomId}`;

  return (
    <Page density="table">
      <div>
        <Link data-screen-return
          href="/opening-balances"
          className={`${ACTION_LINK} text-neutral-500 dark:text-neutral-400`}
        >
          Back to opening balances
        </Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold">Opening stock count — {store.name}, {room.name}</h1>
          <PrintLink href={`/opening-balances/stock-count/sheet?store=${storeId}&room=${roomId}`} />
        </div>
        <PageDescription>
          A one-time count for the stores moving to this system on 1 January 2027: what is on the shelf, and what it cost.
          This becomes the opening inventory figure, so a guess here is a wrong number in every month that follows. A new
          store starts at zero and records stock through deliveries, transfers and its first normal stock count.
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      {opened.posted && (
        <Banner tone="info">
          <strong className="font-medium">
            The books were opened on {opened.entryDate ? formatBusinessDayLong(opened.entryDate) : 'an earlier date'}.
          </strong>{' '}
          These counts are read-only. A correction is now a reversal or an ordinary stock document.
        </Banner>
      )}

      {lock && !opened.posted && (
        <Banner tone="info">
          <p>
            <strong className="font-medium">Locked by {lock.byName}</strong> on{' '}
            {formatBusinessDateTime(lock.at, { dateStyle: 'long', timeStyle: 'short' })}. These counts are read-only.
          </p>
          <form action={unlockOpeningCountAction} className="mt-2">
            <input type="hidden" name="storeId" value={storeId} />
            <SubmitButton variant="secondary" icon={null}>
              Unlock
            </SubmitButton>
          </form>
        </Banner>
      )}

      {/* The store is the top bar's (T-711). Four stores, four counts: each is entered and shown on its own, and the Opening balances page shows every store's progress. */}

      {/* A count belongs to a ROOM. Each room is counted on its own. */}
      {rooms.length > 1 && (
        <SectionTabs
          label="Rooms"
          current={roomHref}
          items={rooms.map((r) => ({ href: `/opening-balances/stock-count?store=${storeId}&room=${r.id}`, label: r.name }))}
        />
      )}

      {/* AN ITEM SILENTLY ABSENT IS NOT AN ITEM COUNTED AS ZERO: a box stays blank until a number is typed, and Save all names the blanks it saves as 0. */}
      {mode === 'edit' && (
        <p className="text-sm text-muted">
          Type each number; it saves as you go. A blank box is not counted yet. If the shelf is empty, type <span className="font-mono">0</span>.
        </p>
      )}

      <OpeningCountList
        key={`${storeId}:${roomId}`}
        storeId={storeId}
        roomId={roomId}
        roomName={room.name}
        readAt={readAt}
        mode={mode}
        countedValue={countedValue}
        rows={allRows.map((r) => ({
          itemId: r.itemId,
          name: r.name,
          unit: r.baseUnit,
          values: [r.quantity ?? '', r.unitCost ?? ''],
          others: others.get(r.itemId),
          note:
            [
              r.costSource && r.costSource !== 'typed' ? r.costSource : null,
              r.countedBy && r.countedBy !== actor.personId ? `Counted by ${r.countedByName}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || null,
        }))}
      />
    </Page>
  );
}
