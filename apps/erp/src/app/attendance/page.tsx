import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import Link from 'next/link';
import { storePageScope } from '../../lib/store-scope';
import { canActOnStaffRoute } from '../../lib/staff-page-visibility';
import {
  REVIEW_REASON_TEXT,
  asHours,
  hoursFirstFacts,
  defaultRange,
  loadLeaveGrid,
  loadFaceReview,
  loadQueue,
  loadRoster,
} from './lib';
import { FaceReviewSection } from './FaceReviewSection';
import type { QueuedDay, ReviewDayRow } from './lib';
import type { LeaveRow } from '@shareat/domain';
import { NAV_LINK } from '@/components/action-link';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { PageTitle } from '@/components/shell/PageTitle';
import { Badge, Banner, Button, FlashBanner, Input, LinkRow, NumTd, RowLink, Table, Td, Th, EmptyNote, EmptyState } from '@/components/ui';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Attendance review — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  from?: string;
  to?: string;
  ok?: string;
  error?: string;
}

/*
  ⭐ **THIS SCREEN IS THE FIX FOR DEF-113 — and it was promised four times under a number that no
  longer means it.**

  T-154, T-156, T-157 and T-158 all name "T-166" as the review screen. The inventory lane shipped
  T-166 as *Deliveries and receiving*. The screen was not descoped — it was overwritten, and the
  consequence went unnoticed for a month: `recordAdjustment` shipped with six adjustment kinds,
  fully tested, and NO CALLER outside tests.

  What that cost, all of it live until today:
    · overtime could never be approved, so `pendingOtMinutes` could never become money
    · a `needs_review` day could never be resolved — and `payableDays` excludes it while
      `resolveStatus` refuses to promote it, so NOTHING would ever pay that day
    · no day could be verified or voided (DEF-115, found building this)
    · `/payroll` told managers to "approve it on the attendance day", and there was no such page

  ⚠️ THE QUEUE SITS ABOVE THE ROSTER, deliberately — the same reasoning as `/attendance/lane`.
  A manager who only ever sees every day cannot tell which ones are waiting on them, and "waiting
  on a human" is the entire question this screen exists to answer.
*/
export default async function AttendanceReviewPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-617: the route gate (manage_attendance), then only the stores where it is held; a store outside that list is one sentence, never a fallback.
  const scope = await storePageScope('/attendance', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  if (!storeId) {
    return (
      <Page density="table" className="space-y-4">
        <h1 className="text-2xl font-semibold">Attendance review</h1>
        <PageDescription>No store is set up yet.</PageDescription>
      </Page>
    );
  }

  const today = toBusinessDate();
  const fallback = await defaultRange(actor.orgId, storeId, today);
  const from = sp.from || fallback.from;
  const to = sp.to || fallback.to;

  // Settings > Staff pages: when Leave is off for this viewer, leave is not loaded or drawn here at all (pay math still reads it elsewhere; it is not a page).
  const showLeave = await canActOnStaffRoute(actor, '/attendance/leave');
  const [queued, roster, leave, faceReview] = await Promise.all([
    loadQueue(actor.orgId, actor, { storeId, from, to }),
    loadRoster(actor.orgId, actor, { storeId, from, to }),
    showLeave ? loadLeaveGrid(actor.orgId, actor, { storeId, from, to }) : Promise.resolve([] as LeaveRow[]),
    loadFaceReview(actor.orgId, actor, { storeId }),
  ]);

  return (
    <Page density="table">
      <div>
        <PageTitle note={<>
          The days waiting for a decision, and every day in the period. A correction is shown next
          to the original punches and never replaces them.
        </>}>
          Attendance review
        </PageTitle>
      </div>

      <FlashBanner flash={sp} />

      {fallback.noPolicy && !sp.from && !sp.to && (
        <Banner tone="warning">
          This store has no attendance policy yet, so the screen shows today only. Set one up in{' '}
          <Link href="/settings/attendance" className={NAV_LINK}>
            attendance settings
          </Link>{' '}
          to see the whole payroll period.
        </Banner>
      )}

      <form method="get" className="flex flex-wrap items-end gap-4">
        <input type="hidden" name="store" value={storeId} />
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
          From
          <Input name="from" type="date" defaultValue={from} className="w-full" />
        </label>
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
          To
          <Input name="to" type="date" defaultValue={to} className="w-full" />
        </label>
        <Button type="submit" variant="primary" icon={null}>
          Show
        </Button>
      </form>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">
          Waiting on you{' '}
          <span className="text-sm font-normal text-neutral-500">({queued.length})</span>
        </h2>

        {queued.length === 0 ? (
          <EmptyState size="sm" illustration="calendar" title="Nothing is waiting on a decision in this period." />
        ) : (
          <ul className="space-y-2">
            {queued.map((d) => (
              <QueueRow key={d.id} day={d} />
            ))}
          </ul>
        )}
      </section>

      <FaceReviewSection items={faceReview} storeId={storeId} />

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">
          Every day in the period{' '}
          <span className="text-sm font-normal text-neutral-500">({roster.length})</span>
        </h2>
        {roster.length === 0 ? (
          <EmptyState size="sm" illustration="calendar" title="No attendance days in this range." />
        ) : (
          <Table dense label="Attendance days" card={{ title: 'Person', subtitle: 'Day', keys: ['Status', 'Paid'] }}>
            <thead>
              <tr>
                <Th>Day</Th>
                <Th>Person</Th>
                <Th numeric>Paid</Th>
                <Th>Shift</Th>
                <Th numeric>Overtime</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {roster.map((d) => (
                <RosterRow key={d.id} day={d} />
              ))}
            </tbody>
          </Table>
        )}
      </section>

      {showLeave && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">
            Leave in the period <span className="text-sm font-normal text-neutral-500">({leave.length})</span>
          </h2>
          {leave.length === 0 ? (
            <EmptyNote>
              No leave in this range. Ask for or decide leave on{' '}
              <a href="/attendance/leave" className={NAV_LINK}>
                the leave page
              </a>
              .
            </EmptyNote>
          ) : (
            <Table label="Leave in the period" card={{ title: 'Person', subtitle: 'Day', keys: ['Pay'] }}>
              <thead>
                <tr>
                  <Th>Day</Th>
                  <Th>Person</Th>
                  <Th>Kind</Th>
                  <Th>Pay</Th>
                </tr>
              </thead>
              <tbody>
                {leave.map((l) => (
                  <LeaveGridRow key={`${l.requestId}:${l.date}`} row={l} />
                ))}
              </tbody>
            </Table>
          )}
        </section>
      )}
    </Page>
  );
}

