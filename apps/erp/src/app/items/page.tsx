import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { ITEMS_APPROVE_RULES, ITEMS_REJECT_RULES, ITEMS_REQUEST_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { requireSession } from '../../lib/session';
import { requirePageAccess } from '../../lib/page-access';
import {
  approveItemRequestAction,
  createItemAction,
  dismissDuplicatePairAction,
  mergeItemPairAction,
  rejectItemRequestAction,
  requestItemAction,
  saveItemAction,
  suggestItemCodeAction,
  undoDuplicateDismissalAction,
} from './actions';
import { ItemCodeField } from './ItemCodeField';
import { SubcategorySelect } from './SubcategorySelect';
import { VariationParentPicker } from './VariationParentPicker';
import {
  dismissedPairs,
  duplicateCandidates,
  expenseCategoryOptions,
  expenseSubcategoryOptions,
  getItem,
  itemKindCounts,
  listItemsPage,
  lookupExactItem,
  mayApproveItem,
  mayDecideItemRequests,
  parseKindFilter,
  pendingRequestCodes,
  pendingRequests,
  soldAsLabel,
} from './lib';
import { labelLinks } from './label-links';
import { arrangeFamilies } from './family';
import { BASE_UNITS, ITEM_KINDS, ITEM_KIND_LABEL, itemKindLabel } from '@shareat/db';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NAV_LINK } from '@/components/action-link';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { ITEM_EDIT, ITEM_REQUEST_DECISION } from './typed-forms';
import { Page, PageHeader } from '@/components/shell/Page';
import { KeepSiblingForms } from '@/components/forms/KeepSiblingForms';
import { Banner, DialogActions, FlashBanner, Input, LinkRow, RowAction, RowLink, Select, FormGrid, FormSection, Field, FormModal, SwitchField, Table, Td, Th, statusLabel, EmptyState } from '@/components/ui';
import { FilterRow } from '@/components/FilterRow';
import { KeepParams, NoMatches, SearchBox } from '@/components/SearchBox';
import { listHref, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';
import { clearSearchHref } from '@/lib/search';

export const metadata = { title: 'Items — Shareat System' };
export const dynamic = 'force-dynamic';

export default async function ItemsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string; warning?: string; kind?: string; q?: string; page?: string; cat?: string }>;
}) {
  // T-443 R3: `kind` is not a flash key; read it from the raw params before `withFlash` consumes them.
  const rawParams = await searchParams;
  const kind = parseKindFilter(typeof rawParams.kind === 'string' ? rawParams.kind : undefined);
  // T-645 / T-737: the search, the page and the category filter are read once; the database does the filtering and the paging.
  const { q, page, filters } = readListParams(rawParams, ['cat']);
  const categoryId = filters.cat;
  const sp = await withFlash(Promise.resolve(rawParams));
  // T-617: sign-in first (so the return trip keeps the kind filter), then the route gate on the bare path (a query string never matches a map key).
  await requireSession(kind ? `/items?kind=${kind}` : '/items');
  const { actor, refusal } = await requirePageAccess('/items');
  if (refusal) return refusal;
  // T-728 S3 / T-737: a scanner types a barcode or an item code and presses Enter, which arrives here as the search. Exactly one item with that
  // barcode or code opens straight away (looked up across every kind and status, so no chip hides it); anything else is the ordinary list.
  const scanned = q ? await lookupExactItem(actor.orgId, q) : undefined;
  if (scanned) redirect(`/items/${scanned.id}`);
  const [items, requests, dupes, dismissed, kindCounts, categoryOptions, subcategoryOptions] = await Promise.all([
    listItemsPage(actor.orgId, { kind, categoryId, q, page }),
    pendingRequests(actor.orgId),
    duplicateCandidates(actor.orgId),
    dismissedPairs(actor.orgId),
    itemKindCounts(actor.orgId),
    expenseCategoryOptions(actor.orgId),
    expenseSubcategoryOptions(actor.orgId),
  ]);
  const categoryLabel = new Map(categoryOptions.map((c) => [c.id, c.label]));
  const subcategoryName = new Map(subcategoryOptions.map((s) => [s.id, s.name]));
  // T-737: the database searched and paged; a variation whose parent is not on this page is shown flat (arrangeFamilies).
  const rows = arrangeFamilies(items.rows);
  const hrefFor = (p: number) => listHref('/items', { kind, cat: categoryId, q }, p);
  const totalItems = Object.values(kindCounts).reduce((a, b) => a + b, 0);
  // T-386 R10. Presentation aids only (the domain stays the enforcement): who gets the override inputs, and what each pending
  // request would be coded if approved right now (its stored code is only the requester's frozen preview).
  const [canOverride, willBe, canImport] = await Promise.all([mayApproveItem(actor), pendingRequestCodes(actor, requests), mayDecideItemRequests(actor)]);
  // T-737 S2: the "Variation of" picker searches the database as you type; a request that already names a parent only needs that one parent's label.
  const parentIds = [...new Set(requests.flatMap((r) => (r.variantOfItemId ? [r.variantOfItemId] : [])))];
  const parentLabel = new Map(
    (await Promise.all(parentIds.map((pid) => getItem(actor.orgId, pid)))).flatMap((p) => (p ? [[p.id, `${p.name} (${p.code})`] as const] : [])),
  );
  // T-728 S1: the same bar `saveItemAction` enforces for a category change (an admin who decides item requests). Presentation aid only.
  const mayEditCategory = canImport;

  return (
    <Page density="table">
      <PageHeader title="Items" description={<>
            The shared item catalogue for every store. Request a new item here; an admin approves it. Open an item for its settings, suppliers and price history.
          </>} actions={
        <div className="flex flex-wrap items-center gap-4">
        {/* T-502 S4: the admin's CSV import; shown only to those who hold approve_item_request (the page and the domain refuse everyone else). */}
        {canImport && <Link href="/items/import" className={NAV_LINK}>Import items from a file</Link>}
        <FormModal
          trigger="+ Request item"
          title="Request a new item"
          description="Choose the unit used to measure stock and compare prices. Boxes and packs use conversions on the invoice."
          size="lg"
        >
            <CheckedForm rules={ITEMS_REQUEST_RULES} action={requestItemAction} className="erp-item-form space-y-4">
              <FormSection title="Identity">
                <FormGrid layout="fields" className="erp-item-identity">
                  <Field rule={ITEMS_REQUEST_RULES.name} width="name" label={<span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Name</span>} className="text-sm">
                    <Input {...nativeAttrs(ITEMS_REQUEST_RULES.name)} id="item-name"   placeholder="Pork belly" className="mt-1 block w-full" />
                  </Field>
                  <Field rule={ITEMS_REQUEST_RULES.kind} width="code" label={<span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Kind</span>} className="text-sm">
                    <select {...nativeAttrs(ITEMS_REQUEST_RULES.kind)}   defaultValue="" className="mt-1 block w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink">
                      <option value="">Kind…</option>
                      {ITEM_KINDS.map((k) => (
                        <option key={k} value={k}>{ITEM_KIND_LABEL[k]}</option>
                      ))}
                    </select>
                  </Field>
                  <Field rule={ITEMS_REQUEST_RULES.baseUnit} width="short" label={<span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Measured in</span>} className="text-sm">
                    <Select {...nativeAttrs(ITEMS_REQUEST_RULES.baseUnit)}   defaultValue="" className="mt-1 block w-full">
                      <option value="">Unit…</option>
                      {BASE_UNITS.map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </Select>
                  </Field>
                </FormGrid>
                <div className="mt-2">
                  <ItemCodeField nameInputId="item-name" mode="new" canOverride={false} suggestAction={suggestItemCodeAction} />
                </div>
              </FormSection>
              <FormSection title="What it is bought under">
                <FormGrid layout="fields">
                  <Field width="long"
                    span="full"
                    label={<span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Expense category <span className="italic">(so what it costs shows up under the right heading; an admin needs it to approve)</span></span>}
                    className="text-sm"
                  >
                    <Select name="expenseCategoryId" defaultValue="" className="mt-1 block w-full">
                      <option value="">Choose a category…</option>
                      {categoryOptions.map((c) => (
                        <option key={c.id} value={c.id}>{c.label}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field width="long"
                    span="full"
                    label={<span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Sub-category <span className="italic">(if the category has them)</span></span>}
                    className="text-sm"
                  >
                    <SubcategorySelect options={subcategoryOptions} defaultCategoryId="" defaultValue="" />
                  </Field>
                </FormGrid>
              </FormSection>
              <FormSection title="Item family">
                <FormGrid layout="fields">
                  <Field width="long"
                    span="full"
                    label={<span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Variation of <span className="italic">(optional — e.g. Kimchi 250g under Kimchi)</span></span>}
                    className="text-sm"
                  >
                    <VariationParentPicker name="variantOfItemId" selected={null} />
                  </Field>
                </FormGrid>
              </FormSection>
              <FormSection title="Request details">
                <FormGrid layout="fields">
                  <Field width="long"
                    span="full"
                    label={
                      <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                        Why do we need it? <span className="italic">(optional — helps whoever approves)</span>
                      </span>
                    }
                    className="text-sm"
                  >
                    <Input name="reason" className="mt-1 block w-full" />
                  </Field>
                </FormGrid>
              </FormSection>
              {/*
            DEF-130. T-149's three independent facts. Until 2026-09-03 the form never asked, both
            "sold" columns default to false, and every item made here was sold to nobody — which
            `createTradeOrder` then refused, correctly, on its own gate.
          */}
              <fieldset className="space-y-2 rounded border border-neutral-200 p-4 dark:border-neutral-800">
                <legend className="px-1 text-xs font-medium text-neutral-500 dark:text-neutral-400">
                  Buying and selling
                </legend>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <SwitchField name="isPurchasable" defaultOn label="Bought from suppliers" text="Buy" />
                  <SwitchField name="sellableRetail" label="Sold à la carte (retail)" text="Retail" />
                  <SwitchField name="sellableWholesale" label="Sold to other stores or buyers (wholesale)" text="Wholesale" />
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Buy = bought from suppliers. Retail = sold à la carte. Wholesale = sold to our stores, franchisees or outside buyers like Xlice. These are independent choices; a store can override them on the item&rsquo;s page.
                </p>
              </fieldset>
              {/* T-386 R7: the override belongs to the direct add (a super-admin), not to the request fields. */}
              {canOverride && (
                <Field label={<span className="text-xs text-neutral-500 dark:text-neutral-400">Use a different code (super-admin)</span>} rule={ITEMS_REQUEST_RULES.code} className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                  <Input {...nativeAttrs(ITEMS_REQUEST_RULES.code)}
                    pattern="[A-Za-z0-9]{4}-[0-9]{3}"

                    type="text"
                    autoComplete="off"

                    placeholder="CHWN-001"
                    className="font-mono"
                  />
                </Field>
              )}
              <DialogActions>
                <SubmitButton variant="primary">Request item</SubmitButton>
                <SubmitButton title="Add directly (super-admin)" aria-label="Add directly (super-admin)" variant="primary" formAction={createItemAction}>
                  Add directly
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
        </FormModal>
        </div>
      } />

      <FlashBanner flash={sp} suppress={requests.some((r) => typedFor(sp, ITEM_REQUEST_DECISION, r.id, actor.personId) !== null)} />

      <div className="min-w-0 space-y-4">
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Catalogue</h2>
          <span className="text-xs text-muted">{items.total} {items.total === 1 ? 'item' : 'items'}</span>
        </div>
        {/* T-443 R3: filter the table by kind (server-side; an unknown ?kind= shows all). */}
        <nav aria-label="Filter by kind" className="flex flex-wrap gap-2 text-sm">
          {[{ key: undefined, label: 'All', count: totalItems }, ...ITEM_KINDS.map((k) => ({ key: k as string | undefined, label: ITEM_KIND_LABEL[k], count: kindCounts[k] ?? 0 }))].map((c) => {
            const active = (kind ?? undefined) === c.key;
            return (
              <a
                key={c.key ?? 'all'}
                href={c.key ? `/items?kind=${c.key}` : '/items'}
                aria-current={active ? 'page' : undefined}
                className={
                  active
                    ? 'rounded-full border border-neutral-900 bg-neutral-900 px-2 py-1 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900'
                    : 'rounded-full border border-neutral-300 px-2 py-1 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900'
                }
              >
                {c.label} · {c.count}
              </a>
            );
          })}
        </nav>
        {/* T-645: the search keeps the kind chip that is active. */}
        <FilterRow submitLabel="Search">
          <SearchBox q={q} placeholder="Name, code or barcode…" />
          <label className="flex min-w-0 flex-col gap-2 text-sm text-neutral-600 dark:text-neutral-400">
            Category
            <Select name="cat" defaultValue={categoryId ?? ''} aria-label="Category">
              <option value="">All categories</option>
              {categoryOptions.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </Select>
          </label>
          <KeepParams params={{ kind }} />
        </FilterRow>
        {/* T-728 S4: a QR label sheet of the rows on this page (this kind chip, category and search). One page is at most 50, well under MAX_LABELS. */}
        {rows.length > 0 && (
          <p className="text-xs text-muted">
            {labelLinks(rows.map((r) => r.item.id)).map((l, i, all) => (
              <a key={l.from} href={l.href} className={`${NAV_LINK} mr-4`}>{all.length === 1 ? 'Print labels' : `Print labels ${l.from}–${l.to}`}</a>
            ))}
            {` Prints the ${rows.length} on this page.`}
          </p>
        )}
        {items.total === 0 && (q || categoryId) ? (
          <NoMatches q={q || 'these filters'} clearHref={clearSearchHref('/items', { kind })} />
        ) : items.total > 0 ? (
          <div data-screen-scroll="catalogue" className="catalogue-table min-w-0 rounded-lg border border-surface-border bg-surface">
            <table data-card-title="Item" data-card-subtitle="Kind" data-card-keys="Code" className="w-full min-w-[560px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  {/* T-728: the code leads the row (it is what a scanner or a label names), then the item. */}
                  <th scope="col" className="px-4 py-2 font-medium">Code</th>
                  <th scope="col" className="px-4 py-2 font-medium">Item</th>
                  {/* T-728 S2: the maker's barcode, so a scanner can find the row. */}
                  <th scope="col" className="px-4 py-2 font-medium">Barcode</th>
                  <th scope="col" className="px-4 py-2 font-medium">Kind</th>
                  {/* T-728 S1: the item's expense category, edited in the row by whoever may keep the catalogue. */}
                  <th scope="col" className="px-4 py-2 font-medium">Category</th>
                  <th scope="col" className="px-4 py-2 font-medium">Priced per</th>
                  {/* DEF-130. The org's default — a store may differ; see the item's page. */}
                  <th scope="col" className="px-4 py-2 font-medium">Sold as</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ item: i, indented }) => (
                  <LinkRow key={i.id} id={`item-${i.id}`} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2 font-mono text-xs">{i.code}</td>
                    <td className={indented ? 'py-2 pl-8 pr-4' : 'px-4 py-2'}>
                      {indented && <span aria-hidden="true" className="mr-1 text-muted">↳</span>}
                      <RowLink href={`/items/${i.id}`}>{i.name}</RowLink>
                      {i.status !== 'active' && (
                        <span className="ml-2 text-xs text-neutral-500">({statusLabel(i.status)})</span>
                      )}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">{i.barcode ?? '—'}</td>
                    <td className="px-4 py-2">{itemKindLabel(i.kind)}</td>
                    <td className="px-4 py-2">
                      <span className="text-xs">
                        {i.expenseCategoryId ? (categoryLabel.get(i.expenseCategoryId) ?? 'A retired category') : '—'}
                        {i.expenseSubcategoryId ? ` · ${subcategoryName.get(i.expenseSubcategoryId) ?? 'A retired sub-category'}` : ''}
                      </span>
                      {mayEditCategory && i.status !== 'merged' && (
                        // T-728 S1: the item's one save (saveItemAction) in a small dialog; the hidden fields send the person back to this chip, search and row.
                        <RowAction className="ml-2">
                          <EditableRecord
                            action={saveItemAction}
                            label={`${i.name} category`}
                            editText="Change"
                            quiet
                            typed={typedFor(sp, ITEM_EDIT, i.id, actor.personId)}
                            hidden={{
                              itemId: i.id,
                              returnList: '1',
                              retKind: kind ?? '',
                              retQ: q,
                              retCat: categoryId ?? '',
                              retPage: items.page > 1 ? String(items.page) : '',
                              o_expenseCategoryId: i.expenseCategoryId ?? '',
                              o_expenseSubcategoryId: i.expenseSubcategoryId ?? '',
                            }}
                          >
                            <FormGrid>
                              <Field width="long" label="Bought under">
                                <Select name="expenseCategoryId" defaultValue={i.expenseCategoryId ?? ''} className="w-full">
                                  <option value="">{i.isPurchasable ? 'Choose a category…' : '(none)'}</option>
                                  {categoryOptions.map((c) => (
                                    <option key={c.id} value={c.id}>{c.label}</option>
                                  ))}
                                </Select>
                              </Field>
                              <Field width="long" label="Sub-category">
                                <SubcategorySelect options={subcategoryOptions} defaultCategoryId={i.expenseCategoryId ?? ''} defaultValue={i.expenseSubcategoryId ?? ''} />
                              </Field>
                            </FormGrid>
                          </EditableRecord>
                        </RowAction>
                      )}
                    </td>
                    <td className="px-4 py-2">{i.baseUnit}</td>
                    <td className="px-4 py-2 text-xs text-neutral-600 dark:text-neutral-400">{soldAsLabel(i)}</td>
                  </LinkRow>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState size="sm" illustration={kind ? 'magnifier' : 'truck'} title={kind ? 'No items of this kind.' : 'No items yet.'} body={kind ? undefined : 'Their price history builds itself from the invoices you record.'} />
        )}
        <ListPager label="Items" page={items.page} pageSize={items.pageSize} total={items.total} hrefFor={hrefFor} />
      </section>


          {(dupes.length > 0 || dismissed.length > 0 || requests.length > 0) && (
            <details open={requests.some((r) => typedFor(sp, ITEM_REQUEST_DECISION, r.id, actor.personId) !== null)} className="rounded-lg border border-surface-border bg-surface p-4">
              <summary className="cursor-pointer py-1 text-sm font-semibold">Review and approvals · {requests.length} waiting · {dupes.length} similar pairs</summary>
              <div className="mt-4 space-y-4">


      {dupes.length > 0 && (
        <section className="space-y-4 rounded-lg border border-warning-ink bg-warning-soft p-4">
          <h2 className="font-medium text-warning-ink">
            {dupes.length === 1 ? 'One pair looks' : `${dupes.length} pairs look`} like the same item
          </h2>
          <p className="text-xs text-warning-ink">
            Spelling-similarity check. It is a prompt, not a verdict — &ldquo;Coke 1.5&rdquo; and
            &ldquo;Coke 15&rdquo; look alike and are different products. Merging is permanent:
            every invoice line, price and supplier link moves to the item you keep.
          </p>
          <ul className="space-y-2">
            {dupes.map((d) => (
              <li
                key={`${d.aId}-${d.bId}`}
                className="rounded border border-warning-ink bg-surface p-4 text-sm"
              >
                <div className="mb-2">
                  <a href={`/items/${d.aId}`} className="underline hover:no-underline">{d.aName}</a>
                  <span className="text-neutral-500"> ({d.aUnit})</span>
                  <span className="mx-2 text-muted">vs</span>
                  <a href={`/items/${d.bId}`} className="underline hover:no-underline">{d.bName}</a>
                  <span className="text-neutral-500"> ({d.bUnit})</span>
                  <span className="ml-2 text-xs text-neutral-500">
                    {Math.round(d.similarity * 100)}% alike
                  </span>
                </div>
                {d.unitsDiffer ? (
                  <p className="text-xs text-danger">
                    Measured differently ({d.aUnit} vs {d.bUnit}). Merging is refused until one
                    of them is corrected — combining them would make every past price incomparable.
                  </p>
                ) : (
                  <form action={mergeItemPairAction} className="space-y-2">
                    <input type="hidden" name="aId" value={d.aId} />
                    <input type="hidden" name="bId" value={d.bId} />
                    <fieldset className="space-y-2">
                      <legend className="text-xs font-semibold">Which one do you keep?</legend>
                      {[
                        { id: d.aId, name: d.aName, unit: d.aUnit },
                        { id: d.bId, name: d.bName, unit: d.bUnit },
                      ].map((o) => (
                        <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-2">
                          <input type="radio" name="keepId" value={o.id} required className="h-5 w-5" />
                          <span>
                            {o.name} <span className="text-neutral-500">({o.unit})</span>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                    <SubmitButton title="Keep this one" aria-label="Keep this one" variant="secondary" icon={null}>
                      Keep this
                    </SubmitButton>
                  </form>
                )}
                {/* T-443 R2: a real pair (Samyang Cheese / Samyang 4 Cheese) is dismissed, not merged, and stops being suggested. */}
                <form action={dismissDuplicatePairAction} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="itemAId" value={d.aId} />
                  <input type="hidden" name="itemBId" value={d.bId} />
                  <Input name="note" placeholder="Note (optional)" className="min-w-[10rem]" />
                  <SubmitButton icon={null} title="Not duplicates (different items, stop asking)" aria-label="Not duplicates (different items, stop asking)" variant="ghost">
                    Not duplicates
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dismissed.length > 0 && (
        <details className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <summary className="cursor-pointer py-0.5 font-medium">
            {dismissed.length === 1 ? '1 pair marked as different' : `${dismissed.length} pairs marked as different`}
          </summary>
          <ul className="mt-2 space-y-2">
            {dismissed.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <a href={`/items/${d.itemAId}`} className="inline-block py-0.5 underline hover:no-underline">{d.itemAName}</a>
                <span className="text-muted">and</span>
                <a href={`/items/${d.itemBId}`} className="inline-block py-0.5 underline hover:no-underline">{d.itemBName}</a>
                {d.note ? <span className="text-xs text-neutral-500 dark:text-neutral-400">— {d.note}</span> : null}
                <form action={undoDuplicateDismissalAction}>
                  <input type="hidden" name="dismissalId" value={d.id} />
                  <SubmitButton variant="ghost">Undo</SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}

      {requests.length > 0 && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">
            {requests.length === 1 ? 'One item is' : `${requests.length} items are`} waiting for an
            admin
          </h2>
          <Table label="Items waiting for an admin">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Details</Th>
                <Th>Decision</Th>
              </tr>
            </thead>
            <tbody>
            {requests.map((r) => {
              // T-767 S3: a refused Approve / Reject reopens THIS request's Decide window with what was typed (the action keeps it, keyed by the request id).
              const typed = typedFor(sp, ITEM_REQUEST_DECISION, r.id, actor.personId);
              const kept = typed?.kind === 'typed' ? typed.fields : null;
              const text = (name: string, fallback: string): string => {
                const v = kept?.[name];
                return typeof v === 'string' ? v : fallback;
              };
              // Approve was the form sent when it carried the unit; an unticked switch is simply absent from what was sent.
              const approveSent = kept !== null && 'baseUnit' in kept;
              const on = (name: string, fallback: boolean): boolean => (approveSent ? kept !== null && name in kept : fallback);
              const keptCategoryId = text('expenseCategoryId', r.expenseCategoryId ?? '');
              const keptParentId = text('variantOfItemId', r.variantOfItemId ?? '');
              return (
              <tr key={r.id}>
                <Td className="align-top">
                <div className="font-medium">{r.name}</div>
                {(() => {
                  const w = willBe.get(r.id);
                  if (!w || !w.stem) return null;
                  return (
                    <div className="text-xs text-neutral-600 dark:text-neutral-300">
                      {w.code ? (
                        <>Will be coded {w.code} on approval</>
                      ) : (
                        <>Every number under {w.stem} has been used (999 items); a super-admin must type a code.</>
                      )}
                      {w.sameStem.length > 0 && (
                        <span className="block text-warning-ink">
                          Same code letters as: {w.sameStem.map((s) => `${s.code} ${s.name} (${s.status})`).join(', ')}
                        </span>
                      )}
                    </div>
                  );
                })()}
                </Td>
                <Td className="align-top">
                <div className="text-xs text-neutral-500 dark:text-neutral-400">
                  {itemKindLabel(r.kind)} · measured in {r.baseUnit} · {soldAsLabel(r)}
                  {r.reason ? ` · ${r.reason}` : ''}
                </div>
                {r.similarWarning && (
                  <Banner tone="warning" className="mt-2">
                    {r.similarWarning}
                  </Banner>
                )}
                </Td>
                <Td className="align-top">
                  <FormModal
                    trigger="Decide"
                    triggerVariant="secondary"
                    triggerIcon={null}
                    triggerLabel={`Decide: ${r.name}`}
                    title={`Decide: ${r.name}`}
                    size="lg"
                    defaultOpen={typed !== null}
                  >
                  {typed !== null && <FlashBanner flash={sp} />}
                  <KeepSiblingForms className="space-y-8">
                  <CheckedForm rules={ITEMS_APPROVE_RULES} action={approveItemRequestAction} className="space-y-4">
                    <input type="hidden" name="requestId" value={r.id} />
                    {/* T-378 R5: the approver confirms the unit (pre-selected to the requester's choice) and the three ticks. */}
                    <FormGrid>
                    <Field label={<span className="text-xs text-neutral-500 dark:text-neutral-400">Measured in</span>} rule={ITEMS_APPROVE_RULES.baseUnit} className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                      <Select {...nativeAttrs(ITEMS_APPROVE_RULES.baseUnit)}   defaultValue={text('baseUnit', r.baseUnit)}>
                        {BASE_UNITS.map((u) => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </Select>
                    </Field>
                    {/* T-502 S1/S2: the expense category (the requester's, pre-selected). A purchasable item needs one to be approved. */}
                    <label className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                      Expense category
                      <Select name="expenseCategoryId" defaultValue={keptCategoryId}>
                        <option value="">Choose a category…</option>
                        {categoryOptions.map((c) => (
                          <option key={c.id} value={c.id}>{c.label}</option>
                        ))}
                      </Select>
                    </label>
                    <label className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                      Sub-category
                      <SubcategorySelect options={subcategoryOptions} defaultCategoryId={keptCategoryId} defaultValue={text('expenseSubcategoryId', r.expenseSubcategoryId ?? '')} />
                    </label>
                    {/* T-443 R1: the requester's "variation of", which the approver may change or clear. */}
                    <label className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                      Variation of
                      <VariationParentPicker name="variantOfItemId" selected={keptParentId ? { id: keptParentId, label: parentLabel.get(keptParentId) ?? 'Chosen item' } : null} />
                    </label>
                    {canOverride && (
                      <Field label={<span className="text-xs text-neutral-500 dark:text-neutral-400">Use a different code</span>} rule={ITEMS_APPROVE_RULES.code} className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                        <Input {...nativeAttrs(ITEMS_APPROVE_RULES.code)}
                          pattern="[A-Za-z0-9]{4}-[0-9]{3}"

                          autoComplete="off"

                          defaultValue={text('code', '')}
                          placeholder={willBe.get(r.id)?.code ?? 'CHWN-001'}
                          className="font-mono"
                        />
                      </Field>
                    )}
                    </FormGrid>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <SwitchField name="isPurchasable" defaultOn={on('isPurchasable', r.isPurchasable)} label="Bought" />
                      <SwitchField name="sellableRetail" defaultOn={on('sellableRetail', r.sellableRetail)} label="Sold à la carte" />
                      <SwitchField name="sellableWholesale" defaultOn={on('sellableWholesale', r.sellableWholesale)} label="Sold to other stores/buyers" />
                    </div>
                    <DialogActions>
                      <SubmitButton variant="secondary">Approve</SubmitButton>
                    </DialogActions>
                  </CheckedForm>
                  <CheckedForm rules={ITEMS_REJECT_RULES} action={rejectItemRequestAction} className="space-y-4">
                    <input type="hidden" name="requestId" value={r.id} />
                    <Field label={<span className="text-xs text-neutral-500 dark:text-neutral-400">Why not?</span>} rule={ITEMS_REJECT_RULES.note}><Input {...nativeAttrs(ITEMS_REJECT_RULES.note)} defaultValue={text('note', '')} placeholder="Why not?" /></Field>
                    <DialogActions>
                      <SubmitButton variant="danger">
                        Reject
                      </SubmitButton>
                    </DialogActions>
                  </CheckedForm>
                  </KeepSiblingForms>
                  </FormModal>
                </Td>
              </tr>
              );
            })}
            </tbody>
          </Table>
        </section>
      )}


              </div>
            </details>
          )}
      </div>
    </Page>
  );
}
