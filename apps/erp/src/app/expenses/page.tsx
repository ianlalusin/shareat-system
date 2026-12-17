import { expensesRepo } from '@shareat/db';
import { formatMoney, money } from '@shareat/core/money';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { listHref, monthRange, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';
import { SearchBox } from '@/components/SearchBox';
import { FilterRow } from '@/components/FilterRow';
import { listStores, listCategoriesGrouped, withOrgPrincipal } from './lib';
import { requirePageAccess } from '../../lib/page-access';
import { listStoreIds } from '@/lib/store-scope';
import { Page, PageHeader } from '@/components/shell/Page';
import { FILTER_CHIP } from '@/components/action-link';
import { Badge, Input, LinkRow, RowLink, Select } from '@/components/ui';

export const metadata = { title: 'Expenses — Shareat System' };

// Always dynamic — same reasoning as apps/erp/src/app/reports/trial-balance/page.tsx:
// this reads searchParams and the database on every request, nothing is cached.
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  status?: string;
  /** T-737 S2: one expense category, the expense date range (neither given = this month, both blank = all time), the text box and the page. */
  category?: string;
  from?: string;
  to?: string;
  q?: string;
  page?: string;
}

export default async function ExpensesListPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;

  // The org comes from the SESSION, never the URL — a person cannot reach another
  // org's spend by editing a query string, and RLS refuses them underneath in any case.
  const { actor, refusal } = await requirePageAccess('/expenses');
  if (refusal) return refusal;
  const orgId = actor.orgId;

  // T-603: only the stores where the viewer records or approves expenses (`undefined` = not store-limited).
  const storeIds = await listStoreIds(actor, '/expenses');
  const [allStores, categories] = await Promise.all([listStores(orgId), listCategoriesGrouped(orgId)]);
  const storeRows = storeIds ? allStores.filter((s) => storeIds.includes(s.id)) : allStores;
  const storeId = sp.store && storeRows.some((s) => s.id === sp.store) ? sp.store : undefined;

  const status = sp.status === 'draft' || sp.status === 'posted' || sp.status === 'voided' ? sp.status : undefined;

  // T-737 S2: the database filters and pages (it used to read the newest 100 and stop). Open on this month.
  const { q, page, from, to, rangeDefaulted, filters } = readListParams(sp, ['category'], monthRange(toBusinessDate()));
  const categoryId = filters.category && categories.some((c) => c.id === filters.category) ? filters.category : undefined;

  const categoryLabelById = new Map(categories.map((c) => [c.id, `${c.group} — ${c.category}`]));
  const storeById = new Map(storeRows.map((s) => [s.id, s]));

  const expensesPage = await withOrgPrincipal(orgId, (tx) =>
    expensesRepo.listExpensesPage(tx, { orgId, storeId, storeIds, status, categoryId, from, to, q, page }),
  );
  const expenses = expensesPage.rows;
  // The month a draft was dated may be long gone: while the list shows only this month, say how many drafts wait in every month (same chip as /ap).
  const draftCount =
    rangeDefaulted && status !== 'draft'
      ? (await withOrgPrincipal(orgId, (tx) => expensesRepo.listExpensesPage(tx, { orgId, storeId, storeIds, status: 'draft', pageSize: 1 }))).total
      : 0;

  const qs = new URLSearchParams();
  if (storeId) qs.set('store', storeId);
  const carry = qs.toString();

  return (
    <Page density="table">
      <PageHeader
        title="Expenses"
        description="Money spent on things that are not stock: record it, approve it, or void it."
        actions={
          <a
            href={`/expenses/new?${carry}`}
            className="inline-flex min-h-11 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
          >
            New expense
          </a>
        }
      />

      <FilterRow submitLabel="Apply" className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Store</span>
          <Select name="store" defaultValue={storeId ?? ''}>
            <option value="">All stores</option>
            {storeRows.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </Select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Status</span>
          <Select name="status" defaultValue={status ?? ''}>
            <option value="">All</option>
            <option value="draft">Draft</option>
            <option value="posted">Posted</option>
            <option value="voided">Voided</option>
          </Select>
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Category</span>
          <Select name="category" defaultValue={categoryId ?? ''}>
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.group} — {c.category}
              </option>
            ))}
          </Select>
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">From</span>
          <Input type="date" name="from" defaultValue={from ?? ''} aria-label="From date" />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">To</span>
          <Input type="date" name="to" defaultValue={to ?? ''} aria-label="To date" />
        </label>

        <SearchBox q={q} label="Payee or note" placeholder="Words in the particulars" />
      </FilterRow>

      <p className="text-xs text-neutral-500 dark:text-neutral-400" data-list-scope>
        {expensesPage.total} {expensesPage.total === 1 ? 'expense' : 'expenses'}
        {rangeDefaulted ? ' this month. Clear the dates and press Apply to see every month.' : from || to ? ` from ${from ?? 'the start'} to ${to ?? 'today'}.` : ', every month.'}
      </p>

      {draftCount > 0 && (
        <p>
          <a href={`/expenses?${new URLSearchParams({ ...(storeId ? { store: storeId } : {}), status: 'draft', from: '', to: '' })}`} className={FILTER_CHIP}>
            {draftCount} {draftCount === 1 ? 'draft' : 'drafts'}, every month
          </a>
        </p>
      )}

      {expenses.length === 0 ? (
        <div className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
          No expenses match. Widen the dates or clear a filter.
        </div>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 font-medium">Store</th>
                <th className="px-4 py-2 font-medium">Category</th>
                <th className="px-4 py-2 font-medium">Particulars</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {expenses.map((e) => (
                <LinkRow key={e.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                  <td className="px-4 py-2 text-neutral-500 dark:text-neutral-400">{formatBusinessDayLong(e.businessDate)}</td>
                  <td className="px-4 py-2">{storeById.get(e.storeId)?.code ?? e.storeId}</td>
                  <td className="px-4 py-2">{categoryLabelById.get(e.categoryId) ?? e.categoryId}</td>
                  <td className="px-4 py-2">
                    <RowLink href={`/expenses/${e.id}?${carry}`}>
                      {e.particulars}
                    </RowLink>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMoney(money(e.totalAmount))}</td>
                  <td className="px-4 py-2">
                    <Badge status={e.status} />
                  </td>
                </LinkRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ListPager
        label="Expenses"
        page={expensesPage.page}
        pageSize={expensesPage.pageSize}
        total={expensesPage.total}
        hrefFor={(p) => listHref('/expenses', { store: storeId, status, category: categoryId, q, from: from ?? '', to: to ?? '' }, p, ['from', 'to'])}
      />

      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        Today is {formatBusinessDayLong(toBusinessDate())}.
      </p>
    </Page>
  );
}
