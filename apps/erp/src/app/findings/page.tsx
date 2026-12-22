import Link from 'next/link';
import { storeListScope } from '@/lib/store-scope';
import {
  acknowledgeFindingAction,
  bookMissedMonthAction,
  closePeriodAction,
  createMissingClosedPeriodAction,
} from './actions';
import {
  bySeverityThenStatus,
  filterFindings,
  firstParam,
  findingFixLinks,
  findingTitle,
  findingsFor,
  lastCompletedPeriod,
  monthLabel,
  noteFindingView,
  peso,
  selectablePeriods,
  withOrgPrincipal,
} from './lib';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { classifyHoles, missedMonths, type ClassifiedHolePiece, type MissedMonthRow } from '@shareat/domain';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
// T-345 Amendment R3.4 — the Manila month, not UTC.
import { currentPeriod } from '../fixed-assets/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { CheckedForm } from '@/components/forms';
import { Badge, Button, Field, FlashBanner, Input, Select, Table, Th, Td, NumTd, EmptyState, SignalTip } from '@/components/ui';
import { FINDINGS_MISSED_MONTH_RULES, FINDINGS_MISSING_PERIOD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Findings — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  period?: string;
  /** T-673 S3: one store's findings. */
  store?: string | string[];
  /** T-673 S3: `saleStock` keeps only the sale stock shortfalls. */
  only?: string;
  error?: string;
  ok?: string;
}

