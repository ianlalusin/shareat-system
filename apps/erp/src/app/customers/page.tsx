import { CUSTOMER_ADD_RULES, CUSTOMER_RECONCILE_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { PendingFieldset } from '@/components/feedback/PendingFieldset';
import { CheckedForm, FieldCheck } from '@/components/forms';
import Link from 'next/link';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { CUSTOMER_GROUPS } from '@shareat/db/schema';
import { requirePageAccess, StoreNotAvailable } from '../../lib/page-access';
import { createCustomerAction, reconcileCustomerAction } from './actions';
import {
  CUSTOMER_SORTS,
  CUSTOMER_SORT_LABEL,
  GROUP_LABEL,
  TREATMENT_LABEL,
  TREATMENT_TONE,
  listLists,
  listRegister,
  arStoresFor,
  canLinkCounterparty,
  otherOrgs,
  peso,
  today,
  type CustomerSort,
} from './lib';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FILTER_CHIP, FILTER_CHIP_ON } from '@/components/action-link';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox } from '@/components/SearchBox';
import { listHref, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';
import { withFlash } from '@/lib/flash';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { Badge, FlashBanner, Input, LinkRow, RowAction, RowLink, Select, FormGrid, FormSection, type FieldProps, FormModal, DialogActions, Field, EmptyNote } from '@/components/ui';

export const metadata = { title: 'Customers — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  q?: string;
  /** T-715: `active` (default), `retired` or `all`. */
  status?: string;
  /** T-715: one of CUSTOMER_SORTS; `name` when absent or unknown. */
  sort?: string;
}

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-435 / bible row 353 - the READ gate: `record_ar_collection`; the register shows the viewer's own stores' customers only.
  const { actor, refusal } = await requirePageAccess('/customers');
  if (refusal) return refusal;
  const stores = await arStoresFor(actor);
  // Ian, 22 Dec 2026: a cashier who may add a customer but collects no payments has no AR store. They get the add form and no register (the register is the credit side's data).
  const addOnly = stores.length === 0;
  if (addOnly && !(await actionsAllowed(actor, ['customers/actions.ts:createCustomerAction']))['customers/actions.ts:createCustomerAction']) return <StoreNotAvailable />;

  // T-645 / T-715 / T-737: the URL holds the search, page, status chip and sort; the database filters, sorts and pages (50 a page).
  const { q, page } = readListParams(sp);
  // T-715: an unknown word falls back to the default rather than erroring.
  const status = sp.status === 'retired' || sp.status === 'all' ? sp.status : 'active';
  const sort: CustomerSort = (CUSTOMER_SORTS as readonly string[]).includes(sp.sort ?? '') ? (sp.sort as CustomerSort) : 'name';
  const [customers, orgs, priceLists, may, mayLink] = await Promise.all([
    addOnly ? Promise.resolve({ rows: [], total: 0, page: 1, pageSize: 50, counts: { active: 0, retired: 0, all: 0 } } as Awaited<ReturnType<typeof listRegister>>) : listRegister(actor, { q, status, sort, page }),
    otherOrgs(actor.orgId),
    listLists(actor.orgId),
    actionsAllowed(actor, ['customers/actions.ts:createCustomerAction', 'customers/actions.ts:reconcileCustomerAction']),
    canLinkCounterparty(actor),
  ]);
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const orgById = new Map(orgs.map((o) => [o.id, o]));
  const listById = new Map(priceLists.map((l) => [l.id, l]));
  const defaultList = priceLists.find((l) => l.isDefault); // T-649: a customer with no list is priced from this one
  const counts = customers.counts;
  /** A link to this page with some of the choices changed (the others, and the search, are kept). */
  const hrefWith = (over: { status?: string; sort?: string; q?: string }) => {
    const u = new URLSearchParams();
    const st = over.status ?? status;
    const so = over.sort ?? sort;
    if (st !== 'active') u.set('status', st);
    if (so !== 'name') u.set('sort', so);
    const sq = over.q ?? q;
    if (sq) u.set('q', sq);
    const qs = u.toString();
    return qs ? `/customers?${qs}` : '/customers';
  };

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Customers</h1>
        <PageDescription>
          Who the business sells to <strong>on terms</strong>. A diner who pays at the counter is
          not listed here.{' '}
          <Link href="/prices?tab=setups" className="underline underline-offset-2">
            Price lists
          </Link>
          .
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <nav aria-label="Which customers" className="flex flex-wrap gap-2 text-sm">
        {(
          [
            ['active', 'Active'],
            ['retired', 'Retired'],
            ['all', 'All'],
          ] as const
        ).map(([value, label]) => (
          <Link key={value} href={hrefWith({ status: value })} aria-current={status === value ? 'page' : undefined} className={status === value ? FILTER_CHIP_ON : FILTER_CHIP}>
            {label} ({counts[value]})
          </Link>
        ))}
      </nav>

      <FilterRow submitLabel="Apply">
        <input type="hidden" name="status" value={status} />
        <SearchBox q={q} placeholder="Name or contact no." />
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-sm text-neutral-600 dark:text-neutral-400">Sort by</span>
          <Select name="sort" defaultValue={sort} aria-label="Sort by">
            {CUSTOMER_SORTS.map((k) => (
              <option key={k} value={k}>
                {CUSTOMER_SORT_LABEL[k]}
              </option>
            ))}
          </Select>
        </label>
      </FilterRow>
      {q && customers.total === 0 ? (
        <NoMatches q={q} clearHref={hrefWith({ q: '' })} />
      ) : customers.rows.length > 0 ? (
        <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table aria-label="Customers" className="w-full min-w-[1000px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Price list</th>
                <th className="px-4 py-2 text-right font-medium">Owed</th>
                <th className="px-4 py-2 text-right font-medium">Orders</th>
                <th className="px-4 py-2 font-medium">Last order</th>
                <th className="px-4 py-2 font-medium">Confirmed owing nothing</th>
              </tr>
            </thead>
            <tbody>
              {customers.rows.map((c) => (
                <LinkRow
                  key={c.id}
                  className="border-b border-neutral-100 last:border-0 dark:border-neutral-900"
                >
                  <td className="px-4 py-2">
                    {/* ⭐ T-226 — the register listed a balance and led nowhere, so `1210` could be
                        raised and never cleared (DEF-190). This link is the whole entry point. */}
                    <RowLink href={`/customers/${c.id}`} className="hover:no-underline">
                      {c.name}
                    </RowLink>
                    {c.status !== 'active' && <Badge tone="closed" label="Retired" className="ml-2" />}
                    <div className="text-xs text-neutral-500 dark:text-neutral-400">
                      {GROUP_LABEL[c.customerGroup] ?? c.customerGroup}
                      {c.contactNo && ` · ${c.contactNo}`}
                      {c.creditTermsDays !== null && ` · ${c.creditTermsDays} days to pay`}
                    </div>
                  </td>
                  <td className={`px-4 py-2 text-xs ${TREATMENT_TONE[c.treatment] ?? ''}`}>
                    {TREATMENT_LABEL[c.treatment]}
                    {/* ⭐ Show WHICH counterparty, because "internal" without a name is unverifiable. */}
                    {c.counterpartyStoreId && (
                      <div className="text-neutral-500 dark:text-neutral-400">
                        {storeById.get(c.counterpartyStoreId)?.name ?? '—'}
                      </div>
                    )}
                    {c.counterpartyOrgId && (
                      <div className="text-neutral-500 dark:text-neutral-400">
                        {orgById.get(c.counterpartyOrgId)?.name ?? '—'}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2 text-xs">
                    {c.treatment === 'internal'
                      ? 'Charged at branch price'
                      : c.priceListId
                      ? (listById.get(c.priceListId)?.name ?? '—')
                      : defaultList
                        ? `Uses the default list: ${defaultList.name}`
                        : 'No price list: rates are typed per order'}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">{peso(c.balance)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{c.orderCount}</td>
                  <td className="px-4 py-2 text-xs">{c.lastOrderDate ? formatBusinessDayLong(c.lastOrderDate) : 'No orders yet'}</td>
                  <td className="px-4 py-2 text-xs">
                    {c.reconciledAsOf ? (
                      formatBusinessDayLong(c.reconciledAsOf)
                    ) : (
                      <ActionGate allowed={may['customers/actions.ts:reconcileCustomerAction']}>
                        <RowAction>
                          <CheckedForm rules={CUSTOMER_RECONCILE_RULES} action={reconcileCustomerAction} className="flex items-center gap-1">
                            <input type="hidden" name="customerId" value={c.id} />
                            <Field label={<span className="sr-only">Date confirmed owing nothing</span>} rule={CUSTOMER_RECONCILE_RULES.asOf}>
                              <Input type="date" {...nativeAttrs(CUSTOMER_RECONCILE_RULES.asOf)} defaultValue={today()} />
                            </Field>
                            <PendingFieldset>
                              <button
                                type="submit"
                                className="rounded border border-neutral-300 px-2 py-0.5 text-xs dark:border-neutral-700"
                              >
                                Confirm
                              </button>
                            </PendingFieldset>
                          </CheckedForm>
                        </RowAction>
                      </ActionGate>
                    )}
                  </td>
                </LinkRow>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyNote>{addOnly ? 'You can add a customer here. The list of customers is kept for the people who collect payments.' : status === 'retired' ? 'No retired customers.' : 'No customers recorded.'}</EmptyNote>
      )}

      <ListPager
        label="Customers"
        page={customers.page}
        pageSize={customers.pageSize}
        total={customers.total}
        hrefFor={(p) => listHref('/customers', { q, status: status !== 'active' ? status : undefined, sort: sort !== 'name' ? sort : undefined }, p)}
      />

      <p className="text-xs text-neutral-500 dark:text-neutral-500">
        <strong>Confirmed owing nothing</strong> records that somebody checked this customer owed
        nothing on that date. Aging reports start from it.
      </p>

      {/* ── Add one ──────────────────────────────────────────────────────────────────── */}
      <ActionGate allowed={may['customers/actions.ts:createCustomerAction']}>
        <div className="flex justify-end">
          <FormModal
            trigger="+ Add customer"
            title="Record a customer"
            size="lg"
            description={
              <>
                The <strong>counterparty</strong> decides how sales to them are treated. One of our own
                stores is not counted as sales. Another company is real sales, and the amount they owe
                is real money owed to us.
              </>
            }
          >
        <CheckedForm rules={CUSTOMER_ADD_RULES} action={createCustomerAction} className="space-y-4">
          <FormGrid>
<FormSection title="Customer identity">
              <Field rule={CUSTOMER_ADD_RULES.name} width="name" label="Name">
                <Input {...nativeAttrs(CUSTOMER_ADD_RULES.name)}   placeholder="Resto Bulacan" className="w-full" />
              </Field>
              <Field
                size="M"
                label="Counterparty"
                hint={mayLink ? 'Leave as “External” for an ordinary wholesale buyer. A customer has at most one.' : 'External buyers are active right away. Only an administrator can link one of our own stores or another company.'}
              >
                {/* ⭐ ONE picker, not two. Two independent dropdowns would let someone fill both, and
                  the whole design rests on a customer having at most one counterparty. */}
                <Select name="counterparty" defaultValue="" className="w-full">
                  <option value="">External — an outside buyer</option>
                  {mayLink && stores.length > 0 && (
                    <optgroup label="One of our own stores — not counted as sales">
                      {stores.map((s) => (
                        <option key={s.id} value={`store:${s.id}`}>
                          {s.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {mayLink && orgs.length > 0 && (
                    <optgroup label="Another company — counted as sales">
                      {orgs.map((o) => (
                        <option key={o.id} value={`org:${o.id}`}>
                          {o.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </Select>
              </Field>
            </FormSection>
          {/* Ian, 22 Dec 2026: group, price list and days to pay are administrator-only; the domain refuses them from anyone else, so the form does not offer them. */}
          {mayLink && (
            <>
          <FormSection title="Pricing defaults">
              <Field size="S"
                label="Group"
                hint="Reporting and defaults only — it never decides how a sale is treated."
              >
                <Select name="customerGroup" defaultValue="wholesale" className="w-full">
                  {CUSTOMER_GROUPS.map((g) => (
                    <option key={g} value={g}>
                      {GROUP_LABEL[g] ?? g}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field size="M" label="Price list" hint={`Optional. An outside customer with no list ${defaultList ? `uses the default list (${defaultList.name})` : 'has its rate typed on each order'}; one of our own branches is charged the branch price.`}>
                <Select name="priceListId" defaultValue="" className="w-full">
                  <option value="">—</option>
                  {priceLists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormSection>
          <FormSection title="Payment terms">
              <Field size="M" label="Payment terms" hint="Shown on the register. It never changes the credit limit.">
                <Select name="termsMode" defaultValue="cod" className="w-full">
                  <option value="cod">No terms stated</option>
                  <option value="credit">On credit</option>
                </Select>
              </Field>
              <Field width="short" label="Days to pay" hint="Only for On credit. 0 to 365." rule={CUSTOMER_ADD_RULES.creditTermsDays}>
                <Input {...nativeAttrs(CUSTOMER_ADD_RULES.creditTermsDays)} className="w-full" />
              </Field>
            </FormSection>
            </>
          )}
          <FormSection title="Contact details">
              <Field width="code" label="Contact" hint="Optional.">
                <Input name="contactNo" className="w-full" />
              </Field>
              <Field width="long" label="Address" hint="Optional.">
                <Input name="address" className="w-full" />
              </Field>
            </FormSection>
</FormGrid>
          <DialogActions>
            <SubmitButton variant="primary">
              Save
            </SubmitButton>
          </DialogActions>
        </CheckedForm>
        </FormModal>
        </div>
      </ActionGate>
    </Page>
  );
}

