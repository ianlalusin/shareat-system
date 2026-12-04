import Link from 'next/link';
import { stockSummary } from './lib';
import { recordInScope, storePageScope } from '../../lib/store-scope';
import { Page, PageHeader } from '@/components/shell/Page';
import { NoMatches, SearchCount } from '@/components/SearchBox';
import { TabsStrip } from '@/components/ui/TabsStrip';
import { StoreBar } from './ui';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { Card, DataTable, EmptyState, Toolbar } from '@/components/ui';

export const metadata = { title: 'Stock on hand — Shareat System' };
export const dynamic = 'force-dynamic';

// Two whole string literals: the touch-target census only resolves a named constant whose initializer is a literal.
const SECTION_TAB = 'inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap border-b-2 border-transparent px-4 text-sm font-semibold text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink';

const SECTIONS: { label: string; href: string; scoped: boolean }[] = [
  { label: 'Rooms', href: '/inventory/locations', scoped: true },
  { label: 'Deliveries', href: '/inventory/deliveries', scoped: true },
  { label: 'Usage & wastage', href: '/inventory/usage', scoped: true },
  { label: 'Counts', href: '/inventory/counts', scoped: true },
  { label: 'Transfers', href: '/inventory/transfers', scoped: false },
  { label: 'Returns', href: '/inventory/returns', scoped: false },
  { label: 'Low stock', href: '/inventory/low-stock', scoped: false },
];

interface SearchParams {
  store?: string;
  q?: string;
}

export default async function InventoryPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;

  // The org comes from the SESSION, never the URL (T-138), and `no-client-supplied-actor`
  // fails the build if that ever stops being true.
  const scope = await storePageScope('/inventory', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Stock on hand</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const summary = await stockSummary(actor.orgId, storeId);
  // Peso values and the books total are for managers and up at this store (view_financial_reports); everyone else sees quantities.
  const showValues = await recordInScope(actor, '/reports/income-statement', storeId);
  const q = readQ(sp.q); // T-645
  const rows = summary.rows.filter((r) => matchesQuery(q, r.name, r.code));
  const drift = (Number(summary.accountValue) - Number(summary.layerValue)).toFixed(2);
  const ties = drift === '0.00' || drift === '-0.00';

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Stock on hand"
        description={<>
            What is on the shelves at this store, worked out from every delivery, use and count.
          </>}
      />

      {/* The four doors stock actually passes through, plus the two exceptions and the alert. */}
      <TabsStrip label="Inventory sections">
        {SECTIONS.map((item) => (
          <Link key={item.label} href={item.scoped ? `${item.href}?store=${storeId}` : item.href} className={SECTION_TAB}>
            {item.label}
          </Link>
        ))}
      </TabsStrip>

      <StoreBar stores={stores} storeId={storeId} basePath="/inventory" {...(q ? { params: { q } } : {})} />
      <Toolbar hidden={{ store: storeId }} q={q} noun="items" show="all" chips={[]} />
      <SearchCount q={q} shown={rows.length} total={summary.rows.length} />

      {/*
        **Bible invariant 6's inventory arm, on a screen.** It asks that the control accounts
        equal the subledger "continuously, not at year end" — and until this page, nowhere in the
        product showed it. It lived only inside test assertions.
      */}
      {showValues && (
      <Card className={`${ties ? '' : 'border-warning bg-warning-soft'}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">
            {ties ? 'Stock matches the books' : 'Stock does not match the books'}
          </h2>
          <span className="text-xs text-muted">
            {ties ? 'Every peso of stock is on the books.' : 'Find the difference before closing the month.'}
          </span>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">Stock value</dt>
            <dd className="mt-1 font-display text-2xl font-extrabold tabular-nums">₱{summary.layerValue}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">On the books</dt>
            <dd className="mt-1 font-display text-2xl font-extrabold tabular-nums">₱{summary.accountValue}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Difference</dt>
            <dd className={`mt-1 font-display text-2xl font-extrabold tabular-nums ${ties ? '' : 'text-warning-ink'}`}>₱{drift}</dd>
          </div>
          <div>
            {/* Goods on a truck are in no FIFO layer: a layer is a thing on a shelf. */}
            <dt className="text-xs text-muted">On the way (Branch orders)</dt>
            <dd className="mt-1 font-display text-2xl font-extrabold tabular-nums">₱{summary.inTransitValue}</dd>
          </div>
        </dl>
      </Card>
      )}

      {summary.rows.length === 0 ? (
        <EmptyState
          illustration="truck"
          title="No stock on hand yet"
          body="Stock arrives through a delivery or a commissary receipt. Once it does, every movement is visible here."
          action={
            <Link
              href={`/inventory/deliveries?store=${storeId}`}
              className="mt-2 inline-flex min-h-11 items-center rounded-full bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover"
            >
              Record a delivery
            </Link>
          }
        />
      ) : rows.length === 0 ? (
        <NoMatches q={q} clearHref={clearSearchHref('/inventory', { store: storeId })} />
      ) : (
        <DataTable
          label="Stock on hand"
          rows={rows}
          rowKey={(r) => r.itemId}
          emptyWords="No stock on hand yet."
          columns={[
            {
              key: 'item',
              header: 'Item',
              cell: (row) => (
                <>
                  <span className="font-medium">{row.name}</span>
                  <span className="ml-2 font-mono text-xs text-muted">{row.code}</span>
                </>
              ),
            },
            {
              key: 'where',
              header: 'Where',
              cell: (row) => (
                <span className="text-muted">
                  {row.byLocation.map((l, i) => (
                    <span key={l.locationName}>
                      {i > 0 ? ' · ' : ''}
                      {l.locationName} <span className="tabular-nums">{l.quantity}</span>
                    </span>
                  ))}
                </span>
              ),
            },
            { key: 'onhand', header: 'On hand', numeric: true, cell: (row) => <>{row.quantity} {row.baseUnit}</> },
            ...(showValues
              ? [
                  {
                    key: 'value',
                    header: 'Value',
                    numeric: true,
                    // A balance with no open layer is a real state: stock exists that no receipt valued.
                    cell: (row: (typeof rows)[number]) => (row.value === null ? <span className="text-warning-ink">no cost yet</span> : <>₱{row.value}</>),
                  },
                ]
              : []),
          ]}
        />
      )}
    </Page>
  );
}
