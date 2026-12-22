import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { lowStockRepo, schema } from '@shareat/db';
import { setThresholdAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { INVENTORY_THRESHOLD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Card, DataTable, EmptyState, Field, FlashBanner, HelpTip, Input, Toolbar } from '@/components/ui';
import { LinkRowBar } from '../ui';
import { Page, PageHeader } from '@/components/shell/Page';
import { NoMatches, SearchCount } from '@/components/SearchBox';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { LOW_STOCK_THRESHOLD } from './typed-forms';
import { NAV_LINK } from '@/components/action-link';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Low stock — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  q?: string;
}

export default async function LowStockPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/low-stock', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Low stock</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [{ low, missing, thresholds, items }, may] = await Promise.all([
    withOrgPrincipal(actor.orgId, async (tx) => {
      const [lowRows, missingRows, thresholdRows, itemRows] = await Promise.all([
        lowStockRepo.lowStock(tx, actor.orgId, storeId),
        lowStockRepo.itemsWithoutThreshold(tx, actor.orgId, storeId),
        tx
          .select({
            itemId: schema.storeItemThresholds.itemId,
            threshold: schema.storeItemThresholds.lowStockThreshold,
          })
          .from(schema.storeItemThresholds)
          .where(eq(schema.storeItemThresholds.storeId, storeId)),
        tx
          .select({ id: schema.items.id, name: schema.items.name, code: schema.items.code, baseUnit: schema.items.baseUnit })
          .from(schema.items)
          .where(eq(schema.items.orgId, actor.orgId))
          .orderBy(asc(schema.items.name)),
      ]);
      return { low: lowRows, missing: missingRows, thresholds: thresholdRows, items: itemRows };
    }),
    actionsAllowed(actor, ['inventory/low-stock/actions.ts:setThresholdAction'], storeId),
  ]);
  const canSetThreshold = may['inventory/low-stock/actions.ts:setThresholdAction'];

  const thresholdByItem = new Map(thresholds.map((t) => [t.itemId, t.threshold]));
  // T-645: one box searches both lists on this page, by item name (the thresholds list also by code).
  const q = readQ(sp.q);
  const lowShown = low.filter((r) => matchesQuery(q, r.itemName));
  const itemsShown = items.filter((i) => matchesQuery(q, i.name, i.code));
  const clearHref = clearSearchHref('/inventory/low-stock', { store: storeId });

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Low stock"
        description={<>
        Items running low at this store. The list is worked out fresh each time you open the page.
      </>}
      />
      <LinkRowBar>
        <Link data-screen-return href="/inventory" className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      <Toolbar hidden={{ store: storeId }} q={q} noun="items" show="all" chips={[]} />

      <h2 className="text-lg font-semibold">At or below threshold</h2>
      <SearchCount q={q} shown={lowShown.length} total={low.length} />
      {q && low.length > 0 && lowShown.length === 0 ? (
        <NoMatches q={q} clearHref={clearHref} />
      ) : low.length === 0 ? (
        <EmptyState
          illustration="magnifier"
          title="Nothing is low"
          body="That is only meaningful for items that have a threshold. Set one below and this list will start working."
        />
      ) : (
        <DataTable
          label="Items at or below threshold"
          rows={lowShown}
          rowKey={(row) => row.itemId}
          emptyWords="Nothing is low."
          columns={[
            { key: 'item', header: 'Item', cell: (row) => <span className="font-medium">{row.itemName}</span> },
            { key: 'short', header: 'Short by', numeric: true, phoneRight: true, cell: (row) => <span className="font-medium text-warning-ink">{row.shortfall}</span> },
            { key: 'onhand', header: 'On hand', numeric: true, cell: (row) => <>{row.onHand} {row.baseUnit}</> },
            { key: 'threshold', header: 'Threshold', numeric: true, cell: (row) => row.threshold },
          ]}
        />
      )}

      {/*
        **This block is the replacement for v1's forcing function.** v1 BLOCKS a usage post
        until somebody sets the threshold, which puts the demand on a cook at 11pm who cannot
        answer it. Surfacing it here reaches the manager who can. Nag the person who can act;
        never block the person who cannot.
      */}
      {missing.length > 0 && (
        <Card className="border-warning bg-warning-soft">
          <h2 className="text-sm font-semibold text-warning-ink">
            {missing.length} item{missing.length === 1 ? '' : 's'} moving in this store with no
            threshold
          </h2>
          <p className="mt-1 text-sm">
            They can never appear on the list above, and nothing else will say so — the store simply
            runs out. Set one below.
          </p>
          <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
            {missing.slice(0, 12).map((m) => (
              <li key={m.itemId}>· {m.itemName}</li>
            ))}
            {missing.length > 12 && <li className="text-muted">…and {missing.length - 12} more</li>}
          </ul>
        </Card>
      )}

      <h2 className="flex items-center gap-1 text-lg font-medium">
        Thresholds
        {/* T-448: the long explanation is a (?) tip, not a paragraph. */}
        <HelpTip label="Thresholds">
          A threshold is a number of 0 or more. 0 means “tell me the moment it runs out”. Clearing the box
          removes the threshold entirely — a different state, and the item then falls off the list.
        </HelpTip>
      </h2>
      <SearchCount q={q} shown={itemsShown.length} total={items.length} />
      {q && itemsShown.length === 0 ? (
        <NoMatches q={q} clearHref={clearHref} />
      ) : (
        <DataTable
          label="Thresholds"
          rows={itemsShown}
          rowKey={(item) => item.id}
          emptyWords="No items yet."
          columns={[
            {
              key: 'item',
              header: 'Item',
              cell: (item) => (
                <>
                  <span className="font-medium">{item.name}</span>
                  <span className="ml-2 font-mono text-xs text-muted">{item.code}</span>
                </>
              ),
            },
            { key: 'unit', header: 'Unit', cell: (item) => <span className="text-muted">{item.baseUnit}</span> },
            {
              key: 'threshold',
              header: 'Threshold',
              cell: (item) =>
                !canSetThreshold ? (
                  <span className="tabular-nums">{thresholdByItem.get(item.id) ?? '—'}</span>
                ) : thresholdByItem.has(item.id) ? (
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums">{thresholdByItem.get(item.id)}</span>
                    <EditableRecord
                      action={setThresholdAction}
                      rules={INVENTORY_THRESHOLD_RULES}
                      label={`${item.name} threshold`}
                      quiet
                      hidden={{ storeId, itemId: item.id }}
                      typed={typedFor(sp, LOW_STOCK_THRESHOLD, item.id, actor.personId)}
                    >
                      <Field label={<span className="sr-only">{`${item.name} threshold`}</span>} rule={INVENTORY_THRESHOLD_RULES.threshold}>
                        <Input
                          {...nativeAttrs(INVENTORY_THRESHOLD_RULES.threshold)}
                          aria-label={`${item.name} threshold`}
                          defaultValue={thresholdByItem.get(item.id) ?? ''}
                          placeholder="Not set"
                          className="w-full max-w-28 tabular-nums"
                        />
                      </Field>
                    </EditableRecord>
                  </div>
                ) : (
                  <CheckedForm rules={INVENTORY_THRESHOLD_RULES} action={setThresholdAction} className="flex flex-nowrap items-center gap-2">
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="itemId" value={item.id} />
                    <Field label={<span className="sr-only">{`${item.name} threshold`}</span>} rule={INVENTORY_THRESHOLD_RULES.threshold}>
                      <Input
                        {...nativeAttrs(INVENTORY_THRESHOLD_RULES.threshold)}
                        aria-label={`${item.name} threshold`}
                        defaultValue={thresholdByItem.get(item.id) ?? ''}
                        placeholder="Not set"
                        className="w-full max-w-24 tabular-nums"
                      />
                    </Field>
                    <SubmitButton variant="secondary" className="text-xs">
                      Save
                    </SubmitButton>
                  </CheckedForm>
                ),
            },
          ]}
        />
      )}
    </Page>
  );
}
