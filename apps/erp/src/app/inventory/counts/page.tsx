import Link from 'next/link';
import { countsRegister } from './lib';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, monthRange, readListParams } from '@/lib/list-params';
import { openCountSessionAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, DataTable, DialogActions, EmptyState, FlashBanner, FormGrid, FormModal, Field, Input, Tabs, statusTone } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink, pickTab } from '../ui';
import { CheckedForm } from '@/components/forms';
import { INVENTORY_COUNT_OPEN_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { formatCountTimeLeft, wasCancelledByTimeLimit } from '@shareat/domain';
import { NAV_LINK } from '@/components/action-link';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Physical counts — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  ok?: string;
  error?: string;
}

const STATUS_LABEL: Record<string, string> = {
  open: 'Open — no lines counted yet',
  counting: 'Counting',
  reviewing: 'Reviewing',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

function when(d: Date): string {
  return formatBusinessDateTime(new Date(d), { dateStyle: 'long', timeStyle: 'short' });
}

function today(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

export default async function CountsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/counts', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Physical counts</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  // T-737 S4: finished counts open on this month, 50 a page from the database; counts in progress always show.
  const lp = readListParams(sp, [], monthRange(today()));
  const [{ limits, locations, inProgress, finished }, may] = await Promise.all([
    countsRegister(actor.orgId, storeId, { page: lp.page, from: lp.from ?? '', to: lp.to ?? '' }),
    actionsAllowed(actor, ['inventory/counts/actions.ts:openCountSessionAction'], storeId),
  ]);
  const tab = pickTab(sp.tab, ['all', 'progress', 'closed'] as const, 'all');
  const shown = tab === 'progress' ? inProgress : tab === 'closed' ? finished.rows : [...inProgress, ...finished.rows];
  const everything = inProgress.length + finished.total;

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Physical counts"
        description={<>
          Freeze a room, count it, and any difference from what the books expected is posted to{' '}
          <strong>stock count differences</strong>.
        </>}
        actions={
          locations.length > 0 && may['inventory/counts/actions.ts:openCountSessionAction'] ? (

          <FormModal trigger="+ Open count" title="Open a count" size="md">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Ticked rooms are frozen as soon as you open the count. Nothing can be used, wasted, transferred or
            received into them until the count is committed or cancelled.
          </p>
          <CheckedForm rules={INVENTORY_COUNT_OPEN_RULES} action={openCountSessionAction} className="mt-4 space-y-4">
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="tab" value={tab} />
            <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {locations.map((l) => (
                <label key={l.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="locationIds" value={l.id} disabled={l.frozen} />
                  <span>{l.name}</span>
                  {l.frozen && (
                    <span className="rounded bg-warning-soft px-2 py-0.5 text-xs text-warning-ink">
                      frozen — already counting
                    </span>
                  )}
                </label>
              ))}
            </fieldset>
            <FormGrid>
              <Field label="Counted on" className="text-xs text-neutral-600 dark:text-neutral-400" rule={INVENTORY_COUNT_OPEN_RULES.countedOn}>
                <Input {...nativeAttrs(INVENTORY_COUNT_OPEN_RULES.countedOn)} type="date" defaultValue={today()} className="mt-1 block w-full" />
              </Field>
              <Field label="Freeze hours" rule={INVENTORY_COUNT_OPEN_RULES.durationHours} hint={`Up to ${limits.maxHours}h. The count is cancelled automatically when its time runs out.`} className="text-xs text-neutral-600 dark:text-neutral-400">
                <Input {...nativeAttrs(INVENTORY_COUNT_OPEN_RULES.durationHours)} type="number" min={0} max={limits.maxHours} step={1} defaultValue={limits.defaultHours} className="block w-full tabular-nums" />
              </Field>
              <Field label="Extra minutes" rule={INVENTORY_COUNT_OPEN_RULES.durationMinutes} hint="Optional (0–59)." className="text-xs text-neutral-600 dark:text-neutral-400">
                <Input {...nativeAttrs(INVENTORY_COUNT_OPEN_RULES.durationMinutes)} type="number" min={0} max={59} step={1} defaultValue={0} className="block w-full tabular-nums" />
              </Field>
              <Field label="Note (optional)" span="wide" className="text-xs text-neutral-600 dark:text-neutral-400">
                <Input name="note" className="mt-1 block w-full" />
              </Field>
            </FormGrid>
            <DialogActions>
              <SubmitButton variant="primary">
                Open count
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
          </FormModal>
          ) : undefined
        }
      />
      <LinkRowBar>
        <Link data-screen-return href="/inventory" className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      {locations.length === 0 && <p className="text-sm text-warning-ink">This store has no active rooms yet.</p>}

      <Tabs
        basePath="/inventory/counts"
        params={{ store: storeId, from: lp.from ?? '', to: lp.to ?? '' }}
        label="Count sessions"
        current={tab}
        attentionWords="counting now"
        items={[
          { key: 'all', label: 'All', count: everything },
          { key: 'progress', label: 'In progress', count: inProgress.length, attention: inProgress.length },
          { key: 'closed', label: 'Finished', count: finished.total },
        ]}
      />

      <FilterRow>
        <input type="hidden" name="store" value={storeId} />
        {tab === 'all' ? null : <input type="hidden" name="tab" value={tab} />}
        <ListRangeFields from={lp.from} to={lp.to} q="" />
      </FilterRow>

      {everything === 0 ? (
        <EmptyState
          illustration="clipboard"
          title="No counts in this range"
          body="Widen the dates (or clear them to see every month). To start one, use Open count, tick the rooms to freeze, and the resulting lines will appear here."
        />
      ) : (
        <DataTable
          label="Count sessions"
          rows={shown}
          rowKey={(x) => x.id}
          emptyWords="No counts in this tab."
          columns={[
            {
              key: 'rooms',
              header: 'Rooms',
              cell: (x) => (
                <div className="min-w-0">
                  <NameLink href={`/inventory/counts/${x.id}`}>{x.locations.map((l) => l.name).join(', ') || '—'}</NameLink>
                  {x.note && <div className="truncate text-xs text-muted">{x.note}</div>}
                </div>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              phoneRight: true,
              cell: (x) => {
                // Past its limit and not yet swept reads the same as swept: the count is dead either way.
                const timedOut = x.expired || wasCancelledByTimeLimit(x);
                const left = !timedOut && (x.status === 'open' || x.status === 'counting' || x.status === 'reviewing') ? formatCountTimeLeft(x.expiresAt) : null;
                return (
                  <div className="flex flex-col items-start">
                    <Badge tone={timedOut ? 'closed' : statusTone(x.status)} label={timedOut ? 'Cancelled (time limit)' : (STATUS_LABEL[x.status] ?? x.status)} />
                    {left ? <span className="text-xs text-muted tabular-nums">{left}</span> : null}
                  </div>
                );
              },
            },
            { key: 'on', header: 'Counted on', cell: (x) => <span className="tabular-nums">{formatBusinessDayLong(x.countedOn)}</span> },
            { key: 'lines', header: 'Lines', numeric: true, cell: (x) => x.lineCount },
            { key: 'opened', header: 'Opened', cell: (x) => <span className="text-xs text-muted">{x.openedByName} · {when(x.openedAt)}</span> },
            { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (x) => <OpenLink href={`/inventory/counts/${x.id}`} label="Open" name={x.locations.map((l) => l.name).join(', ') || 'count'} /> },
          ]}
        />
      )}
      {tab !== 'progress' ? <ListPager label="Finished counts" page={finished.page} pageSize={finished.pageSize} total={finished.total} hrefFor={(p) => listHref('/inventory/counts', { store: storeId, tab: tab === 'all' ? undefined : tab, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} /> : null}
    </Page>
  );
}