/** One leave date. Paid / Unpaid is the badge; a clash flag means punches also exist on that date (the date would be paid twice). */
function LeaveGridRow({ row }: { row: LeaveRow }) {
  return (
    <tr>
      <Td className="tabular-nums">{formatBusinessDayLong(row.date)}</Td>
      <Td>{row.personName}</Td>
      <Td>
        {row.leaveType.replace(/_/g, ' ')}
        {row.kind === 'rest_day' ? ' · rest day' : ''}
        {row.status === 'pending' ? ' · pending' : ''}
      </Td>
      <Td>
        {row.kind === 'rest_day' ? (
          <Badge tone="closed" label="Rest day" />
        ) : row.paid ? (
          <Badge tone="success" label="Paid" />
        ) : (
          <Badge tone="closed" label="Unpaid" />
        )}
        {row.clash && <Badge tone="warning" label="Clash: punches that day" className="ml-2" />}
      </Td>
    </tr>
  );
}

/** ⚠️ Every row says WHY it is here. A queue you cannot interpret is `needs_review` all over again. */
function QueueRow({ day }: { day: QueuedDay }) {
  return (
    <li className="rounded border border-warning p-4">
      <Link href={`/attendance/${day.id}`} className="block space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium">
            {day.personName} · {formatBusinessDayLong(day.shiftDay)}
          </span>
          <span className="text-xs text-neutral-500">
            {asHours(day.computedMinutes)} paid
            {day.pendingOtMinutes > 0 ? ` · ${asHours(day.pendingOtMinutes)} overtime` : ''}
          </span>
        </div>
        {day.reasons.map((r) => (
          <p key={r} className="text-xs text-warning-ink">
            {REVIEW_REASON_TEXT[r]}
          </p>
        ))}
      </Link>
    </li>
  );
}

function RosterRow({ day }: { day: ReviewDayRow }) {
  return (
    <LinkRow>
      <Td>
        {formatBusinessDayLong(day.shiftDay)}
      </Td>
      <Td>
        <RowLink href={`/attendance/${day.id}`}>{day.personName}</RowLink>
      </Td>
      <NumTd>
        {asHours(day.computedMinutes)}
        {day.isHalfDay ? ' ½' : ''}
      </NumTd>
      <Td>{hoursFirstFacts(day).join(' · ') || '—'}</Td>
      <NumTd>
        {day.approvedOtMinutes !== null
          ? `${asHours(day.approvedOtMinutes)} approved`
          : day.pendingOtMinutes === 0
            ? '—'
            : `${asHours(day.pendingOtMinutes)} pending`}
      </NumTd>
      <Td>
        <Badge status={day.status} />
        {day.frozenAt ? ' · frozen' : ''}
      </Td>
    </LinkRow>
  );
}
