import Link from 'next/link';
import { countsRegister } from './lib';
import { openCountSessionAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, Button, DataTable, DialogActions, EmptyState, FlashBanner, FormGrid, FormModal, Field, Input, Tabs, statusTone } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink, StoreBar, pickTab } from '../ui';
import { CheckedForm } from '@/components/forms';
import { INVENTORY_COUNT_OPEN_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';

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
  const { actor, stores, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Physical counts</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const { locations, sessions } = await countsRegister(actor.orgId, storeId);
  const inProgress = sessions.filter((x) => ['open', 'counting', 'reviewing'].includes(x.status));
  const finished = sessions.filter((x) => !['open', 'counting', 'reviewing'].includes(x.status));
  const tab = pickTab(sp.tab, ['all', 'progress', 'closed'] as const, 'all');
  const shown = tab === 'progress' ? inProgress : tab === 'closed' ? finished : sessions;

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
          locations.length === 0 ? null : (
          <FormModal trigger="+ Open count" title="Open a count" size="md">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Ticked rooms are frozen as soon as you open the count. Nothing can be used, wasted, transferred or
            received into them until the count is committed or cancelled.
          </p>
          <CheckedForm rules={INVENTORY_COUNT_OPEN_RULES} action={openCountSessionAction} className="mt-3 space-y-3">
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="tab" value={tab} />
            <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {locations.map((l) => (
                <label key={l.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="locationIds" value={l.id} disabled={l.frozen} />
                  <span>{l.name}</span>
                  {l.frozen && (
                    <span className="rounded bg-warning-soft px-1.5 py-0.5 text-xs text-warning-ink">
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
              <Field label="Note (optional)" span="wide" className="text-xs text-neutral-600 dark:text-neutral-400">
                <Input name="note" className="mt-1 block w-full" />
              </Field>
            </FormGrid>
            <DialogActions>
              <Button type="submit" variant="primary">
                Open count
              </Button>
            </DialogActions>
          </CheckedForm>
          </FormModal>
          )
        }
      />
      <LinkRowBar>
        <Link data-screen-return href="/inventory" className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      {locations.length === 0 && <p className="text-sm text-warning-ink">This store has no active rooms yet.</p>}

      <StoreBar stores={stores} storeId={storeId} basePath="/inventory/counts" params={{ tab }} />
      <Tabs
        basePath="/inventory/counts"
        params={{ store: storeId }}
        label="Count sessions"
        current={tab}
        attentionWords="counting now"
        items={[
          { key: 'all', label: 'All', count: sessions.length },
          { key: 'progress', label: 'In progress', count: inProgress.length, attention: inProgress.length },
          { key: 'closed', label: 'Finished', count: finished.length },
        ]}
      />

      {sessions.length === 0 ? (
        <EmptyState
          illustration="magnifier"
          title="No counts recorded for this store"
          body="Open a count with Open count, tick the rooms to freeze, and the resulting lines will appear here."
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
            { key: 'status', header: 'Status', phoneRight: true, cell: (x) => <Badge tone={statusTone(x.status)} label={STATUS_LABEL[x.status] ?? x.status} /> },
            { key: 'on', header: 'Counted on', cell: (x) => <span className="tabular-nums">{formatBusinessDayLong(x.countedOn)}</span> },
            { key: 'lines', header: 'Lines', numeric: true, cell: (x) => x.lineCount },
            { key: 'opened', header: 'Opened', cell: (x) => <span className="text-xs text-muted">{x.openedByName} · {when(x.openedAt)}</span> },
            { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (x) => <OpenLink href={`/inventory/counts/${x.id}`} label="Open" name={x.locations.map((l) => l.name).join(', ') || 'count'} /> },
          ]}
        />
      )}
    </Page>
  );
}
