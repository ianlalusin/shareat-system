import Link from 'next/link';
import { cookies } from 'next/headers';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { Banner, FlashBanner, PageHeader, RememberStore, StorePicker, Tabs, Toolbar } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { isUuid, storesInScope, withOrgPrincipal } from './lib';

/** The cookie that remembers the last store looked at on the menu. */
const LAST_STORE_COOKIE = 'menu_store';
import { loadOnePage, readTab, TABS, TAB_LABEL, type MenuTab } from './one-page-data';
import { FlavoursTab } from './FlavoursTab';
import { ITEM_SHOWS, ITEM_SHOW_LABEL, itemMatchesShow, type ItemShow } from './items-helpers';
import { ItemsTab } from './ItemsTab';
import { PackagesTab } from './PackagesTab';
import { RefillsTab } from './RefillsTab';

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
const TODAY: Record<Exclude<MenuTab, 'packages' | 'refills' | 'flavours' | 'items'>, { href: (storeId: string) => string; words: string }> = {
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
  const tabItems = TABS.map((t) => ({ key: t, label: TAB_LABEL[t], count: data.counts[t], attention: data.setupCounts[t] }));

  const beforeSearch = data.packages.filter((p) => show === 'all' || (show === 'on' && p.on) || (show === 'off' && !p.on) || (show === 'needs' && p.status === 'needs_setup'));
  const rows = beforeSearch.filter((p) => matchesQuery(q, p.name));
  const refillRows = data.refills.filter((r) => (show === 'all' || (show === 'on' && r.on) || (show === 'off' && !r.on) || (show === 'needs' && r.status === 'needs_setup')) && matchesQuery(q, r.name));
  const itemShow: ItemShow = ITEM_SHOWS.find((s) => s === sp.show) ?? 'all';
  const itemRows = data.items.filter((r) => itemMatchesShow(r, itemShow) && matchesQuery(q, `${r.name} ${r.categoryName}`));
  const flavourRows = data.flavours.filter((f) => (show === 'all' || (show === 'on' && f.on) || (show === 'off' && !f.on) || (show === 'needs' && f.setupWords !== null)) && matchesQuery(q, f.name));
  const chipsFor = (t: MenuTab) => (t === 'items' ? ITEM_SHOWS.map((s) => ({ key: s, label: ITEM_SHOW_LABEL[s], href: here(t, `${s === 'all' ? '' : `&show=${s}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`) })) : SHOWS.map((s) => ({ key: s, label: SHOW_LABEL[s], href: here(t, `${s === 'all' ? '' : `&show=${s}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`) })));

  return (
    <Page density="table" className="space-y-4 max-sm:pb-20">
      <RememberStore storeId={data.storeId} cookie={LAST_STORE_COOKIE} path="/menu" />
      <PageHeader
        wrapActions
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

      <StorePicker stores={stores} currentId={data.storeId} basePath="/menu" params={{ tab }} />

      <Tabs basePath="/menu" params={{ store: data.storeId }} items={tabItems} current={tab} label="Menu sections" />

      {tab === 'packages' || tab === 'refills' || tab === 'flavours' || tab === 'items' ? (
        <section className="space-y-2" aria-label={TAB_LABEL[tab]}>
          <Toolbar
            hidden={{ store: data.storeId, tab, ...((tab === 'items' ? itemShow : show) !== 'all' ? { show: tab === 'items' ? itemShow : show } : {}) }}
            q={q}
            noun={tab === 'packages' ? 'packages' : tab === 'refills' ? 'refills' : tab === 'flavours' ? 'flavours' : 'items'}
            show={tab === 'items' ? itemShow : show}
            chips={chipsFor(tab)}
            {...(data.canManage && (tab === 'packages' || tab === 'refills') ? { addHref: tab === 'packages' ? '/menu/catalogue' : '/menu/catalogue?type=refill', addLabel: tab === 'packages' ? 'Add package' : 'Add refill' } : {})}
          />
          {q && (tab === 'packages' ? rows : tab === 'refills' ? refillRows : tab === 'flavours' ? flavourRows : itemRows).length === 0 && (
            <p className="text-sm text-muted">
              {`Nothing matches "${q}". `}
              <Link href={clearSearchHref('/menu', { store: data.storeId, tab, show: (tab === 'items' ? itemShow : show) === 'all' ? undefined : tab === 'items' ? itemShow : show })} className={NAV_LINK}>
                Clear search
              </Link>
            </p>
          )}
          {tab === 'packages' ? (
            <PackagesTab data={data} rows={rows} openEdit={sp.edit && isUuid(sp.edit) ? sp.edit : null} />
          ) : tab === 'refills' ? (
            <RefillsTab data={data} rows={refillRows} openEdit={sp.edit && isUuid(sp.edit) ? sp.edit : null} />
          ) : tab === 'flavours' ? (
            <FlavoursTab data={data} rows={flavourRows} hasAny={data.flavours.length > 0} />
          ) : (
            <ItemsTab data={data} rows={itemRows} />
          )}
          {(tab === 'packages' || tab === 'items') && <p className="text-xs text-muted">Price edits save on Enter and show on the tablets within a minute.</p>}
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