export default async function FindingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-764: the top bar's choice (one store, or "All stores") decides whose findings show. The route gate and the viewer's stores are inside `storeListScope`.
  const scope = await storeListScope('/findings', firstParam(sp.store));
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId: storeParam, storeIds, stores } = scope;

  const periods = selectablePeriods();
  const period = sp.period && periods.includes(sp.period) ? sp.period : lastCompletedPeriod();
  const { feed, readiness } = await findingsFor(actor.orgId, period, storeIds);

  // T-344 / DEF-422 §3.6 — independent of the 12-month period selector above, so a hole older
  // than a year still shows. Through the same M+11 window the monthly seed job itself covers.
  const missingPeriodsThrough = monthsAheadThrough(new Date(), 11);
  const { pieces } = await withOrgPrincipal(actor.orgId, (tx) => classifyHoles(tx, actor.orgId, missingPeriodsThrough));
  const missingClosedPieces = pieces.filter((p) => p.class === 'B' || p.class === 'C');
  const { canClosePeriod, canCreateMissingPeriod, canBookMissedMonth, ackAllowedByStore } = await withOrgPrincipal(
    actor.orgId,
    async (tx) => {
      const findingStoreIds = [...new Set(feed.findings.map((f) => f.storeId ?? ''))];
      const [close, createMissing, bookMissed, ackEntries] = await Promise.all([
        canAct(tx, actor, 'findings/actions.ts:closePeriodAction'),
        canAct(tx, actor, 'findings/actions.ts:createMissingClosedPeriodAction'),
        canAct(tx, actor, 'findings/actions.ts:bookMissedMonthAction'),
        Promise.all(
          findingStoreIds.map(async (sid) => [sid, await canAct(tx, actor, 'findings/actions.ts:acknowledgeFindingAction', sid || undefined)] as const),
        ),
      ]);
      return {
        canClosePeriod: close,
        canCreateMissingPeriod: createMissing,
        canBookMissedMonth: bookMissed,
        ackAllowedByStore: new Map(ackEntries),
      };
    },
  );
  const canAcknowledgeFinding = (sid: string | null) => ackAllowedByStore.get(sid ?? '') === true;

  // T-345 §3.5 — the last COMPLETED month, same as the periodic-posting detectors themselves, and
  // independent of the 12-month period selector above (a hole can be older than a year).
  // ⚠️ Amendment R3.2 — asset/item NAMES and AMOUNTS are read only for a `book_missed_month`
  // holder; a non-holder never triggers this query at all, and sees only the plain refusal line.
  const missedMonthRows = canBookMissedMonth
    ? await withOrgPrincipal(actor.orgId, (tx) => missedMonths(tx, actor.orgId, lastCompletedPeriod()))
    : [];

  // ⭐ T-214 — record that a human actually looked. ⚠️ Deliberately AFTER the read and outside its
  // transaction, and it swallows its own failure: the log is accountability, the page is the work.
  await noteFindingView(actor.orgId, actor.personId);

  const storeName = stores.find((s) => s.id === storeParam)?.name;
  const rows = filterFindings(feed.findings, { store: storeParam, only: sp.only }).sort(bySeverityThenStatus);
  const filtered = sp.only === 'saleStock' || Boolean(storeParam);
  const hard = rows.filter((f) => f.severity === 'hard');
  const soft = rows.filter((f) => f.severity === 'soft');

  return (
    <Page density="table">
      <PageHeader
        title="Findings"
        description={
          <>
            The checks the system runs on the books, answered each time you open this page.{' '}
            <strong>A finding goes away only when it is fixed</strong> or accepted for now.
          </>
        }
        actions={
          // ⚠️ Linked, not orphaned. DEF-139 and DEF-181 were both screens reachable only by typing the URL — a link is part of shipping.
          <Link href="/findings/scorecard" className={NAV_LINK}>
            Responsiveness scorecard
          </Link>
        }
      />

      <FlashBanner flash={sp} />

      {/* ⚠️ The period matters: the periodic-posting detectors ask about a MONTH, and closing
          January means asking about January. Defaults to the last completed month. */}
      <form className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">Period</span>
          <Select name="period" defaultValue={period} className="w-full">
            {periods.map((p) => (
              <option key={p} value={p}>
                {monthLabel(p)}
              </option>
            ))}
          </Select>
        </label>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>

      {/* ⭐ acknowledgedCount is shown on purpose. An acknowledged finding is STILL COUNTED —
          that is the whole difference from "resolved", and a screen showing only the open count
          would quietly restore the v1 behaviour this feature was built to kill. */}
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Tile label="Open" value={String(feed.openCount)} hint="Nobody has accepted these" />
        <Tile
          label="Accepted for now"
          value={String(feed.acknowledgedCount)}
          hint="Still counted, still ageing"
        />
        <Tile
          label="Blocking a close"
          value={String(feed.hardCount)}
          hint="The books do not add up"
        />
        {readiness && (
          <Tile
            label={`${monthLabel(period)} close`}
            value={readiness.ready ? 'Ready' : 'Blocked'}
            hint={
              readiness.ready
                ? 'Nothing is blocking it'
                : readiness.noOpenPeriod && readiness.blocking.length === 0
                  ? 'This month has no open period'
                  : `${readiness.blocking.length} ${readiness.blocking.length === 1 ? 'finding blocks' : 'findings block'} it`
            }
          />
        )}
      </section>

      {/* ⛔ `readiness.ready` here is a HINT, never the authority — `closePeriod` re-checks the
          capability, the unposted-draft gate, `closeReadiness` and the earlier-period-open rule
          itself, so a stale page or a second click cannot close a period that is not closeable. */}
      <ActionGate allowed={Boolean(readiness?.ready) && canClosePeriod}>
        <form action={closePeriodAction} className="flex items-center gap-2 rounded-lg border border-success bg-success-soft p-4">
          <input type="hidden" name="period" value={period} />
          <div className="flex-1 text-sm text-success">
            <span className="font-medium">{monthLabel(period)} is ready to close.</span> Close it
            only once the month&apos;s remittance has actually arrived.
          </div>
          <SubmitButton variant="primary">Close {monthLabel(period)}</SubmitButton>
        </form>
      </ActionGate>

      {missingClosedPieces.length > 0 && (
        <MissingPeriodsSection
          pieces={missingClosedPieces}
          period={period}
          canCreate={canCreateMissingPeriod}
        />
      )}

      {(canBookMissedMonth ? missedMonthRows.length > 0 : true) && (
        <ScheduledChargesMissedSection
          rows={missedMonthRows}
          period={period}
          canBook={canBookMissedMonth}
        />
      )}

      {filtered && (
        <p data-findings-filter className="text-sm text-muted">
          {sp.only === 'saleStock' ? 'Showing the sale stock shortfalls' : 'Showing the findings'}{storeParam ? ` for ${storeName ?? 'one store'}` : ''}.{' '}
          <Link href={`/findings?period=${period}`} className={NAV_LINK}>
            Show everything
          </Link>
        </p>
      )}

      {rows.length === 0 && (
        <EmptyState size="sm" illustration="shield" title="No problems found by the checks this system runs." body="That does not prove nothing is wrong, only that these checks passed." />
      )}

      {hard.length > 0 && (
        <FindingGroup
          title="The books do not add up"
          blurb="Each of these blocks the month close. Accepting one for now does not lift that."
          rows={hard}
          period={period}
          tone="hard"
          canAcknowledge={canAcknowledgeFinding}
        />
      )}

      {soft.length > 0 && (
        <FindingGroup
          title="Something is overdue or adrift"
          blurb="These do not block a close. The books are right; something in the business is behind."
          rows={soft}
          period={period}
          tone="soft"
          canAcknowledge={canAcknowledgeFinding}
        />
      )}
    </Page>
  );
}

