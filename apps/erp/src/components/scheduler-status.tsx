/**
 * "Is anybody keeping these books?" — the month-end run's health, on the page. T-140, DEF-044.
 *
 * ## ⭐ Why this component exists
 *
 * v1's depreciation stopped for two months and **nothing on any screen changed**, because the only
 * evidence of a run was the postings it made — and a run that posts nothing looks exactly like a
 * run that never happened. It was found by an audit.
 *
 * So this reads `scheduler_runs`, not the ledger. The single most valuable thing here is not the
 * counts; it is **the date of the last attempt**.
 *
 * ⚠️ It says so even when everything is fine: the healthy line goes to the page's status card (T-802). A message that only ever
 * appears on failure trains people to read a blank page as healthy — and a blank page is exactly what a dead scheduler produces.
 */
import { addDays, formatBusinessDateTime, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { schedulerRepo, type SchedulerJob } from '@shareat/db';
import { listStores, withOrgPrincipal } from '../app/expenses/lib';
import { containsIdentifier } from '../lib/error-shape';
import { Banner } from '@/components/ui/Banner';
import type { ReactNode } from 'react';
import type { StatusCardData } from '@/components/ui/StatusCard';
import { shortDay } from '../lib/short-day';

/**
 * T-343 S4b — this screen has no session-scoped gate of its own (`SchedulerStatus` is embedded
 * wherever a page already decided who may see it), so `last.error`/`f.subjectName`/`f.reason` are
 * UNTRUSTED for the same reason a raw driver message is (S1): whatever a job happened to interpolate
 * into a stored diagnostic reaches this render verbatim otherwise. `containsIdentifier` (S1,
 * `../lib/error-shape`) is the one shared UUID test; a detail-shaped field degrades to a pointer at
 * the server log, a label degrades to a generic one — never a raw id on screen.
 */
function redactDetail(text: string): string {
  return containsIdentifier(text) ? '(detail in the server log)' : text;
}
function redactSubject(subjectName: string): string {
  return containsIdentifier(subjectName) ? 'an item from an earlier run' : subjectName;
}

function monthsSince(date: Date): number {
  const [ny, nm] = toBusinessDate().split('-').map(Number) as [number, number];
  const [dy, dm] = toBusinessDate(date).split('-').map(Number) as [number, number];
  return (ny - dy) * 12 + (nm - dm);
}

const DAILY_STALE_MS = 26 * 3_600_000;

/** The healthy line's words for each job; any other job is named by its label. */
const LINE_NAMES: Partial<Record<SchedulerJob, string>> = { pos_day_import: 'Import' };

export interface SchedulerNotice {
  readonly subjectId: string;
  readonly reason: string;
  readonly dates?: readonly string[];
}

export interface SchedulerHealth {
  /** A warning banner: never run, unfinished, failed or stopped. Null when healthy. */
  readonly banner: ReactNode;
  /** The healthy state in one line, for the status card. Null otherwise. */
  readonly line: string | null;
  readonly short: string | null;
  /** What a healthy run had to say, already limited to the visible subjects. */
  readonly notices: readonly SchedulerNotice[];
}

/** The card of a page whose only status is the job itself. */
export function schedulerCard(health: SchedulerHealth): StatusCardData | undefined {
  if (!health.line) return undefined;
  return {
    summary: health.line,
    short: health.short ?? health.line,
    lines: [...health.notices.map((n) => ({ text: n.reason })), { text: health.line }],
  };
}

const warn = (children: ReactNode): SchedulerHealth => ({ banner: <Banner tone="warning">{children}</Banner>, line: null, short: null, notices: [] });

function ranWhen(date: string): string {
  const today = toBusinessDate();
  if (date === today) return 'today';
  if (date === addDays(parseBusinessDate(today), -1)) return 'yesterday';
  return shortDay(date);
}

function monthName(period: string): string {
  return formatBusinessDateTime(new Date(`${period}-01T00:00:00+08:00`), { month: 'long', year: 'numeric' });
}

export async function loadSchedulerStatus({
  orgId,
  job,
  label,
  cadence = 'monthly',
  visibleSubjectIds,
  meanwhile,
}: {
  orgId: string;
  job: SchedulerJob;
  label: string;
  /** `monthly` (default): stale after 2 calendar months. `daily`: stale after 26 h (T-396 S2). */
  cadence?: 'daily' | 'monthly';
  /** When given, only lines whose `subjectId` is in this list are shown (per-store visibility, T-396 S2). */
  visibleSubjectIds?: readonly string[];
  /** What a person can do by hand until the schedule is on, said in the never-run banner (plain, no role named). */
  meanwhile?: string;
}): Promise<SchedulerHealth> {
  const [last, unfinished] = await withOrgPrincipal(orgId, async (tx) => [
    await schedulerRepo.lastRunFor(tx, orgId, job),
    await schedulerRepo.unfinishedRuns(tx, orgId),
  ]);

  // ⛔ NEVER RUN AT ALL. The loudest state, and the one v1 was in for its entire life while its
  // seed data claimed a cron existed.
  if (!last) {
    if (cadence === 'daily') {
      return warn(
        <>
          <strong className="font-medium">The {label.toLowerCase()} has never run.</strong> Nothing is drafting
          the stores&apos; days on a schedule, so days are only typed in. {meanwhile}
        </>,
      );
    }
    return warn(
      <>
        <strong className="font-medium">{label} has never run.</strong> Nothing is posting it on a
        schedule, so the charge only lands when somebody remembers to post it. {meanwhile}
      </>,
    );
  }

  const stale =
    cadence === 'daily' ? Date.now() - last.startedAt.getTime() > DAILY_STALE_MS : monthsSince(last.startedAt) >= 2;
  const stuck = unfinished.filter((r) => r.job === job);
  const when = toBusinessDate(last.startedAt);

  if (stuck.length > 0) {
    // Started and never reported back — a killed process. Invisible without a row written BEFORE
    // the work, which is why `startRun` writes one.
    return warn(
      <>
        <strong className="font-medium">A {label.toLowerCase()} run started and never finished.</strong>{' '}
        Began {toBusinessDate(stuck[0]!.startedAt)} {formatBusinessDateTime(stuck[0]!.startedAt, { hour: '2-digit', minute: '2-digit', hour12: false })} for{' '}
        {stuck[0]!.period}. The process was probably killed. Re-running is safe.
      </>,
    );
  }

  // A viewer who cannot see every store gets the run-level text (error, all-store counts) only as a generic line: it can name
  // another store. A viewer who sees all of the org's stores gets it whole.
  const orgWide = !visibleSubjectIds || (await listStores(orgId)).every((st) => visibleSubjectIds.includes(st.id));

  // T-368: a `kind: 'notice'` entry is said, not failed - it never renders as a failure.
  const shown = (last.failures ?? []).filter((f) => !visibleSubjectIds || visibleSubjectIds.includes(f.subjectId));
  const failureRows = shown.filter((f) => f.kind !== 'notice');
  const notices = shown.filter((f) => f.kind === 'notice');

  if (last.outcome !== 'ok') {
    return warn(
      <>
        <strong className="font-medium">
          The last {label.toLowerCase()} run ({last.period}, {when}) did not complete cleanly.
        </strong>{' '}
        {!orgWide ? (
          <div className="mt-1">The last morning import had problems at stores you don&apos;t manage.</div>
        ) : (
          <>
            {last.postedCount} posted, {last.failedCount} failed.
            {last.error && <div className="mt-1">{redactDetail(last.error)}</div>}
          </>
        )}
        {/* ⚠️ Verbatim WHEN id-free, on the page. The likeliest reason is mundane — "no fiscal
            period covers 2026-06-30" — and it is only actionable if somebody can read it; an
            id-bearing one is redacted above (`redactSubject`/`redactDetail`, T-343 S4b). */}
        {failureRows.length > 0 && (
          <ul className="mt-2 space-y-1">
            {failureRows.map((f) => (
              <li key={f.subjectId} className="text-xs">
                ⛔ <strong>{redactSubject(f.subjectName)}</strong>: {redactDetail(f.reason)}
              </li>
            ))}
          </ul>
        )}
        {notices.map((n) => (
          <div key={n.subjectId} className="mt-2 text-xs">
            {redactDetail(n.reason)}
          </div>
        ))}
        <div className="mt-2 text-xs">
          Nothing was rolled back — each item posts in its own transaction, so re-running picks up
          whatever is fixed.
        </div>
      </>,
    );
  }

  if (stale) {
    return warn(
      <>
        <strong className="font-medium">
          {label} last ran {when}, for {last.period}.
        </strong>{' '}
        {cadence === 'daily'
          ? 'That is more than a day ago. The schedule may have stopped.'
          : 'That is more than a month ago. The schedule may have stopped.'}
      </>,
    );
  }

  const did =
    job === 'pos_day_import'
      ? `${last.postedCount === 0 ? 'no' : last.postedCount} new ${last.postedCount === 1 ? 'day' : 'days'}`
      : `for ${monthName(last.period)}, ${last.postedCount} posted${last.skippedCount > 0 ? `, ${last.skippedCount} already done` : ''}`;
  return {
    banner: null,
    line: `${LINE_NAMES[job] ?? label}: ran ${ranWhen(when)}, ${did}, no errors`,
    short: job === 'pos_day_import' ? 'Import ok' : `Ran ${ranWhen(when)}`,
    notices: notices.map((n) => ({ subjectId: n.subjectId, reason: redactDetail(n.reason), dates: n.dates })),
  };
}
