import Link from 'next/link';
import { requirePageAccess } from '@/lib/page-access';
import { navHrefAllowed } from '@/lib/route-capability';
import { withFlash } from '@/lib/flash';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { heldCapabilities } from '@shareat/auth';
import { MENU_CATEGORY_RULES, MENU_ITEM_ADD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { Banner, ConfirmDestructive, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, PageHeader, Select, Tabs, Toolbar, EmptyNote } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { typedFor } from '@/lib/keep-typing';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { KITCHEN_STATION_EDIT } from '../admin/stores/typed-forms';
import { MENU_CATEGORY } from './typed-forms';
import { copyChoicesFor } from '../copy-from-store/lib';
import { countPackageRefillVariantsNeedingNoStock, isUuid, listCategories, listOverviewItems, storesInScope, withOrgPrincipal } from './lib';
import { createCategoryAction, createItemAction, setNoStockForPackagesAndRefillsAction } from './actions';
import { AddItemFields } from './AddItemFields';
import { CAT_SHOWS, CAT_SHOW_LABEL, CategoriesTab, itemsForShow, type CatShow } from './CategoriesTab';

const BAR_CLEARANCE = 'max-sm:pb-20'; // spacing-ok: clearance above the phone bottom bar
import { loadOnePage, readTab, TAB_LABEL, type MenuTab } from './one-page-data';
import { FlavoursTab } from './FlavoursTab';
import { HoursTab } from './HoursTab';
import { KitchenTab } from './KitchenTab';
import { routingOrder } from './hours-kitchen-helpers';
import { ITEM_SHOWS, ITEM_SHOW_LABEL, itemMatchesShow, type ItemShow } from './items-helpers';
import { ItemsTab } from './ItemsTab';
import { PackagesTab } from './PackagesTab';
import { SaleStockNotice } from './SaleStockNotice';
import { RefillsTab } from './RefillsTab';

export const metadata = { title: 'Menu - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  q?: string;
  show?: string;
  edit?: string;
  /** The one-use token every redirect adds. */
  f?: string;
  /** T-680: the + Item window opens on arrival with this type (the Add package / Add refill buttons). */
  add?: string;
}

const SHOWS = ['all', 'on', 'needs', 'off'] as const;
type Show = (typeof SHOWS)[number];
const SHOW_LABEL: Record<Show, string> = {
  all: 'All',
  on: 'On now',
  needs: 'Needs setup',
  off: 'Off',
};

export default async function MenuPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/menu');
  if (refusal) return refusal;

  // T-771 S3: the store is the top bar's (`?store=` wins for one load). When the top-bar store is not one this viewer's menu covers, that is one honest sentence, never the first store.
  const stores = await withOrgPrincipal(actor.orgId, (tx) => storesInScope(tx, actor));
  const viewing = stores.length > 0 ? await viewingStoreFor(actor, sp.store, stores) : null;
  if (viewing && 'refusal' in viewing) return viewing.refusal;
  const loaded = await withOrgPrincipal(actor.orgId, async (tx) => {
    const store = viewing ? stores.find((s) => s.id === viewing.storeId) : undefined;
    if (!store) return { stores, data: null, copyStores: null, extra: null };
    const data = await loadOnePage(tx, actor, store, stores);
    // The administrator's "Copy from another store" window sits on the Hours and Kitchen stations tabs (the domain and a PIN gate the write; this is presentation).
    const copyStores = data.canKitchen && (readTab(sp.tab) === 'hours' || readTab(sp.tab) === 'kitchen') ? await copyChoicesFor(tx, actor, store.id) : null;
    // T-680: what the old catalogue page read: who may add/retire, the categories, every item with its stock-rule and offered-here flags, and the T-648 count.
    const held = await heldCapabilities(tx, actor);
    const categories = await listCategories(tx, actor.orgId);
    const overview = await listOverviewItems(tx, actor.orgId, store.id);
    const needNoStock = held.has('set_menu_depletion') ? await countPackageRefillVariantsNeedingNoStock(tx, actor.orgId) : 0;
    return { stores, data, copyStores, extra: { held, categories, overview, needNoStock } };
  });
  const { data, copyStores, extra } = loaded;
  const tab = readTab(sp.tab);

  if (!data || !extra) {
    return (
      <Page density="table">
        <PageHeader title="Menu" description="What each store sells, at what price, and where it is cooked." />
        <p className="text-sm text-muted">You are not set up at any store yet, so there is no menu to show.</p>
      </Page>
    );
  }

  const q = readQ(sp.q);
  const show: Show = SHOWS.find((s) => s === sp.show) ?? 'all';
  const catShow: CatShow = CAT_SHOWS.find((s) => s === sp.show) ?? 'all';
  const catName = new Map(extra.categories.map((c) => [c.id, c.name]));
  const catRows = itemsForShow(extra.overview, catShow).filter((i) => matchesQuery(q, i.name, catName.get(i.categoryId), ...i.variantLabels));
  const canAddItem = extra.held.has('add_menu_item');
  const showLinks = navHrefAllowed('/prices', extra.held) || data.canManage || navHrefAllowed('/menu/requests', extra.held);
  const addType = sp.add === 'package' || sp.add === 'refill' ? sp.add : null;
  const here = (t: MenuTab, extra = ''): string => `/menu?store=${data.storeId}&tab=${t}${extra}`;
  const topTab: 'packages' | 'items' | 'hours' = tab === 'packages' || tab === 'refills' ? 'packages' : tab === 'items' ? 'items' : 'hours';
  const topTabItems = [
    {
      key: 'packages',
      label: 'Packages',
      count: (data.counts.packages ?? 0) + (data.counts.refills ?? 0),
      attention: data.setupCounts.packages + data.setupCounts.refills,
    },
    {
      key: 'items',
      label: 'À la carte',
      count: data.counts.items,
      attention: data.setupCounts.items,
    },
    {
      key: 'hours',
      label: 'Setup',
      count: (data.counts.hours ?? 0) + (data.counts.kitchen ?? 0) + (data.counts.flavours ?? 0) + (data.counts.categories ?? 0),
      attention: data.setupCounts.hours + data.setupCounts.kitchen + data.setupCounts.flavours + data.setupCounts.categories,
    },
  ];
  const subTabsFor = (keys: readonly MenuTab[]) => keys.map((t) => ({ key: t, label: TAB_LABEL[t], count: data.counts[t], attention: data.setupCounts[t] }));

  const beforeSearch = data.packages.filter((p) => show === 'all' || (show === 'on' && p.on) || (show === 'off' && !p.on) || (show === 'needs' && p.status === 'needs_setup'));
  const rows = beforeSearch.filter((p) => matchesQuery(q, p.name));
  const refillRows = data.refills.filter((r) => (show === 'all' || (show === 'on' && r.on) || (show === 'off' && !r.on) || (show === 'needs' && r.status === 'needs_setup')) && matchesQuery(q, r.name));
  const itemShow: ItemShow = ITEM_SHOWS.find((s) => s === sp.show) ?? 'all';
  const itemRows = data.items.filter((r) => itemMatchesShow(r, itemShow) && matchesQuery(q, `${r.name} ${r.categoryName}`));
  const flavourRows = data.flavours.filter((f) => (show === 'all' || (show === 'on' && f.on) || (show === 'off' && !f.on) || (show === 'needs' && f.setupWords !== null)) && matchesQuery(q, f.name));
  const routeRows = routingOrder(data.routing.filter((r) => (show === 'all' || (show === 'needs' && r.stationId === null) || (show === 'on' && r.stationId !== null)) && matchesQuery(q, `${r.name} ${r.categoryName}`)));
  const typedCategories = Object.fromEntries(extra.categories.map((c) => [c.id, typedFor(sp, MENU_CATEGORY, c.id, actor.personId)]));
  const typedStations = Object.fromEntries(data.stationRows.map((st) => [st.id, typedFor(sp, KITCHEN_STATION_EDIT, st.id, actor.personId)]));
  const KITCHEN_CHIPS = [
    { key: 'all', label: 'All' },
    { key: 'needs', label: 'Needs a station' },
    { key: 'on', label: 'Has a station' },
  ] as const;
  const chipsFor = (t: MenuTab) =>
    t === 'kitchen'
      ? KITCHEN_CHIPS.map((c) => ({
          key: c.key,
          label: c.label,
          href: here(t, `${c.key === 'all' ? '' : `&show=${c.key}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
        }))
      : t === 'categories'
        ? CAT_SHOWS.map((s) => ({
            key: s,
            label: CAT_SHOW_LABEL(data.storeName)[s],
            href: here(t, `${s === 'all' ? '' : `&show=${s}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
          }))
      : t === 'items'
        ? ITEM_SHOWS.map((s) => ({
            key: s,
            label: ITEM_SHOW_LABEL[s],
            href: here(t, `${s === 'all' ? '' : `&show=${s}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
          }))
        : SHOWS.map((s) => ({
            key: s,
            label: SHOW_LABEL[s],
            href: here(t, `${s === 'all' ? '' : `&show=${s}`}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
          }));

  return (
    <Page density="table" className={`space-y-4 ${BAR_CLEARANCE}`}>
      <PageHeader
        wrapActions
        title="Menu"
        description="What each store sells, at what price, and where it is cooked."
        actions={
          data.canManage || canAddItem ? (
          <>
            {data.canManage && (
              <FormModal trigger="+ Category" title="Add category" size="sm">
                <CheckedForm rules={MENU_CATEGORY_RULES} action={createCategoryAction} className="space-y-4">
                  <FormGrid layout="fields">
                    <Field label="Name" width="name" rule={MENU_CATEGORY_RULES.name}>
                      <Input {...nativeAttrs(MENU_CATEGORY_RULES.name)} />
                    </Field>
                  </FormGrid>
                  <DialogActions>
                    <SubmitButton variant="primary">
                      Save
                    </SubmitButton>
                  </DialogActions>
                </CheckedForm>
              </FormModal>
            )}
            {canAddItem && (
              <FormModal trigger="+ Item" title="Add item" size="md" defaultOpen={addType !== null}>
                <CheckedForm rules={MENU_ITEM_ADD_RULES} action={createItemAction} className="space-y-4">
                  <input type="hidden" name="tab" value={tab} />
                  <input type="hidden" name="store" value={data.storeId} />
                  <FormGrid layout="fields">
                    <AddItemFields initialType={addType ?? 'a_la_carte'}>
                      <Field label="Category" width="name" rule={MENU_ITEM_ADD_RULES.categoryId}>
                        <Select {...nativeAttrs(MENU_ITEM_ADD_RULES.categoryId)}>
                          {extra.categories
                            .filter((c) => c.status === 'active')
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                        </Select>
                      </Field>
                    </AddItemFields>
                    <Field label="Name" width="name" rule={MENU_ITEM_ADD_RULES.name}>
                      <Input {...nativeAttrs(MENU_ITEM_ADD_RULES.name)} />
                    </Field>
                    <Field label="Description (optional)" width="long">
                      <Input name="description" />
                    </Field>
                  </FormGrid>
                  <DialogActions>
                    <SubmitButton variant="primary">
                      Save
                    </SubmitButton>
                  </DialogActions>
                </CheckedForm>
              </FormModal>
            )}
          </>
          ) : undefined
        }
      />
      {showLinks && (
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {navHrefAllowed('/prices', extra.held) && (
          <Link href="/prices" className={NAV_LINK}>
            Prices
          </Link>
        )}
        {data.canManage && (
          <Link href="/menu/arrange" className={NAV_LINK}>
            Arrange order
          </Link>
        )}
        {navHrefAllowed('/menu/requests', extra.held) && (
          <Link href="/menu/requests" className={NAV_LINK}>
            Request an item
          </Link>
        )}
      </div>
      )}
      <FlashBanner flash={sp} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}

      {/* T-648 (moved from the catalogue): package and refill usage is hand-entered, so a sale of them should take nothing from stock. Only for who may set rules, only when some still do. */}
      {extra.held.has('set_menu_depletion') && extra.needNoStock > 0 && (
        <form action={setNoStockForPackagesAndRefillsAction} className="flex flex-wrap items-center gap-4 rounded-[14px] border border-surface-border p-4 text-sm">
          <input type="hidden" name="tab" value={tab} />
          <input type="hidden" name="store" value={data.storeId} />
          <p className="min-w-0 flex-1">
            <strong>
              {extra.needNoStock} package and refill {extra.needNoStock === 1 ? 'variant still uses' : 'variants still use'} stock.
            </strong>{' '}
            Their usage is entered by hand, so a sale should use no stock.
          </p>
          <ConfirmDestructive
            tier="confirm"
            quiet
            label="Set all to Uses no stock"
            shortLabel="Set all"
            consequence={`Sets ${extra.needNoStock} package and refill ${extra.needNoStock === 1 ? 'variant' : 'variants'} to Uses no stock, from now. A sale of them takes nothing from stock; only the usage you enter counts. You can change any item back on its page.`}
          />
        </form>
      )}
      <SaleStockNotice status={data.saleStock} storeId={data.storeId} storeName={data.storeName} canManageStores={data.canManageStores} />

      <Tabs basePath="/menu" params={{ store: data.storeId }} items={topTabItems} current={topTab} label="Menu sections" />
      {topTab === 'packages' && (
        <Tabs basePath="/menu" params={{ store: data.storeId }} items={subTabsFor(['packages', 'refills'])} current={tab} label="Packages sections" />
      )}
      {topTab === 'hours' && (
        <Tabs basePath="/menu" params={{ store: data.storeId }} items={subTabsFor(['hours', 'kitchen', 'flavours', 'categories'])} current={tab} label="Setup sections" />
      )}

      {tab === 'hours' ? (
        <section className="space-y-2" aria-label={TAB_LABEL[tab]}>
          <HoursTab data={data} copyStores={copyStores} />
        </section>
      ) : (
        <>
          <section className="space-y-2" aria-label={TAB_LABEL[tab]}>
            <Toolbar
              hidden={{
                store: data.storeId,
                tab,
                ...((tab === 'items' ? itemShow : tab === 'categories' ? catShow : show) !== 'all' ? { show: tab === 'items' ? itemShow : tab === 'categories' ? catShow : show } : {}),
              }}
              q={q}
              noun={tab === 'categories' ? 'categories and items' : tab === 'packages' ? 'packages' : tab === 'refills' ? 'refills' : tab === 'flavours' ? 'flavours' : 'items'}
              show={tab === 'items' ? itemShow : tab === 'categories' ? catShow : show}
              chips={chipsFor(tab)}
              {...(canAddItem && (tab === 'packages' || tab === 'refills')
                ? {
                    addHref: `/menu?store=${data.storeId}&add=${tab === 'packages' ? 'package' : 'refill'}`,
                    addLabel: tab === 'packages' ? 'Add package' : 'Add refill',
                  }
                : {})}
            />
            {q && (tab === 'categories' ? catRows : tab === 'packages' ? rows : tab === 'refills' ? refillRows : tab === 'flavours' ? flavourRows : tab === 'kitchen' ? routeRows : itemRows).length === 0 && (
              <EmptyNote
                action={
                  <Link
                    href={clearSearchHref('/menu', {
                      store: data.storeId,
                      tab,
                      show: (tab === 'items' ? itemShow : tab === 'categories' ? catShow : show) === 'all' ? undefined : tab === 'items' ? itemShow : tab === 'categories' ? catShow : show,
                    })}
                    className={NAV_LINK}
                  >
                    Clear search
                  </Link>
                }
              >
                {`Nothing matches "${q}".`}
              </EmptyNote>
            )}
            {tab === 'packages' ? (
              <PackagesTab data={data} rows={rows} openEdit={sp.edit && isUuid(sp.edit) ? sp.edit : null} />
            ) : tab === 'refills' ? (
              <RefillsTab data={data} rows={refillRows} openEdit={sp.edit && isUuid(sp.edit) ? sp.edit : null} />
            ) : tab === 'flavours' ? (
              <FlavoursTab data={data} rows={flavourRows} hasAny={data.flavours.length > 0} />
            ) : tab === 'categories' ? (
              <CategoriesTab categories={extra.categories} allItems={extra.overview} rows={catRows} q={q} canManage={data.canManage} typed={typedCategories} refusal={sp.error ?? null} redirectToken={sp.f ?? ''} storeId={data.storeId} />
            ) : tab === 'kitchen' ? (
              <KitchenTab data={data} rows={routeRows} copyStores={copyStores} typedStations={typedStations} />
            ) : (
              <ItemsTab data={data} rows={itemRows} moveTo={extra.categories.filter((c) => c.status === 'active').map((c) => ({ id: c.id, name: c.name }))} />
            )}
            {tab === 'packages' && <p className="text-xs text-muted">Price edits save on Enter and show on the tablets within a minute.</p>}
          </section>
        </>
      )}
      {!data.canPrice && <p className="text-sm text-muted">{`You can see what ${data.storeName} sells but not change prices.`}</p>}
    </Page>
  );
}