/** T-673 S3: where a sale-stock finding is fixed, in words (receive the delivery or count it). */
function FixLinks({ kind, storeId }: { kind: string; storeId: string | null }) {
  const links = findingFixLinks(kind, storeId);
  if (links.length === 0) return null;
  return (
    <p data-fix-links className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {links.map((l) => (
        <Link key={l.href} href={l.href} className={NAV_LINK}>
          {l.label}
        </Link>
      ))}
    </p>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="text-xs uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="font-mono text-2xl tabular-nums">{value}</div>
      <div className="text-xs text-neutral-500 dark:text-neutral-400">{hint}</div>
    </div>
  );
}

function FindingGroup({
  title,
  blurb,
  rows,
  period,
  tone,
  canAcknowledge,
}: {
  title: string;
  blurb: string;
  rows: Awaited<ReturnType<typeof findingsFor>>['feed']['findings'];
  period: string;
  tone: 'hard' | 'soft';
  canAcknowledge: (storeId: string | null) => boolean;
}) {
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="max-w-2xl text-xs text-neutral-500 dark:text-neutral-500">{blurb}</p>
      </div>
      <Table label={title}>
        <thead>
          <tr>
            <Th>Finding</Th>
            <Th>Detail</Th>
            <Th>Fix</Th>
            <Th>Action</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.key} className="align-top">
              <Td>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{findingTitle(f.kind)}</span>
                  <Badge tone={tone === 'hard' ? 'danger' : 'warning'} label={tone === 'hard' ? 'Blocks a close' : 'Overdue'} />
                  {f.status === 'acknowledged' && (
                    <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-muted">
                      accepted {f.acknowledgementAgeDays ?? 0} {(f.acknowledgementAgeDays ?? 0) === 1 ? 'day' : 'days'} ago
                    </span>
                  )}
                </div>
              </Td>
              <Td className="text-muted">{f.detail}</Td>
              <Td>
                <FixLinks kind={f.kind} storeId={f.storeId} />
              </Td>
              <Td>
                {f.status === 'open' ? (
                  <ActionGate allowed={canAcknowledge(f.storeId)}>
                    <form action={acknowledgeFindingAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="findingKey" value={f.key} />
                      <input type="hidden" name="period" value={period} />
                      <Input
                        name="note"
                        placeholder="Why is this acceptable for now?"
                        className="w-full min-w-0 flex-1 basis-48"
                      />
                      <SubmitButton icon={null} title="Accept for now" aria-label="Accept for now" variant="secondary">
                        Accept
                      </SubmitButton>
                    </form>
                  </ActionGate>
                ) : (
                  <div className="flex items-center text-xs text-muted">
                    <span>Accepted for now.</span>
                    <SignalTip kind="note" label="Accepted finding">It is still counted above, and it leaves this list only when the problem is fixed.</SignalTip>
                  </div>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}

/** The last day of the month `monthsAhead` months after `now`'s (UTC) month — the same M+11
 *  window the monthly fiscal-period seed job itself covers (T-344 §1). */
function monthsAheadThrough(now: Date, monthsAhead: number): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth(); // 0-based
  const idx = y * 12 + m + monthsAhead;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return new Date(Date.UTC(ny, nm, 0)).toISOString().slice(0, 10);
}

/**
 * T-344 / DEF-422 §3.6 — "Months missing inside closed books". Rendered from `classifyHoles`
 * classes B and C directly, NOT from the 12-month period selector above, so a hole older than a
 * year still appears. The button renders only for an actor holding `create_missing_period`;
 * anyone else sees why it is missing, never a disabled control that looks broken.
 */
function MissingPeriodsSection({
  pieces,
  period,
  canCreate,
}: {
  pieces: ClassifiedHolePiece[];
  period: string;
  canCreate: boolean;
}) {
  return (
    <section className="space-y-4 rounded-lg border border-warning bg-warning-soft p-4">
      <div>
        <h2 className="text-sm font-medium">Months missing inside closed books</h2>
        <p className="max-w-2xl text-xs text-neutral-600 dark:text-neutral-400">
          These months are missing from books that are already closed, and they are not filled in
          automatically. An administrator can create each one, with a reason.
        </p>
      </div>
      <Table label="Months missing inside closed books">
        <thead>
          <tr>
            <Th>Missing</Th>
            <Th>Will be created as</Th>
            <Th>Action</Th>
          </tr>
        </thead>
        <tbody>
          {pieces.map((p) => {
            const label = p.whole
              ? monthLabel(p.yearMonth)
              : `${formatBusinessDayLong(p.startsOn)} to ${formatBusinessDayLong(p.endsOn)} (part of ${monthLabel(p.yearMonth)})`;
            return (
              <tr key={`${p.startsOn}-${p.endsOn}`} className="align-top">
                <Td className="font-medium">{label}</Td>
                <Td className="text-muted">{p.targetStatus}</Td>
                <Td>
                  {canCreate ? (
                    <CheckedForm rules={FINDINGS_MISSING_PERIOD_RULES} action={createMissingClosedPeriodAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="period" value={period} />
                      <input type="hidden" name="startsOn" value={p.startsOn} />
                      <input type="hidden" name="endsOn" value={p.endsOn} />
                      <Field label="Reason" rule={FINDINGS_MISSING_PERIOD_RULES.reason} className="w-full flex-1 basis-48">
                        <Input {...nativeAttrs(FINDINGS_MISSING_PERIOD_RULES.reason)} placeholder="Why is this being created now?" className="w-full min-w-0" />
                      </Field>
                      <SubmitButton title="Create month (the missing month)" aria-label="Create month (the missing month)" variant="secondary" icon={null}>
                        Create month
                      </SubmitButton>
                    </CheckedForm>
                  ) : (
                    <p className="text-xs text-muted">Only an administrator can create a missing month.</p>
                  )}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </section>
  );
}

/**
 * T-345 §3.5 — beside "Months missing inside closed books": a scheduled charge that could not post
 * in its own month, with the amount the schedule says and a required reason. The button renders
 * only for an actor holding `book_missed_month`; anyone else sees why it is missing, never a
 * disabled control that looks broken.
 */
function ScheduledChargesMissedSection({
  rows,
  period,
  canBook,
}: {
  rows: MissedMonthRow[];
  period: string;
  canBook: boolean;
}) {
  return (
    <section className="space-y-4 rounded-lg border border-warning bg-warning-soft p-4">
      <div>
        <h2 className="text-sm font-medium">Scheduled charges missed in closed months</h2>
        <p className="max-w-2xl text-xs text-neutral-600 dark:text-neutral-400">
          A depreciation or prepaid charge that could not be booked in its own month. An
          administrator can book it once, in the current open month, for the amount the schedule
          says.
        </p>
      </div>
      {/* ⚠️ Amendment R3.2 — a non-holder sees only this line, never a name or an amount. The
          caller already skips the `missedMonths` read entirely for them; `rows` is empty here too,
          but the branch is on `canBook`, not on row count, so the disclosure holds either way. */}
      {!canBook ? (
        <p className="text-xs text-neutral-500">Only an administrator can book a missed month.</p>
      ) : (
        <Table label="Scheduled charges missed in closed months">
          <thead>
            <tr>
              <Th>Charge</Th>
              <Th>Month</Th>
              <Th numeric>Amount</Th>
              <Th>Action</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.schedule}-${r.subjectId}-${r.belongsToPeriod}`} className="align-top">
                <Td className="font-medium">{r.subjectName}</Td>
                <Td className="text-muted">{monthLabel(r.belongsToPeriod)}</Td>
                <NumTd>{peso(Number(r.amount))}</NumTd>
                <Td>
                  <p className="mb-2 text-xs text-muted">
                    Will be booked in {monthLabel(currentPeriod())}.
                  </p>
                  <CheckedForm rules={FINDINGS_MISSED_MONTH_RULES} action={bookMissedMonthAction} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="period" value={period} />
                    <input type="hidden" name="schedule" value={r.schedule} />
                    <input type="hidden" name="subjectId" value={r.subjectId} />
                    <input type="hidden" name="belongsToPeriod" value={r.belongsToPeriod} />
                    <Field label="Reason" rule={FINDINGS_MISSED_MONTH_RULES.reason} className="w-full flex-1 basis-48">
                      <Input {...nativeAttrs(FINDINGS_MISSED_MONTH_RULES.reason)} placeholder="Why is this being booked now?" className="w-full min-w-0" />
                    </Field>
                    <SubmitButton variant="secondary">
                      Book it
                    </SubmitButton>
                  </CheckedForm>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
