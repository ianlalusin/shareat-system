import Link from 'next/link';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { requirePageAccess } from '../../../lib/page-access';
import { createOrderAction } from './actions';
import { NewOrderForm } from './NewOrderForm';
import { typedFor } from '@/lib/keep-typing';
import { NEW_ORDER } from './typed-forms';
import { orderFormData, orderRegister, peso, today, tradeStoresFor, withOrgPrincipal } from './lib';
import { can } from '@shareat/auth';
import { StoreNotAvailable } from '../../../lib/page-access';
import { Page, PageHeader } from '@/components/shell/Page';
import { ChevronIcon } from '@/components/shell/icons';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox } from '@/components/SearchBox';
import { clearSearchHref } from '@/lib/search';
import { listHref, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, FlashBanner, FormModal, LinkRow, RowLink, EmptyState, Table, Th, Td, NumTd } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Trade orders — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  ok?: string;
  q?: string;
  /** T-737: the page of the register (50 a page). */
  page?: string;
  /** T-713: open the New trade order modal on arrival (the customer profile's door). */
  new?: string;
  /** T-713: preselect this customer in the modal; an id not in the list is ignored. */
  customer?: string;
}

export default async function TradeOrdersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/trade/orders');
  if (refusal) return refusal;
  // T-435 / bible row 353 - only the viewer's own stores; a forged ?store= is one sentence, never a quiet fallback.
  const stores = await tradeStoresFor(actor);
  if (sp.store && !stores.some((s) => s.id === sp.store)) return <StoreNotAvailable />;
  // T-771 S1: the top-bar store, or one honest sentence when this viewer does not hold this page's word there.
  const vs = await viewingStoreFor(actor, sp.store, stores);
  if ('refusal' in vs) return vs.refusal;
  const storeId = vs.storeId;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Trade orders</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  // T-645 / T-737: customer, document reference, and both ends of the route - searched and paged in the database.
  const { q, page } = readListParams(sp);
  const [orders, form, canEditPriceList] = await Promise.all([
    orderRegister(actor.orgId, storeId, { q, page }),
    orderFormData(actor.orgId, stores.map((s) => s.id)),
    // T-719: the "item missing" footer links to the price list only for someone who can edit it (the same gate as the customer profile's list picker).
    withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_chart_of_accounts', {})),
  ]);
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const typed = typedFor(sp, NEW_ORDER, storeId, actor.personId);

  return (
    <Page density="table">
      <PageHeader title="Trade orders" actions={
        <Link href="/trade/returns" className={NAV_LINK}>
          Customer returns
        </Link>
      } />
      <PageDescription>
        Wholesale sales and transfers to other stores, on one document. <strong>Nothing is posted until the order is dispatched.</strong>{' '}
        A sale then bills the customer. A transfer puts the goods on the way until the receiving store confirms them.
      </PageDescription>

      <FlashBanner flash={sp} suppress={typed !== null} />

      <FilterRow>
        <input type="hidden" name="store" value={storeId} />
        <SearchBox q={q} placeholder="Customer, reference, store…" />
      </FilterRow>

      <div className="flex justify-end">
        <FormModal
          trigger="+ Trade order" triggerLabel="Trade order (new one)"
          title="New trade order"
          description={<>Saved as a <strong>draft</strong> — nothing posts until it is dispatched from the order&rsquo;s page. A wholesale line needs an item the selling store sells wholesale (set on the item&rsquo;s page); an internal transfer needs no such flag.</>}
          size="lg"
          defaultOpen={sp.new === '1' || typed !== null}
        >
          {typed !== null && <FlashBanner flash={sp} />}
          <NewOrderForm
            initial={typed?.kind === 'typed' ? typed.fields : undefined}
            action={createOrderAction}
            storeId={storeId}
            storeName={storeName.get(storeId) ?? 'this store'}
            customers={form.customers}
            initialCustomerId={sp.customer}
            items={form.items}
            wholesaleItemIds={form.wholesaleItemIds}
            quotes={form.quotes}
            appliedLists={form.appliedLists}
            packQuotes={form.packQuotes}
            canEditPriceList={canEditPriceList}
            branchPrices={form.branchPrices}
            today={today()}
          />
        </FormModal>
      </div>

      {/*
        BOTH directions in one list, deliberately: every order this store is on, as the seller
        or as the store a transfer is going to. Same rule as the branch-orders screen: two lists
        showing "my orders" from opposite ends is how the two sides end up disagreeing.
      */}
      {orders.total === 0 && !q ? (
        <EmptyState size="sm" illustration="truck" title="No trade orders at this store yet." body="Draft one with the button above." />
      ) : orders.total === 0 ? (
        <NoMatches q={q} clearHref={clearSearchHref('/trade/orders', { store: sp.store })} />
      ) : (
        <Table className="min-w-[720px]">
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Customer</Th>
              <Th>Route</Th>
              <Th>Status</Th>
              <Th numeric>Lines</Th>
              <Th numeric>Total</Th>
            </tr>
          </thead>
          <tbody>
            {orders.rows.map((o) => (
              <LinkRow key={o.id}>
                <Td className="tabular-nums">
                  {formatBusinessDayLong(o.orderDate)}
                  {o.referenceNo && <span className="ml-2 text-xs text-neutral-500">{o.referenceNo}</span>}
                </Td>
                <Td>
                  <RowLink href={`/trade/orders/${o.id}`}>{o.customerName}</RowLink>
                  {o.counterpartyStoreId && (
                    <span className="ml-2 text-xs text-info">internal</span>
                  )}
                </Td>
                <Td className="text-xs text-neutral-600 dark:text-neutral-400">
                  {storeName.get(o.storeId) ?? '—'}
                  {' to '}
                  {o.counterpartyStoreId ? (storeName.get(o.counterpartyStoreId) ?? '—') : o.customerName}
                </Td>
                <Td><Badge status={o.status} /></Td>
                <NumTd>{o.lineCount}</NumTd>
                <NumTd className="font-mono">{peso(o.totalAmount)}</NumTd>
              </LinkRow>
            ))}
          </tbody>
        </Table>
      )}
      <ListPager label="Trade orders" page={orders.page} pageSize={orders.pageSize} total={orders.total} hrefFor={(p) => listHref('/trade/orders', { store: sp.store, q }, p)} />
    </Page>
  );
}
