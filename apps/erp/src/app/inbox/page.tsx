import Link from 'next/link';
import { listInbox } from '@shareat/domain';
import { requirePageAccess } from '../../lib/page-access';
import { withFlash } from '../../lib/flash';
import { withOrgPrincipal } from '../expenses/lib';
import { customerLabel, windowLabel } from './lib';
import { InboxLive } from './InboxLive';
import { Page } from '@/components/shell/Page';
import { Badge, EmptyState, FlashBanner } from '@/components/ui';
import { toBusinessDate } from '@shareat/core/datetime';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, lookupRange, monthRange, rangeInstants, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Inbox — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  ok?: string;
  error?: string;
  status?: string;
  q?: string;
  from?: string;
  to?: string;
  page?: string;
}

const FILTERS: readonly (readonly ['open' | 'done' | 'all', string])[] = [
  ['open', 'Open'],
  ['done', 'Done'],
  ['all', 'All'],
];

/**
 * `/inbox`. T-654 S1 (docs/tasks/654-social-inbox-and-sold-out.md). The customers writing to the connected Facebook pages, for the stores the person may answer for
 * (`reply_social_messages`, a store capability: the domain lists only the stores where the person holds it).
 */
export default async function InboxPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/inbox');
  if (refusal) return refusal;
  const status = sp.status === 'done' || sp.status === 'all' ? sp.status : 'open';
  // T-737 S4: 50 a page. Open conversations always show (they wait for an answer); finished ones open on this month; the box finds a customer by name.
  const month = monthRange(toBusinessDate());
  const lp = readListParams(sp, [], month);
  const { fromAt, toAt } = rangeInstants(lookupRange(lp, month));
  const paged = await withOrgPrincipal(actor.orgId, (tx) => listInbox(tx, actor, { status, page: lp.page, ...(lp.q ? { q: lp.q } : {}), ...(fromAt ? { fromAt } : {}), ...(toAt ? { toAt } : {}) }));
  const rows = paged.rows;

  return (
    <Page density="table" className="space-y-4" title="Inbox" description="Messages from customers on Facebook Messenger. An AI draft is suggested when it can be; nothing is sent until you press Send. Facebook lets us reply only within 24 hours of the customer's last message.">
      <FlashBanner flash={sp} />
      <InboxLive />
      <nav className="flex flex-wrap gap-2 text-sm" aria-label="Show conversations">
        {FILTERS.map(([key, label]) => (
          <Link
            key={key}
            href={`/inbox?status=${key}`}
            aria-current={key === status ? 'page' : undefined}
            className={
              key === status
                ? 'inline-flex min-h-11 items-center rounded-md border border-neutral-900 px-4 py-1 font-medium dark:border-neutral-100'
                : 'inline-flex min-h-11 items-center rounded-md border border-transparent px-4 py-1 text-neutral-600 hover:border-neutral-300 dark:text-neutral-400'
            }
          >
            {label}
          </Link>
        ))}
      </nav>
      {status === 'open' ? null : (
        <FilterRow>
          <input type="hidden" name="status" value={status} />
          <ListRangeFields from={lp.from} to={lp.to} q={lp.q} lookupLabel="Customer name" />
        </FilterRow>
      )}
      {rows.length === 0 ? (
        <EmptyState illustration="magnifier" title="No conversations" body={status === 'open' ? 'Nothing is waiting for an answer.' : lp.q ? 'No conversation matches that name.' : lp.from || lp.to ? 'No conversations in this date range.' : 'Nothing to show here.'} />
      ) : (
        <ul className="divide-y divide-surface-border rounded-xl border border-surface-border">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/inbox/${r.id}`} className="flex min-h-11 items-center gap-x-2 px-2 py-2 hover:bg-surface-muted">
                <span className="min-w-0 flex-1 truncate text-sm">
                  <span className="font-semibold">{customerLabel(r.displayName, r.externalUserId)}</span>
                  <span className="text-muted">
                    {' '}
                    {r.lastDirection === 'out' ? 'You: ' : ''}
                    {r.lastBody ?? 'No message yet'}
                  </span>
                </span>
                <span className="hidden shrink-0 text-xs text-muted sm:inline">{r.storeName}</span>
                <Badge tone={r.windowOpen ? (r.msLeft < 3 * 60 * 60 * 1000 ? 'warning' : 'success') : 'closed'} label={windowLabel(r.windowOpen, r.msLeft)} />
                {r.status === 'done' && <Badge tone="closed" label="Done" />}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <ListPager label="Conversations" page={paged.page} pageSize={paged.pageSize} total={paged.total} hrefFor={(p) => listHref('/inbox', { status, q: lp.q, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />
    </Page>
  );
}
