import Link from 'next/link';
import { addDays, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { loadCellRecords, loadMatch, type MatchRow } from '@shareat/domain';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { peso } from '@/lib/format';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, Button, ConfirmDestructive, DataTable, Field, FlashBanner, FormGrid, Input, type DataColumn } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../expenses/lib';
import { replayAction, wipeAction } from './actions';

export const metadata = { title: 'Replay v1 - Shareat System' };
export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = { sales_day: 'Sales day' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SearchParams {
  from?: string;
  to?: string;
  open?: string;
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

  const red = rows.filter((r) => r.state === 'red').length;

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
      cell: (r) => (r.state === 'green' ? <Badge tone="success" label="Match" /> : r.state === 'amber' ? <Badge tone="warning" label="Match, v1 ledger gap" /> : <Badge tone="danger" label="Differs" />),
      filterValue: (r) => (r.state === 'green' ? 'Match' : r.state === 'amber' ? 'Match, v1 ledger gap' : 'Differs'),
    },
    {
      key: 'why',
      header: '',
      sortable: false,
      searchable: false,
      cell: (r) =>
        r.state === 'red' ? (
          <Link href={`/replay?${range.toString()}&open=${r.kind}|${r.storeId}|${r.businessDate}`} className={NAV_LINK}>
            Show why
          </Link>
        ) : null,
    },
  ];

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

      <form method="get" action="/replay" className="space-y-4">
        <FormGrid>
          <Field label="From">
            <Input type="date" name="from" defaultValue={from} className="w-full" />
          </Field>
          <Field label="To">
            <Input type="date" name="to" defaultValue={to} className="w-full" />
          </Field>
        </FormGrid>
        <Button type="submit" variant="secondary" icon={null}>
          Show
        </Button>
      </form>

      <div className="flex flex-wrap items-start gap-4">
        <form action={replayAction}>
          {hidden}
          <Button type="submit" variant="primary">
            Replay these days
          </Button>
        </form>
        <form action={wipeAction}>
          {hidden}
          <ConfirmDestructive tier="confirm" label="Wipe these days" consequence="This withdraws every sales day the replay made in this range and forgets the replay records. Days made by people are never touched. It is audited. You can replay again afterwards." />
        </form>
      </div>

      <p className="text-sm">
        {rows.length === 0 ? 'Nothing replayed in this range yet.' : red === 0 ? `All ${rows.length} rows match.` : `${red} of ${rows.length} rows differ.`} A replay covers at most 92 days and stops at each store&rsquo;s &ldquo;Last day on v1&rdquo;.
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
        </section>
      )}
    </Page>
  );
}
