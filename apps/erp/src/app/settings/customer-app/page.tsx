import { requirePageAccess } from '../../../lib/page-access';
import { storePageScope } from '@/lib/store-scope';
import { Page } from '@/components/shell/Page';
import { EmptyState, FlashBanner } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { listStores, loadCustomerApp } from './lib';
import { StoreSwitchSection } from './StoreSwitchSection';
import { BannersSection } from './BannersSection';
import { TableCodesSection } from './TableCodesSection';
import { LobbySection } from './LobbySection';
import { ReviewLinkSection } from './ReviewLinkSection';
import { DINER_BANNER_EDIT, DINER_REVIEW_LINK_EDIT, DINER_STORE_SWITCH_EDIT, LOBBY_SETTINGS_EDIT } from './typed-forms';

export const metadata = { title: 'Customer app — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
}

/**
 * `/settings/customer-app` - T-727 (diner app C6). Ian, 14 Dec 2026: "all the control is on erp".
 *
 * ONE home for the diner app's controls at the store chosen in the top bar (no page-level store picker): the store's switch, its promo banners and its live table codes. The
 * company-wide rules (`customer.app_enabled`, `customer.join_code_hours`) stay in Business rules and the refill pacing stays on Refill rules: both are linked, not copied.
 * Gate: `manage_customer_app` (route-capability); every write authorizes it again inside the domain function.
 *
 * busiest-first: the store's table codes are what staff reach for mid-service, but the page is three short stacked panels (a read-only summary rail first, then the two
 * records that are edited), so it is exempt from the split-layout order rule; the switch, the thing every visit starts with, is first.
 */
export default async function CustomerAppPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-771 S1: the page shows the top-bar store, or says it cannot (stores = where this viewer holds the route's word).
  const scope = await storePageScope('/settings/customer-app', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  const description = 'The phone ordering app for diners at this store: switch it on, set its lobby check-in, show a promo banner, and end a table code.';
  if (!storeId) {
    return (
      <Page density="table" title="Customer app" description={description}>
        <EmptyState illustration="magnifier" title="No stores yet" body="Create a store under Stores first. The customer app is set up per store." />
      </Page>
    );
  }
  const store = stores.find((s) => s.id === storeId);
  const view = await loadCustomerApp(actor, storeId);
  return (
    <Page density="table" title="Customer app" description={description}>
      <FlashBanner flash={sp} />
      <StoreSwitchSection storeId={storeId} storeName={store?.name ?? 'this store'} view={view} typed={typedFor(sp, DINER_STORE_SWITCH_EDIT, storeId, actor.personId)} />
      <LobbySection storeId={storeId} lobby={view.lobby} canManage={view.canManage} typed={typedFor(sp, LOBBY_SETTINGS_EDIT, storeId, actor.personId)} />
      <BannersSection
        storeId={storeId}
        banners={view.banners}
        typedOf={Object.fromEntries(view.banners.map((b) => [b.id, typedFor(sp, DINER_BANNER_EDIT, b.id, actor.personId)]))}
      />
      <ReviewLinkSection storeId={storeId} view={view} typed={typedFor(sp, DINER_REVIEW_LINK_EDIT, storeId, actor.personId)} />
      <TableCodesSection storeId={storeId} codes={view.codes} />
    </Page>
  );
}
