import Link from 'next/link';
import { notFound } from 'next/navigation';
import { COUNT_TIME_WARNING_MS, compareQuantity, formatCountTimeLeft, quantity, wasCancelledByTimeLimit, ZERO_QUANTITY } from '@shareat/domain';
import { getCountSessionDetail, type SheetLine } from '../lib';
import { cancelCountAction } from '../actions';
import { requirePageAccess } from '../../../../lib/page-access';
import { recordInScope } from '../../../../lib/store-scope';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { Banner, FlashBanner, EmptyNote, SectionTabs } from '@/components/ui';
import { PageDescription } from '@/components/shell/PageDescription';
import { PrintLink } from '@/components/stock-count/PrintLink';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';
import { actionsAllowed } from '@/lib/action-access';
import { EverydayCountList } from './EverydayCountList';

export const metadata = { title: 'Count sheet — Shareat System' };
export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<string, string> = {
  open: 'Open — no lines counted yet',
  counting: 'Counting',
  reviewing: 'Reviewing',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

function when(d: Date | null): string {
  return d ? formatBusinessDateTime(new Date(d), { dateStyle: 'long', timeStyle: 'short' }) : '—';
}

/** One line of a finished count: what was typed, what the books said at commit, and the difference. */
function ResultRow({ line }: { line: SheetLine }) {
  // T-371 C4: the variance's sign in scaled bigint on the minted (14,3) value, never `Number(...) < 0`.
  const varianceSign = line.variance !== null ? compareQuantity(quantity(line.variance), ZERO_QUANTITY) : 0;
  return (
    <tr className="border-b border-neutral-200 align-top dark:border-neutral-800">
      <td className="py-2 pr-4">
        <div className="font-medium">{line.itemName}</div>
        <div className="font-mono text-xs text-neutral-500">{line.itemCode}</div>
      </td>
      <td className="py-2 pr-4">{line.locationName}</td>
      <td className="py-2 pr-4 tabular-nums">{line.countedQuantity !== null ? `${line.countedQuantity} ${line.baseUnit}` : '—'}</td>
      <td className="py-2 pr-4 tabular-nums">{line.expectedQuantity ?? '—'}</td>
      <td className="py-2 pr-4 tabular-nums">
        {line.variance !== null ? (
          <span className={varianceSign === -1 ? 'text-danger' : varianceSign === 1 ? 'text-success' : ''}>
            {line.variance}
          </span>
        ) : (
          '—'
        )}
      </td>
      <td className="py-2 font-mono text-xs text-neutral-500">{line.movementId ?? '—'}</td>
    </tr>
  );
}

export default async function CountSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string; room?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/inventory/counts/${id}`);
  if (refusal) return refusal;
  // Taken before the reads: a save that lands during them must not look older than this page.
  const readAt = Date.now();
  const detail = await getCountSessionDetail(actor.orgId, id);
  if (!detail || !(await recordInScope(actor, `/inventory/counts/${id}`, detail.storeId))) notFound();

  const may = await actionsAllowed(
    actor,
    [
      'inventory/counts/actions.ts:saveCountBoxAction',
      'inventory/counts/actions.ts:previewCountSaveAction',
      'inventory/counts/actions.ts:saveAllCountAction',
      'inventory/counts/actions.ts:cancelCountAction',
    ],
    detail.storeId,
  );
  // `detail.expired` is the database's answer (past its limit, not yet swept); a swept one reads the same.
  const timedOut = detail.expired || wasCancelledByTimeLimit(detail);
  const expired = detail.expired;
  const timeLeft = formatCountTimeLeft(detail.expiresAt);
  const msLeft = detail.expiresAt ? new Date(detail.expiresAt).getTime() - Date.now() : null;
  const lowOnTime = !timedOut && msLeft !== null && msLeft < COUNT_TIME_WARNING_MS;
  const inProgress = !expired && (detail.status === 'open' || detail.status === 'counting' || detail.status === 'reviewing');
  const editable = inProgress && may['inventory/counts/actions.ts:saveCountBoxAction'];
  const canCancel = detail.status !== 'closed' && detail.status !== 'cancelled' && may['inventory/counts/actions.ts:cancelCountAction'];
  const results = [...detail.sheet, ...detail.extras];
  const room = detail.rooms.find((r) => r.id === sp.room) ?? detail.rooms[0];
  const roomHref = (roomId: string) => `/inventory/counts/${detail.id}?room=${roomId}`;

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <Link data-screen-return href={`/inventory/counts?store=${detail.storeId}`} className={NAV_LINK}>
          Physical counts
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold">
            {detail.storeName} — {detail.locations.map((l) => l.name).join(', ')}
          </h1>
          {inProgress && <PrintLink href={`/inventory/counts/${detail.id}/sheet`} />}
        </div>
        <PageDescription className="mt-1">
          Counted on {formatBusinessDayLong(detail.countedOn)} · <strong>{timedOut ? 'Cancelled (time limit)' : (STATUS_LABEL[detail.status] ?? detail.status)}</strong>
          {detail.note && <> · {detail.note}</>}
        </PageDescription>
        {editable && (
          <p className="mt-1 text-xs text-warning-ink">
            Frozen. No other stock changes can be made in {detail.locations.map((l) => l.name).join(', ')} until
            this count is saved or cancelled.
            {detail.expiresAt && timeLeft && !lowOnTime ? <> · <strong>{timeLeft}</strong>, cancelled automatically at {when(detail.expiresAt)}.</> : null}
          </p>
        )}
        {editable && lowOnTime && detail.expiresAt && (
          <Banner tone="warning" className="mt-2">
            {timeLeft}. This count is cancelled automatically at {when(detail.expiresAt)} unless it is saved.
          </Banner>
        )}
        {timedOut && (
          <p className="mt-2 text-xs text-danger">
            This count ran past its time limit{detail.expiresAt ? ` (${when(detail.expiresAt)})` : ''} and was cancelled. The room is free. Start a new count.
          </p>
        )}
      </div>

      <FlashBanner flash={sp} />

      {inProgress && room ? (
        <section>
          {detail.rooms.length > 1 && (
            <SectionTabs label="Rooms" current={roomHref(room.id)} items={detail.rooms.map((r) => ({ href: roomHref(r.id), label: r.name }))} />
          )}
          <p className="my-2 text-xs text-neutral-500 dark:text-neutral-400">
            The books quantity is shown under each item, so you count with it in view. Each number saves as you go.
          </p>
          <EverydayCountList
            key={`${detail.id}:${room.id}`}
            sessionId={detail.id}
            roomId={room.id}
            roomName={room.name}
            readAt={readAt}
            editable={editable}
            maySaveAll={may['inventory/counts/actions.ts:previewCountSaveAction'] && may['inventory/counts/actions.ts:saveAllCountAction']}
            rows={room.items.map((i) => ({
              itemId: i.id,
              name: i.name,
              unit: i.baseUnit,
              values: [i.counted ?? ''],
              books: i.books,
              note: i.countedBy && i.countedBy !== actor.personId ? `Counted by ${i.countedByName}` : null,
            }))}
          />
        </section>
      ) : (
        <section className="relative overflow-x-auto">
          <h2 className="font-medium">Count sheet</h2>
          {results.length === 0 ? (
            <EmptyNote className="mt-2">This room currently holds no tracked stock.</EmptyNote>
          ) : (
            <div className="relative min-w-0 overflow-x-auto">
              <table className="mt-4 w-full min-w-[640px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-neutral-300 text-left dark:border-neutral-700">
                    <th className="py-2 pr-2 font-medium">Item</th>
                    <th className="py-2 pr-2 font-medium">Room</th>
                    <th className="py-2 pr-2 font-medium">Counted</th>
                    <th className="py-2 pr-2 font-medium">Expected at commit</th>
                    <th className="py-2 pr-2 font-medium">Variance</th>
                    <th className="py-2 font-medium">Movement</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((line) => (
                    <ResultRow key={`${line.itemId}:${line.locationId}`} line={line} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {canCancel && (
        <section className="flex flex-wrap items-center justify-end gap-4">
          <form action={cancelCountAction}>
            <input type="hidden" name="sessionId" value={detail.id} />
            <SubmitButton variant="danger" icon={null}>
              Cancel count
            </SubmitButton>
          </form>
        </section>
      )}

      {(detail.status === 'closed' || detail.status === 'cancelled') && (
        <dl className="grid gap-x-4 gap-y-1 text-xs text-neutral-600 sm:grid-cols-2 dark:text-neutral-400">
          <dt className="text-neutral-500 dark:text-neutral-400">Opened by</dt>
          <dd>
            {detail.openedByName} · {when(detail.openedAt)}
          </dd>
          <dt className="text-neutral-500 dark:text-neutral-400">{detail.status === 'closed' ? 'Committed' : 'Cancelled'}</dt>
          <dd>
            {detail.closedByName} · {when(detail.closedAt)}
          </dd>
          {detail.journalEntryId && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Journal entry</dt>
              <dd className="font-mono">{detail.journalEntryId}</dd>
            </>
          )}
        </dl>
      )}

      {detail.status === 'closed' && (
        <p className="text-sm">
          <Link href={`/inventory?store=${detail.storeId}`} className="underline underline-offset-4">
            See stock on hand
          </Link>
        </p>
      )}
    </Page>
  );
}
