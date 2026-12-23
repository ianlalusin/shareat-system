import Link from 'next/link';
import { addDays, formatBusinessDateTime, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { liveV1ErpDocLister, liveV1PhotoProbe, loadCellRecords, loadDrift, loadGaps, loadMatch, loadPreflight, readVerifyOldBills, type GapRow, type MatchRow } from '@shareat/domain';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FilterRow } from '@/components/FilterRow';
import { Badge, ConfirmDestructive, DataTable, Field, FlashBanner, Input, SectionTabs, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { REPLAY_DRIFT_DISMISS_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withActorPrincipal } from '../expenses/lib';
import { checkDriftAction, dismissDriftAction, replayAction, setVerifyOldBillsAction, wipeAction } from './actions';

export const metadata = { title: 'Replay v1 - Shareat System' };
export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = { sales_day: 'Sales day', remittance: 'Remittance', supplier_invoice: 'Supplier invoice', expense: 'Expense', supplier_payment: 'Supplier payment', loyalty_member: 'Loyalty member' };
const WAITING_LABEL: Record<string, string> = { remittance: 'remittance', expense: 'expenses', supplier_payment: 'supplier payments', cash_request: 'cash requests', ar_collection: 'customer payments', supplier_return: 'supplier returns', advance: 'salary advances', supplier_invoice: 'supplier invoices', invoice_verification: 'invoices to be verified' };
const CHANGE_LABEL: Record<string, string> = { added: 'Added in v1', edited: 'Edited in v1', deleted: 'Deleted in v1' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SearchParams {
  from?: string;
  to?: string;
  open?: string;
  tab?: string;
  ok?: string;
  error?: string;
}

function validDate(s: string | undefined): s is string {
  if (!s || !DATE.test(s)) return false;
  try {
    parseBusinessDate(s);
    return true;
  } catch {
    return false;
  }
}

/**
 * `/replay` (T-725 R0). Ian, 14 Dec 2026: in January every store keeps using v1; every v1 record is replayed into the LIVE v2 so the two can be compared. One row per store, day and kind: what v1
 * holds, what v2 holds from the replay, and whether they match to the centavo with nothing refused. Replaying and wiping are buttons here; both are audited and only an admin sees this page.
 */
export default async function ReplayPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/replay');
  if (refusal) return refusal;

  const today = toBusinessDate();
  const to = validDate(sp.to) ? sp.to : addDays(today, -1);
  const from = validDate(sp.from) ? sp.from : addDays(parseBusinessDate(to), -13);
  const range = new URLSearchParams({ from, to });

  // All stores, one row each: the table's Store column filters it. The top-bar store is not used here because a replay covers every store.
  const rows = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadMatch(tx, actor, { from, to }));

  // The records behind one red row: `?open=<kind>|<storeId>|<date>`.
  const [openKind, openStore, openDate] = (sp.open ?? '').split('|');
  const openRecords =
    openKind && openStore && openDate && UUID.test(openStore) && validDate(openDate)
      ? await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadCellRecords(tx, actor, { kind: openKind, storeId: openStore, businessDate: openDate }))
      : null;

  // T-732: the preflight card for the money kinds. The v1 photo reader exists only where CAPTURE_ERP_SA_KEY_FILE is set (local); elsewhere photos are reported as unreadable.
  const preflight = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadPreflight(tx, actor, { from, to, photosReadable: Boolean(process.env['CAPTURE_ERP_SA_KEY_FILE']), photoProbe: () => liveV1PhotoProbe(), lister: liveV1ErpDocLister() ?? undefined }));
  // T-735: what changed in v1 since the replay copied it (the nightly check). All stores, one row each; the Store column filters.
  const drift = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadDrift(tx, actor));
  const verifyOldBills = await withActorPrincipal(actor.orgId, actor.personId, (tx) => readVerifyOldBills(tx, actor));
  const gapsTab = sp.tab === 'gaps';
  const gaps = gapsTab ? await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadGaps(tx, actor, { from, to })) : [];
  const rangeQuery = range.toString();
  const red = rows.filter((r) => r.state === 'red').length;
  const amber = rows.filter((r) => r.state === 'amber').length;

  const columns: DataColumn<MatchRow>[] = [
    { key: 'store', header: 'Store', filter: 'values', cell: (r) => r.storeName },
    { key: 'day', header: 'Day', cell: (r) => r.businessDate, sortValue: (r) => r.businessDate },
    { key: 'kind', header: 'Kind', filter: 'values', cell: (r) => KIND_LABEL[r.kind] ?? r.kind },
    { key: 'v1c', header: 'v1 records', numeric: true, cell: (r) => String(r.v1Count), sortValue: (r) => r.v1Count },
    { key: 'v1a', header: 'v1 amount', numeric: true, cell: (r) => (r.unit === 'points' ? `${r.v1Amount} pts` : peso(r.v1Amount)), sortValue: (r) => Number(r.v1Amount) },
    { key: 'v2c', header: 'v2 records', numeric: true, cell: (r) => String(r.v2Count), sortValue: (r) => r.v2Count },
    { key: 'v2a', header: 'v2 amount', numeric: true, cell: (r) => (r.unit === 'points' ? `${r.v2Amount} pts` : peso(r.v2Amount)), sortValue: (r) => Number(r.v2Amount) },
    { key: 'ref', header: 'Refused', numeric: true, cell: (r) => String(r.refused + r.changed), sortValue: (r) => r.refused + r.changed },
    {
      key: 'state',
      header: 'Match',
      phoneRight: true,
      filter: 'values',
      cell: (r) =>
        r.state === 'green' ? (
          <Badge tone="success" label="Match" />
        ) : r.state === 'amber' ? (
          <Badge tone="warning" label={r.waiting.length === 0 && r.synced > 0 ? 'Match, v1 ledger gap' : `Waiting for ${r.waiting.map((w) => WAITING_LABEL[w] ?? w).join(', ')}`} />
        ) : (
          <Badge tone="danger" label="Differs" />
        ),
      filterValue: (r) => (r.state === 'green' ? 'Match' : r.state === 'amber' ? (r.waiting.length === 0 && r.synced > 0 ? 'Match, v1 ledger gap' : 'Waiting') : 'Differs'),
    },
    {
      key: 'notes',
      header: 'Notes',
      sortable: false,
      searchable: false,
      cell: (r) => [...(r.expected > 0 ? [`${r.expected} expected (not carried by v2)`] : []), ...r.flags].join('; '),
    },
    {
      key: 'why',
      header: '',
      sortable: false,
      searchable: false,
      cell: (r) =>
        r.state !== 'green' ? (
          <Link href={`/replay?${range.toString()}&open=${r.kind}|${r.storeId}|${r.businessDate}`} className={NAV_LINK}>
            Show why
          </Link>
        ) : null,
    },
  ];

  const driftColumns: DataColumn<(typeof drift)[number]>[] = [
    { key: 'store', header: 'Store', filter: 'values', cell: (r) => r.storeName ?? 'All stores' },
    { key: 'day', header: 'Date', cell: (r) => r.businessDate ?? '-', sortValue: (r) => r.businessDate ?? '' },
    { key: 'kind', header: 'Kind', filter: 'values', cell: (r) => KIND_LABEL[r.kind] ?? r.kind },
    { key: 'rec', header: 'v1 record', cell: (r) => <code className="text-xs break-all">{r.v1Path}</code>, sortValue: (r) => r.v1Path },
    {
      key: 'change',
      header: 'Change',
      phoneRight: true,
      filter: 'values',
      cell: (r) => <Badge tone={r.change === 'deleted' ? 'danger' : 'warning'} label={CHANGE_LABEL[r.change] ?? r.change} />,
      filterValue: (r) => CHANGE_LABEL[r.change] ?? r.change,
    },
    { key: 'seen', header: 'First seen', cell: (r) => formatBusinessDateTime(r.firstSeenAt), sortValue: (r) => r.firstSeenAt.getTime() },
    {
      key: 'act',
      header: '',
      sortable: false,
      searchable: false,
      cell: (r) =>
        r.change === 'deleted' ? (
          <CheckedForm
            rules={REPLAY_DRIFT_DISMISS_RULES}
            action={dismissDriftAction}
            className="flex flex-wrap items-end gap-2" // form-grid-ok: a one-line reason + button inside a table row, not a page form
          >
            {hidden}
            <input type="hidden" name="driftId" value={r.id} />
            <Field label="Why can this be set aside?" rule={REPLAY_DRIFT_DISMISS_RULES.reason}>
              <Input {...nativeAttrs(REPLAY_DRIFT_DISMISS_RULES.reason)} />
            </Field>
            <SubmitButton variant="secondary" icon={null}>
              Set aside
            </SubmitButton>
          </CheckedForm>
        ) : null,
    },
  ];

  const gapColumns: DataColumn<GapRow>[] = [
    { key: 'store', header: 'Store', filter: 'values', cell: (r) => r.storeName },
    { key: 'day', header: 'Day', cell: (r) => r.businessDate, sortValue: (r) => r.businessDate },
    { key: 'field', header: 'v1 field', filter: 'values', cell: (r) => r.field },
    { key: 'amount', header: 'Amount', numeric: true, cell: (r) => (Number.isFinite(Number(r.amount)) ? peso(r.amount) : r.amount), sortValue: (r) => Number(r.amount) },
  ];
  const openRow = openKind && openStore && openDate ? rows.find((r) => r.kind === openKind && r.storeId === openStore && r.businessDate === openDate) : undefined;

  const hidden = (
    <>
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to} />
    </>
  );

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Replay v1</h1>
        <PageDescription>
          Copies what the stores recorded in the old ERP into this system, one record at a time, so you can check the two agree to the centavo. A record that cannot be copied is refused and says why. Replay as often as you like: nothing is copied twice.
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <section className="space-y-2" data-replay-drift>
        <h2 className="text-lg font-medium">Changed in v1</h2>
        <p className="text-sm">
          Records the old ERP added, edited or deleted after the replay copied them. {drift.length === 0 ? 'Nothing has changed.' : `${drift.length} to look at.`} Replay the days again to take in an added or edited record (an edited one that already landed needs its day wiped first). A deleted one needs your decision: keep it or void it in v2, then set it aside here.
        </p>
        {drift.length > 0 && (
          <DataTable label="Changed in v1" columns={driftColumns} rows={drift} rowKey={(r) => r.id} emptyWords="Nothing has changed in v1." noun="changes" pagePrefix="rd" />
        )}
        <form action={checkDriftAction}>
          {hidden}
          <SubmitButton variant="secondary" icon={null}>
            Check now
          </SubmitButton>
        </form>
      </section>

      <FilterRow action="/replay">
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">From</span>
          <Input type="date" name="from" defaultValue={from} />
        </label>
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-xs font-medium text-muted">To</span>
          <Input type="date" name="to" defaultValue={to} />
        </label>
      </FilterRow>

      <div className="flex flex-wrap items-start gap-4">
        <form action={replayAction}>
          {hidden}
          <SubmitButton variant="primary" title="Replay days (these days)" aria-label="Replay days (these days)">Replay days</SubmitButton>
        </form>
        <form action={wipeAction}>
          {hidden}
          <ConfirmDestructive tier="confirm" label="Wipe these days" shortLabel="Wipe" showLabel consequence="This withdraws every sales day and remittance the replay made in this range and forgets the replay records. Days made by people are never touched. It is audited. You can replay again afterwards." />
        </form>
      </div>

      <section className="space-y-2" data-replay-settings>
        <h2 className="text-lg font-medium">Verify old bills</h2>
        <p className="text-sm">
          {verifyOldBills
            ? 'ON. When supplier invoices are replayed, a bill the old ERP shows as verified (and whose photo was copied) is marked verified by the replay, with the old verifier and date in the log and no checklist ticks. Its expenses post.'
            : 'OFF. Replayed supplier bills stay pending and their expenses land as drafts; a person verifies them in v2.'}
        </p>
        <form action={setVerifyOldBillsAction}>
          {hidden}
          <input type="hidden" name="on" value={verifyOldBills ? 'off' : 'on'} />
          <SubmitButton variant="secondary" icon={null}>
            {verifyOldBills ? 'Turn off' : 'Turn on'}
          </SubmitButton>
        </form>
      </section>

      <section className="space-y-2" data-replay-preflight>
        <h2 className="text-lg font-medium">Before replaying supplier invoices and expenses</h2>
        <ul className="space-y-2 text-sm">
          {preflight.map((i) => (
            <li key={i.key} className="flex flex-wrap items-center gap-2">
              <Badge tone={i.state === 'green' ? 'success' : i.state === 'amber' ? 'warning' : 'danger'} label={i.label} />
              <span>{i.detail}</span>
            </li>
          ))}
        </ul>
      </section>

      <SectionTabs
        label="Replay sections"
        current={gapsTab ? `/replay?${rangeQuery}&tab=gaps` : `/replay?${rangeQuery}`}
        items={[
          { href: `/replay?${rangeQuery}`, label: 'Match' },
          { href: `/replay?${rangeQuery}&tab=gaps`, label: 'Gaps' },
        ]}
      />

      {gapsTab && (
        <section className="space-y-2" data-replay-gaps>
          <p className="text-sm">Money the old ERP holds that this system has no place for. A day with one of these is refused until you decide where it goes.</p>
          <DataTable
            label="Gaps"
            columns={gapColumns}
            rows={gaps}
            rowKey={(r) => `${r.storeId}|${r.businessDate}|${r.field}`}
            emptyWords="No gaps in this range."
            noun="gaps"
            pagePrefix="rg"
          />
        </section>
      )}

      {!gapsTab && (
      <>
      <p className="text-sm">
        {rows.length === 0 ? 'Nothing replayed in this range yet.' : red === 0 && amber === 0 ? `All ${rows.length} rows match.` : `${red} of ${rows.length} rows differ${amber > 0 ? `, ${amber} waiting for another kind of record` : ''}.`} A replay covers at most 92 days and stops at each store&rsquo;s &ldquo;Last day on v1&rdquo;.
      </p>

      <DataTable label="Replay match" columns={columns} rows={rows} rowKey={(r) => `${r.kind}|${r.storeId}|${r.businessDate}`} emptyWords="Nothing replayed in this range yet." noun="days" pagePrefix="rp" />

      {openRecords && (
        <section className="space-y-2" data-replay-records>
          <h2 className="text-lg font-medium">
            Why {openDate} differs
          </h2>
          <DataTable
            label="Records behind this day"
            columns={[
              { key: 'path', header: 'v1 record', cell: (r) => <code className="text-xs">{r.v1Path}</code>, sortValue: (r) => r.v1Path },
              { key: 'state', header: 'State', cell: (r) => (r.state === 'refused' ? 'Refused' : 'Changed in v1'), sortValue: (r) => r.state },
              { key: 'reason', header: 'Reason', cell: (r) => r.reason ?? '' },
            ]}
            rows={openRecords}
            rowKey={(r) => r.v1Path}
            emptyWords="Every record of this day landed; the difference is in the amounts."
            noun="records"
            pagePrefix="rr"
          />
          {openRow && openRow.mismatches.length > 0 && (
            <ul className="list-disc pl-4 text-sm" data-replay-mismatches>
              {openRow.mismatches.map((m) => (
                <li key={m.field}>
                  {m.field}: v1 {peso(m.v1)}, v2 {peso(m.v2)}
                </li>
              ))}
            </ul>
          )}
          {openRow && openRow.waiting.length > 0 && (
            <p className="text-sm">Waiting for: {openRow.waiting.map((w) => WAITING_LABEL[w] ?? w).join(', ')}. These are compared once that kind of record has been replayed for the day.</p>
          )}
        </section>
      )}
      </>
      )}
    </Page>
  );
}
