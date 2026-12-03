import Link from 'next/link';
import { cookies } from 'next/headers';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, Banner, Button, FlashBanner, Input, SectionTabs } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { isUuid, storesInScope, withOrgPrincipal } from './lib';
import { loadOnePage, readTab, TABS, TAB_LABEL, type MenuTab } from './one-page-data';
import { LAST_STORE_COOKIE, RememberStore } from './RememberStore';

export const metadata = { title: 'Menu - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  q?: string;
  show?: string;
  edit?: string;
}

/** Tabs whose screens arrive in later slices: for now each says so in one line and links to the page that does the job today. */
const TODAY: Record<Exclude<MenuTab, 'packages'>, { href: (storeId: string) => string; words: string }> = {
  refills: { href: () => '/menu/catalogue?type=refill', words: 'Refills are still set on the items page.' },
  flavours: { href: () => '/menu/flavours', words: 'The flavour list is still on its own page.' },
  items: { href: (s) => `/menu/stores/${s}`, words: 'À la carte items and add-ons are still on the "What a store sells" page.' },
  hours: { href: () => '/menu/hours', words: 'Menu hours are still on their own page.' },
  kitchen: { href: () => '/kitchen', words: 'Kitchen stations are still on their own page.' },
};

const SHOWS = ['all', 'on', 'needs', 'off'] as const;
type Show = (typeof SHOWS)[number];
const SHOW_LABEL: Record<Show, string> = { all: 'All', on: 'On now', needs: 'Needs setup', off: 'Off' };

export default async function MenuPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/menu');
  if (refusal) return refusal;
  const remembered = (await cookies()).get(LAST_STORE_COOKIE)?.value;

  const loaded = await withOrgPrincipal(actor.orgId, async (tx) => {
    const stores = await storesInScope(tx, actor);
    const wanted = [sp.store, remembered].find((id) => id && isUuid(id) && stores.some((s) => s.id === id));
    const store = stores.find((s) => s.id === wanted) ?? stores[0];
    if (!store) return { stores, data: null };
    return { stores, data: await loadOnePage(tx, actor, store, stores) };
  });
  const { stores, data } = loaded;
  const tab = readTab(sp.tab);

  if (!data) {
    return (
      <Page density="table">
        <PageHeader title="Menu" description="What each store sells, at what price, and where it is cooked." />
        <p className="text-sm text-muted">You are not set up at any store yet, so there is no menu to show.</p>
      </Page>
    );
  }

  const q = readQ(sp.q);
  const show: Show = SHOWS.find((s) => s === sp.show) ?? 'all';
  const here = (t: MenuTab, extra = ''): string => `/menu?store=${data.storeId}&tab=${t}${extra}`;
  const tabItems = TABS.map((t) => {
    const n = data.counts[t];
    const need = data.setupCounts[t];
    return { href: here(t), label: `${TAB_LABEL[t]}${n === null ? '' : ` ${n}`}${need > 0 ? ` · ${need} needs setup` : ''}` };
  });

  const beforeSearch = data.packages.filter((p) => show === 'all' || (show === 'on' && p.on) || (show === 'off' && !p.on) || (show === 'needs' && p.status === 'needs_setup'));
  const rows = beforeSearch.filter((p) => matchesQuery(q, p.name));

  return (
    <Page density="table" className="space-y-4">
      <RememberStore storeId={data.storeId} />
      <PageHeader
        title="Menu"
        description="What each store sells, at what price, and where it is cooked."
        actions={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <Link href="/menu/catalogue" className={NAV_LINK}>
              All items and categories
            </Link>
            <Link href="/menu/requests" className={NAV_LINK}>
              Request an item
            </Link>
          </div>
        }
      />
      <FlashBanner flash={sp} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}

      {stores.length > 1 && (
        <nav aria-label="Store" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Store</span>
          {stores.map((s) =>
            s.id === data.storeId ? (
              <span key={s.id} aria-current="page" className="inline-flex min-h-11 items-center rounded-full bg-ink px-4 font-semibold text-surface">
                {s.name}
              </span>
            ) : (
              <Link key={s.id} href={`/menu?store=${s.id}&tab=${tab}`} className="inline-flex min-h-11 items-center rounded-full border border-surface-border px-4 font-semibold hover:bg-canvas">
                {s.name}
              </Link>
            ),
          )}
        </nav>
      )}

      <SectionTabs items={tabItems} current={here(tab)} label="Menu sections" />

      {tab === 'packages' ? (
        <section className="space-y-3" aria-label="Packages">
          <div className="flex flex-wrap items-center gap-2">
            <form method="get" className="flex min-w-0 flex-1 items-center gap-2">
              <input type="hidden" name="store" value={data.storeId} />
              <input type="hidden" name="tab" value="packages" />
              {show !== 'all' && <input type="hidden" name="show" value={show} />}
              <Input type="search" name="q" defaultValue={q} placeholder="Search packages" aria-label="Search packages" className="w-full max-w-72" />
              <Button type="submit" icon={null} variant="secondary">
                Search
              </Button>
            </form>
            <nav aria-label="Show" className="flex flex-wrap gap-1 text-sm">
              {SHOWS.map((s) => (
                <Link
                  key={s}
                  href={here('packages', `${s === 'all' ? '' : `&show=${s}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`)}
                  aria-current={s === show ? 'true' : undefined}
                  className={`inline-flex min-h-11 items-center rounded-full border px-3 font-semibold ${s === show ? 'border-ink bg-ink text-surface' : 'border-surface-border hover:bg-canvas'}`}
                >
                  {SHOW_LABEL[s]}
                </Link>
              ))}
            </nav>
            {data.canManage && (
              <Link href="/menu/catalogue" className={NAV_LINK}>
                Add package
              </Link>
            )}
          </div>
          {q && rows.length === 0 && (
            <p className="text-sm text-muted">
              {`Nothing matches "${q}". `}
              <Link href={clearSearchHref('/menu', { store: data.storeId, tab: 'packages', show: show === 'all' ? undefined : show })} className={NAV_LINK}>
                Clear search
              </Link>
            </p>
          )}
          {/* S1: the rows are read-only for now; S2 puts the price cell, kitchen select, switch and Edit window on them. */}
          <ul className="divide-y divide-surface-border">
            {rows.map((p) => (
              <li key={p.itemId} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="min-w-0 flex-1 font-semibold">{p.name}</span>
                <span className="text-xs text-muted">{p.hoursText}</span>
                {p.status === 'off' ? <Badge tone="closed" label="Off" /> : p.status === 'needs_setup' ? <Badge tone="warning" label={`Needs setup · ${p.problems.filter((x) => !x.info).length}`} /> : <Badge tone="success" label="Ready" />}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="text-sm">
          {TODAY[tab].words}{' '}
          <Link href={TODAY[tab].href(data.storeId)} className={NAV_LINK}>
            Open it
          </Link>
        </p>
      )}
      {!data.canPrice && <p className="text-sm text-muted">{`You can see what ${data.storeName} sells but not change prices.`}</p>}
    </Page>
  );
}
