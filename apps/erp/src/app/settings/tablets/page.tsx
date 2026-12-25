import { storeListScope } from '../../../lib/store-scope';
import { withFlash } from '../../../lib/flash';
import { staffStoresFor } from '../../staff/lib';
import { loadTabletsPage } from './lib';
import { StoreCard } from './StoreCard';
import { Page } from '@/components/shell/Page';
import { Banner, FlashBanner } from '@/components/ui';

export const metadata = { title: 'Tablets — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  ok?: string;
  error?: string;
  store?: string;
}

/**
 * `/settings/tablets`. T-667 S5 (Ian, 30 Nov 2026: "1 page for everything about the tablet device"). Replaces `/settings/pos-tablet` and its approval logins.
 *
 * One card per store the viewer may set tablets up at (`pair_pos_tablet`, store-scoped): its tablets (a table: No., Name, POS switch, Last used, Edit, Remove), who can sign in on them (Employee ID big, PIN
 * status, Issue PIN), and Add tablet (T-766 S1: a QR shown here, scanned by the tablet, approved here). Cash registers and earlier tablets sit under Advanced.
 * Every read is gated at its own store (see `lib.ts`); every write checks again at the store it resolves.
 */
export default async function TabletsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-771 S2: the cards follow the top bar (one store, or All stores).
  const scope = await storeListScope('/settings/tablets', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  const held = await staffStoresFor(actor, ['pair_pos_tablet']);
  const stores = storeId ? held.filter((s) => s.id === storeId) : held;
  const view = await loadTabletsPage(actor, stores);

  return (
    <Page
      density="table"
      title="Tablets"
      description="The tablets in each store, and who can sign in on them. Staff sign in with their Employee ID and PIN. To link a tablet, press Add tablet here and scan the code with the tablet. Switch Stockroom on for a phone that counts goods into rooms."
    >
      <FlashBanner full flash={sp} />
      {view.stores.length === 0 ? (
        <Banner full tone="warning">You do not manage any store, so there is no tablet here for you to see.</Banner>
      ) : (
        view.stores.map((v) => <StoreCard key={v.store.id} view={v} canClearLock={view.canClearLock} viewerId={view.viewerId} />)
      )}
    </Page>
  );
}
