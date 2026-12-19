import Link from 'next/link';
import { lowStockRepo } from '@shareat/db';
import { storePageScope } from '../../../lib/store-scope';
import { createOrderAction } from './actions';
import {
  BRANCH_ORDER_STAGE_LABEL,
  branchOrderStage,
  newOrderPanelData,
  peso,
  today,
  type CommissaryChoice,
} from './lib';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { Badge, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, LinkRow, RowLink, Select, statusTone } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { COMMISSARY_ORDER_NEW_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox } from '@/components/SearchBox';
import { clearSearchHref } from '@/lib/search';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, monthRange, readListParams } from '@/lib/list-params';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';

export const metadata = { title: 'Branch orders — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  ok?: string;
  error?: string;
  q?: string;
}

const LABEL = 'flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400';

/** How many line rows the "New order" form offers. More lines are added on the order itself. */
const NEW_ORDER_ROWS = [1, 2, 3];

export default async function BranchOrdersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-617: the route gate, then only the stores where one of its words is held (a branch manager sees their own store's orders).
  const scope = await storePageScope('/commissary/orders', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Branch orders</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  // T-737 S4: this month by default, 50 a page, the store-name search in the database (it was the newest 100, filtered in the page).
  const lp = readListParams(sp, [], monthRange(toBusinessDate()));
  const [found, choices] = await Promise.all([
    withOrgPrincipal(actor.orgId, (tx) =>
      lowStockRepo.branchOrdersPage(tx, actor.orgId, storeId, { page: lp.page, q: lp.q, ...(lp.from ? { from: lp.from } : {}), ...(lp.to ? { to: lp.to } : {}) }),
    ),
    newOrderPanelData(actor.orgId, storeId),
  ]);
  const store = stores.find((s) => s.id === storeId)!;
  // T-645: both ends of the order and its stage label (the list has no document number).
  const q = lp.q;
  const shown = found.rows;

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Branch orders</h1>
        {/*
          BOTH directions in one list, deliberately. Two screens showing "my orders" from opposite
          ends is how the two sides end up disagreeing about what was sent.
        */}
        <PageDescription className="mt-1">
          Every internal order this store is on, whether it is filling the order or waiting for it.
        </PageDescription>
      </div>

      <FilterRow>
        <input type="hidden" name="store" value={storeId} />
        <SearchBox q={q} placeholder="Store…" />
        <ListRangeFields from={lp.from} to={lp.to} q={q} />
      </FilterRow>

      <FlashBanner flash={sp} />

      {/* The "New order" panel: only for a store that is linked to a commissary. */}
      {choices.length > 0 ? (
        <section className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">New order from {store.name}</h2>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            Only one order per commissary can be open at a time, until the goods are signed for. You can only order what the
            commissary offers, at the price your store will be charged.
          </p>
          <div className="mt-4 space-y-4">
            {choices.map((c) => (
              <NewOrderForm key={c.id} choice={c} branchStoreId={storeId} />
            ))}
          </div>
        </section>
      ) : (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          {store.name} is not linked to a commissary, so it cannot place orders here. Links, offerings and
          the item map are under{' '}
          <Link href="/commissary/catalogue" className="underline underline-offset-4">
            Commissary catalogue
          </Link>
          .
        </p>
      )}

      {found.total === 0 && q ? (
        <NoMatches q={q} clearHref={clearSearchHref('/commissary/orders', { store: storeId, from: lp.from ?? '', to: lp.to ?? '' })} />
      ) : found.total === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          No internal orders in this range. Widen the dates (or clear them to see every month). A store that runs low gets one drafted for it
          automatically. See <Link href="/inventory/low-stock" className="underline underline-offset-4">low stock</Link>.
        </p>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table aria-label="Branch orders" className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 font-medium">From, to</th>
                <th className="px-4 py-2 font-medium">Stage</th>
                <th className="px-4 py-2 text-right font-medium">Lines</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 font-medium">Thread</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => {
                const stage = branchOrderStage(o);
                return (
                  <LinkRow key={o.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2 tabular-nums">
                      <RowLink href={`/commissary/orders/${o.id}`}>
                        {formatBusinessDayLong(o.orderDate)}
                      </RowLink>
                    </td>
                    <td className="px-4 py-2">
                      {o.commissaryName} to {o.branchName ?? '—'}
                    </td>
                    <td className="px-4 py-2">
                      <Badge tone={statusTone(stage)} label={BRANCH_ORDER_STAGE_LABEL[stage]} />
                      {o.pendingCount > 0 && (
                        <span className="ml-2 rounded bg-warning-soft px-2 py-0.5 text-xs text-warning-ink">
                          {o.pendingCount} awaiting the store
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{o.lineCount}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{peso(o.totalAmount)}</td>
                    <td className="px-4 py-2 text-neutral-600 dark:text-neutral-400">
                      {o.messageCount === 0 ? '—' : `${o.messageCount} message${o.messageCount === 1 ? '' : 's'}`}
                    </td>
                  </LinkRow>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ListPager label="Branch orders" page={found.page} pageSize={found.pageSize} total={found.total} hrefFor={(p) => listHref('/commissary/orders', { store: storeId, q: lp.q, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />
    </Page>
  );
}

function NewOrderForm({ choice, branchStoreId }: { choice: CommissaryChoice; branchStoreId: string }) {
  if (choice.openOrderId) {
    return (
      <div className="rounded-md border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        <span className="font-medium">{choice.name}</span> — an order is already open (
        {BRANCH_ORDER_STAGE_LABEL[choice.openOrderStage!].toLowerCase()}).{' '}
        <Link href={`/commissary/orders/${choice.openOrderId}`} className="underline underline-offset-4">
          Open it
        </Link>
        .
      </div>
    );
  }
  if (choice.catalogue.length === 0) {
    return (
      <div className="rounded-md border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        <span className="font-medium">{choice.name}</span> offers nothing yet — add offerings under{' '}
        <Link href={`/commissary/catalogue?commissary=${choice.id}`} className="underline underline-offset-4">
          Commissary catalogue
        </Link>
        .
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-neutral-200 p-4 dark:border-neutral-800">
    <span className="text-sm font-medium">{choice.name}</span>
    <FormModal trigger={`New order from ${choice.name}`} title={`New order from ${choice.name}`} size="lg">
    <CheckedForm rules={COMMISSARY_ORDER_NEW_RULES} action={createOrderAction} className="space-y-4">
      <input type="hidden" name="branchStoreId" value={branchStoreId} />
      <input type="hidden" name="commissaryStoreId" value={choice.id} />
      <FormGrid>
        <Field label="Order date" className={`${LABEL} min-w-0`} rule={COMMISSARY_ORDER_NEW_RULES.orderDate}>
          <Input {...nativeAttrs(COMMISSARY_ORDER_NEW_RULES.orderDate)} type="date" defaultValue={today()} className="w-full" />
        </Field>
        <label className={`${LABEL} min-w-0 [@container_(min-width:29rem)]:col-span-2`}>
          Notes (optional)
          <Input name="notes" className="w-full" />
        </label>
      </FormGrid>
      <div className="space-y-2">
        {NEW_ORDER_ROWS.map((n) => (
          <div key={n} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_7rem] sm:items-end">
            <label className={`${LABEL} col-span-2 sm:col-span-1`}>
              Item{n === 1 ? '' : ` ${n} (optional)`}
              <Select name="itemId" required={n === 1} defaultValue="">
                <option value="">— pick —</option>
                {choice.catalogue.map((l) => (
                  <option key={l.commissaryItemId} value={l.commissaryItemId}>
                    {l.name} ({l.baseUnit})
                    {l.priced ? ` — ₱${l.price}` : ' — no price yet'}
                    {l.blocker ? ` — not ready: ${l.blocker}` : ''}
                  </option>
                ))}
              </Select>
            </label>
            <label className={LABEL}>
              Quantity
              <Input name="quantity" inputMode="decimal" placeholder="0.000" className="tabular-nums" />
            </label>
          </div>
        ))}
        <p className="text-xs text-neutral-500 dark:text-neutral-500">
          &ldquo;Not ready&rdquo; marks an item that can be drafted but not yet <strong>submitted</strong>. Map it under
          Commissary catalogue first. The price comes from the commissary catalogue; only the commissary changes it.
        </p>
      </div>
      <DialogActions>
        <SubmitButton variant="primary">
          Save draft
        </SubmitButton>
      </DialogActions>
    </CheckedForm>
    </FormModal>
    </div>
  );
}
