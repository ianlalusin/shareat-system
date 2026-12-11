import Link from 'next/link';
import { cookies } from 'next/headers';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { KeepParams, NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { RememberStore, Select, StorePicker } from '@/components/ui';
import { ACTIVE_STORE_COOKIE } from '@/lib/active-store';
import { clearSearchHref, readQ } from '@/lib/search';
import { storePageScope } from '@/lib/store-scope';
import { requireSession } from '../../../lib/session';
import { loadItemsAtStore } from './lib';
import { arrangeTickRows, parseShow, parseStatus, SHOWS, SHOW_LABEL, STATUSES, STATUS_LABEL } from './rows';
import { TickTable } from './TickTable';

export const metadata = { title: 'Items at this store — Shareat System' };
export const dynamic = 'force-dynamic';

const ROUTE = '/items/at-store';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_YOUR_STORE = "You don't work at this store."; // the same sentence the domain refuses with
const TITLE = 'Items at this store';
const DESCRIPTION = 'Tick what this store buys from suppliers, sells à la carte and sells to other stores. Each tick saves at once. The company default stays on the item page.';

export default async function ItemsAtStorePage({ searchParams }: { searchParams: Promise<{ store?: string; q?: string; show?: string; status?: string }> }) {
  const sp = await searchParams;
  await requireSession(ROUTE);
  // The route gate (manage_items) and the stores this person may open; a refusal is the page's own card.
  const scope = await storePageScope(ROUTE, undefined);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores } = scope;
  const requested = typeof sp.store === 'string' && UUID.test(sp.store) ? sp.store : undefined;
  const remembered = (await cookies()).get(ACTIVE_STORE_COOKIE)?.value;
  const storeId = requested ?? stores.find((s) => s.id === remembered)?.id ?? scope.storeId;
  const q = readQ(sp.q);
  const show = parseShow(sp.show);
  const status = parseStatus(sp.status);

  const data = await loadItemsAtStore(actor, storeId, { q, show, status });
  const here = (over: { show?: string }): string => {
    const p = new URLSearchParams({ store: storeId });
    const s = over.show ?? show;
    if (s !== 'all') p.set('show', s);
    if (status !== 'active') p.set('status', status);
    if (q) p.set('q', q);
    return `${ROUTE}?${p.toString()}`;
  };

  return (
    <Page density="table" title={TITLE} description={DESCRIPTION}>
      {/* busiest-first: the table is the page; the store picker and filters are one thin row above it. */}
      <div className="min-w-0 space-y-4">
        <StorePicker stores={stores} currentId={storeId} basePath={ROUTE} params={{ ...(show !== 'all' ? { show } : {}), ...(status !== 'active' ? { status } : {}) }} />
        {!data.held ? (
          <p className="rounded-lg border border-surface-border bg-surface p-4 text-sm" role="alert">{NOT_YOUR_STORE}</p>
        ) : (
          <>
            <RememberStore storeId={storeId} cookie={ACTIVE_STORE_COOKIE} path="/" />
            <nav aria-label="Show" className="flex flex-wrap gap-2 text-sm">
              {SHOWS.map((s) => (
                <Link
                  key={s}
                  href={here({ show: s })}
                  aria-current={s === show ? 'true' : undefined}
                  className={`inline-flex min-h-11 items-center rounded-full border px-4 font-semibold ${s === show ? 'border-ink bg-ink text-surface' : 'border-surface-border hover:bg-canvas'}`}
                >
                  {SHOW_LABEL[s]}
                </Link>
              ))}
            </nav>
            <FilterRow submitLabel="Search">
              <SearchBox q={q} placeholder="Name, code, category…" />
              <label className="flex flex-col gap-2 text-sm text-neutral-600 dark:text-neutral-400">
                Status
                <Select name="status" defaultValue={status}>
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                  ))}
                </Select>
              </label>
              <KeepParams params={{ store: storeId, show: show === 'all' ? undefined : show }} />
            </FilterRow>
            <SearchCount q={q} shown={data.rows.length} total={data.total} />
            {data.rows.length === 0 ? (
              q ? (
                <NoMatches q={q} clearHref={clearSearchHref(ROUTE, { store: storeId, show: show === 'all' ? undefined : show, status: status === 'active' ? undefined : status })} />
              ) : (
                <p className="text-sm text-muted">No items to show here.</p>
              )
            ) : (
              <TickTable key={storeId} storeId={storeId} rows={arrangeTickRows(data.rows)} />
            )}
          </>
        )}
      </div>
    </Page>
  );
}
