import { storePageScope } from '@/lib/store-scope';
import { Page } from '@/components/shell/Page';
import { EmptyState, FlashBanner } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import Link from 'next/link';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { readQ } from '@/lib/search';
import { loadOnlineOrdering } from './lib';
import { SettingsSection } from './SettingsSection';
import { ShopSection } from './ShopSection';
import { ONLINE_ORDERING_EDIT } from './typed-forms';

export const metadata = { title: 'Online ordering — Shareat System' };
export const dynamic = 'force-dynamic';

const DESCRIPTION = 'The website shop at this store: when it takes orders, pickup and delivery, and what customers see.';

/**
 * `/settings/online-ordering` - T-778 WO-6a. The store is the top bar's. The company-wide limits stay on Business rules and are linked, not copied.
 * Gate: `manage_online_ordering` (route-capability); every read and write authorizes it again inside the domain function.
 */
export default async function OnlineOrderingPage({ searchParams }: { searchParams: Promise<{ store?: string; q?: string }> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/settings/online-ordering', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  if (!storeId) {
    return (
      <Page density="table" title="Online ordering" description={DESCRIPTION}>
        <EmptyState illustration="store" title="No stores yet" body="Create a store under Stores first." />
      </Page>
    );
  }
  const view = await loadOnlineOrdering(actor, storeId);
  return (
    <Page density="table" title="Online ordering" description={DESCRIPTION}>
      <FlashBanner flash={sp} />
      <SettingsSection storeId={storeId} settings={view.settings} canWallet={view.canWallet} typed={typedFor(sp, ONLINE_ORDERING_EDIT, storeId, actor.personId)} errorText={sp.error} />
      <p className="text-sm text-muted">
        How long an unpaid order waits, how long orders are kept and the order limits are the same for every store
        {view.canBusinessRules ? (
          <>
            {': '}
            <Link href="/settings/business-rules" className={NAV_LINK}>
              Business rules
            </Link>
          </>
        ) : (
          ', set on Business rules by an admin.'
        )}
      </p>
      <ShopSection storeId={storeId} rows={view.shop} q={readQ(sp.q)} />
    </Page>
  );
}
