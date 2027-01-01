import { storesWhereAllowed } from '@shareat/auth';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { storePageScope } from '@/lib/store-scope';
import { removeMapAction, upsertLinkAction, upsertMapAction, upsertOfferingAction } from './actions';
import {
  EXPENSE_GROUPS,
  catalogueData,
  listCategoriesGrouped,
  listStores,
  withOrgPrincipal,
  mapData,
  peso,
} from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { ConfirmDestructive, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, LinkRow, RowAction, RowLink, Select, SignalTip, SwitchField, statusLabel, EmptyNote } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { COMMISSARY_FIRST_LINK_RULES, COMMISSARY_LINK_RULES, COMMISSARY_MAP_RULES, COMMISSARY_OFFERING_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { FilterRow } from '@/components/FilterRow';
import { KeepParams, NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { PriceToStoresText } from '../../items/price-to-stores';

export const metadata = { title: 'Commissary catalogue — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  commissary?: string;
  branch?: string;
  error?: string;
  ok?: string;
  q?: string;
}

export default async function CommissaryCataloguePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-771 S5: the commissary is the TOP BAR's store (`?commissary=` stays a one-load override, through the scope helper); there is no commissary select.
  // The route gate and the one-sentence refusal come from the scope. A store with no links yet shows the empty tables and the "+ Link store" button.
  const scope = await storePageScope('/commissary/catalogue', sp.commissary);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId: commissaryStoreId } = scope;
  const allStores = await listStores(actor.orgId);
  const stores = scope.stores;

  const [{ links, offerings, purchasableItems, prices, isCommissary, orgHasCommissary }, categories] = await Promise.all([
    catalogueData(actor.orgId, commissaryStoreId),
    listCategoriesGrouped(actor.orgId),
  ]);
  // DEF-220: only a commissary is worked here. Another store is a refusal sentence while the org already has one; with none, the first link makes one.
  if (!isCommissary && orgHasCommissary) {
    const name = allStores.find((s) => s.id === commissaryStoreId)?.name ?? 'This store';
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Commissary catalogue</h1>
        <p className="mt-4 text-sm text-neutral-600">{name} is not a commissary. Pick a commissary in the top bar.</p>
      </Page>
    );
  }
  if (!isCommissary) {
    const allowedFirst = await withOrgPrincipal(actor.orgId, (tx) =>
      storesWhereAllowed(tx, actor, 'manage_commissary_offerings', allStores.map((s) => s.id)),
    );
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Commissary catalogue</h1>
        <p className="mt-4 text-sm text-neutral-600">No store is set up as a commissary yet. Link a store to a commissary to get started.</p>
        {/* T-589 B8 G3: the way out sits in the empty state itself. No commissary exists to be pre-chosen, so the person names both stores. */}
        <ActionGate allowed={allowedFirst.size > 0}>
        <div className="mt-4">
          <FormModal trigger="+ Link store" title="Link a store to a commissary" size="md">
            <CheckedForm rules={COMMISSARY_FIRST_LINK_RULES} action={upsertLinkAction} className="flex flex-wrap items-end gap-4">
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Commissary</span>} className="text-sm" rule={COMMISSARY_FIRST_LINK_RULES.commissaryStoreId}>
                <Select {...nativeAttrs(COMMISSARY_FIRST_LINK_RULES.commissaryStoreId)} defaultValue="">
                  <option value="" disabled>
                    Select the commissary
                  </option>
                  {allStores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Store</span>} className="text-sm" rule={COMMISSARY_FIRST_LINK_RULES.branchStoreId}>
                <Select {...nativeAttrs(COMMISSARY_FIRST_LINK_RULES.branchStoreId)} defaultValue="">
                  <option value="" disabled>
                    Select a store
                  </option>
                  {allStores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </Select>
              </Field>
              <input type="hidden" name="status" value="active" />
              <DialogActions className="w-full">
                <SubmitButton variant="primary">Save</SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </div>
        </ActionGate>
      </Page>
    );
  }
  const storeName = new Map(allStores.map((s) => [s.id, s.name]));
  const otherStores = stores.filter((s) => s.id !== commissaryStoreId);
  // T-645: the search is for the offerings list (the long one), by item name and code.
  const q = readQ(sp.q);
  const offeringsShown = offerings.filter((o) => matchesQuery(q, o.itemName, o.itemCode));

  const branchStoreId =
    sp.branch && links.some((l) => l.branchStoreId === sp.branch) ? sp.branch : undefined;
  const [mapSection, may] = await Promise.all([
    branchStoreId ? mapData(actor.orgId, commissaryStoreId, branchStoreId) : Promise.resolve(undefined),
    withOrgPrincipal(actor.orgId, async (tx) => ({
      manageLinks: await canAct(tx, actor, 'commissary/catalogue/actions.ts:upsertLinkAction', commissaryStoreId),
      removeMap: branchStoreId
        ? await canAct(tx, actor, 'commissary/catalogue/actions.ts:removeMapAction', branchStoreId)
        : false,
      manageOfferings: await canAct(tx, actor, 'commissary/catalogue/actions.ts:upsertOfferingAction', commissaryStoreId),
      manageMap: branchStoreId
        ? await canAct(tx, actor, 'commissary/catalogue/actions.ts:upsertMapAction', branchStoreId)
        : false,
    })),
  ]);

  return (
    <Page density="table" className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Commissary catalogue</h1>
        <PageDescription className="mt-1">
          What a commissary offers, which stores may buy from it, and which of a store&rsquo;s own items each
          commissary line becomes. <strong>A line with no map cannot be ordered or received.</strong>
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <FilterRow>
        <SearchBox q={q} placeholder="Offered item name or code…" />
        <KeepParams params={{ branch: sp.branch, commissary: sp.commissary }} />
      </FilterRow>

      {/* ---- Links ---------------------------------------------------------------------- */}
      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-medium">
            Stores linked to this commissary
            <SignalTip kind="note" label="Stores linked to this commissary">
              <span className="block">A store may only order from a commissary it is linked to.</span>
              <span className="block">Linking also sets the store up as an internal customer for its orders.</span>
            </SignalTip>
          </h2>
          <ActionGate allowed={may.manageLinks}>
          <FormModal trigger="+ Link store" title="Link a store to this commissary" size="md">
<CheckedForm
          rules={COMMISSARY_LINK_RULES}
          action={upsertLinkAction}
          className="flex flex-wrap items-end gap-4"
        >
          <input type="hidden" name="commissaryStoreId" value={commissaryStoreId} />
          <Field label={<span className="text-neutral-600 dark:text-neutral-400">Store</span>} className="text-sm" rule={COMMISSARY_LINK_RULES.branchStoreId}>
            <Select {...nativeAttrs(COMMISSARY_LINK_RULES.branchStoreId)} defaultValue="">
              <option value="" disabled>
                Select a store
              </option>
              {otherStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </Select>
          </Field>
          <label className="text-sm">
            <span className="block text-neutral-600 dark:text-neutral-400">Status</span>
            <Select name="status" defaultValue="active">
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </label>
          <DialogActions className="w-full">
            <SubmitButton variant="primary">
              Save
            </SubmitButton>
          </DialogActions>
        </CheckedForm>
          </FormModal>
          </ActionGate>
        </div>
        {links.length === 0 ? (
          <EmptyNote>No store is linked yet.</EmptyNote>
        ) : (
          <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table aria-label="Linked stores" className="w-full min-w-[480px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Store</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Item map</th>
                </tr>
              </thead>
              <tbody>
                {links.map((l) => (
                  <LinkRow key={l.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2">
                      {l.branchName} <span className="ml-1 font-mono text-xs text-neutral-500">{l.branchCode}</span>
                    </td>
                    <td className="px-4 py-2">{statusLabel(l.status)}</td>
                    <td data-card-action="" className="px-4 py-2">
                      <RowLink href={`/commissary/catalogue?commissary=${commissaryStoreId}&branch=${l.branchStoreId}`}>
                        Map items
                      </RowLink>
                    </td>
                  </LinkRow>
                ))}
              </tbody>
            </table>
          </div>
        )}


      </section>

      {/* ---- Offerings ------------------------------------------------------------------ */}
      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-medium">
            What this commissary offers
            <SignalTip kind="note" label="What this commissary offers">
              <span className="block">Only an active, purchasable item can be offered.</span>
              <span className="block">The manual cost is the last-resort price, used only when the item has no store-price rule and no purchase history.</span>
              <span className="block">The price to stores is read-only here: set it on the item&rsquo;s own page.</span>
            </SignalTip>
          </h2>
          <ActionGate allowed={may.manageOfferings}>
          <FormModal trigger="+ Offer item" title="Offer an item from this commissary" size="md">
<CheckedForm
          rules={COMMISSARY_OFFERING_RULES}
          action={upsertOfferingAction}
          className="flex flex-wrap items-end gap-4"
        >
          <input type="hidden" name="commissaryStoreId" value={commissaryStoreId} />
          <Field label={<span className="text-neutral-600 dark:text-neutral-400">Item</span>} className="text-sm" rule={COMMISSARY_OFFERING_RULES.itemId}>
            <Select {...nativeAttrs(COMMISSARY_OFFERING_RULES.itemId)} defaultValue="">
              <option value="" disabled>
                Select an item
              </option>
              {purchasableItems.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} ({i.baseUnit})
                </option>
              ))}
            </Select>
          </Field>
          <Field label={<span className="text-neutral-600 dark:text-neutral-400">Manual cost (optional)</span>} className="text-sm" rule={COMMISSARY_OFFERING_RULES.manualCost}>
            <Input {...nativeAttrs(COMMISSARY_OFFERING_RULES.manualCost)} placeholder="tier 3 of the price fallback" className="w-full" />
          </Field>
          <DialogActions className="w-full">
            <SubmitButton variant="primary">
              Save
            </SubmitButton>
          </DialogActions>
        </CheckedForm>
          </FormModal>
          </ActionGate>
        </div>
        <SearchCount q={q} shown={offeringsShown.length} total={offerings.length} />
        {offerings.length === 0 ? (
          <EmptyNote>No offerings yet.</EmptyNote>
        ) : offeringsShown.length === 0 ? (
          <NoMatches q={q} clearHref={clearSearchHref('/commissary/catalogue', { commissary: commissaryStoreId, branch: sp.branch })} />
        ) : (
          <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table aria-label="What this commissary offers" className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Item</th>
                  <th className="px-4 py-2 font-medium">Unit</th>
                  <th className="px-4 py-2 text-right font-medium">Manual cost</th>
                  <th className="px-4 py-2 font-medium">Price to stores</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {offeringsShown.map((o) => (
                  <LinkRow key={o.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2">
                      <RowLink href={`/items/${o.itemId}#price-to-stores`}>{o.itemName}</RowLink> <span className="ml-1 font-mono text-xs text-neutral-500">{o.itemCode}</span>
                    </td>
                    <td className="px-4 py-2">{o.baseUnit}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {o.manualCost ? peso(o.manualCost) : '—'}
                    </td>
                    {/* T-638: read-only; the price is set on the item page (Wholesale row), so each one links there. */}
                    <td className="px-4 py-2">
                      <PriceToStoresText view={prices[o.itemId]!} />
                    </td>
                    <td className="px-4 py-2">{statusLabel(o.status)}</td>
                    <td className="px-4 py-2 text-right">
                      <ActionGate allowed={may.manageOfferings}>
                      <RowAction>
                      <form action={upsertOfferingAction}>
                        <input type="hidden" name="commissaryStoreId" value={commissaryStoreId} />
                        <input type="hidden" name="itemId" value={o.itemId} />
                        <input type="hidden" name="manualCost" value={o.manualCost ?? ''} />
                        <input type="hidden" name="status" value={o.status === 'active' ? 'inactive' : 'active'} />
                        <SubmitButton variant="ghost">
                          {o.status === 'active' ? 'Deactivate' : 'Reactivate'}
                        </SubmitButton>
                      </form>
                      </RowAction>
                      </ActionGate>
                    </td>
                  </LinkRow>
                ))}
              </tbody>
            </table>
          </div>
        )}


      </section>

      {/* ---- Item map --------------------------------------------------------------------- */}
      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-medium">
            Item map
            <SignalTip kind="note" label="Item map">
              <span className="block">Which of the store&rsquo;s own items a commissary line becomes.</span>
              <span className="block">The two must use the same unit; nothing is converted for you.</span>
            </SignalTip>
          </h2>
          <ActionGate allowed={Boolean(branchStoreId && mapSection) && may.manageMap}>
          {branchStoreId && mapSection && (
          <FormModal trigger="+ Map item" title="Map a commissary item to a store item" size="md">
<CheckedForm
              rules={COMMISSARY_MAP_RULES}
              action={upsertMapAction}
              className="space-y-4"
            >
              <input type="hidden" name="commissaryStoreId" value={commissaryStoreId} />
              <input type="hidden" name="branchStoreId" value={branchStoreId} />
              <FormGrid>
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Commissary item</span>} className="min-w-0 text-sm" rule={COMMISSARY_MAP_RULES.commissaryItemId}>
                <Select {...nativeAttrs(COMMISSARY_MAP_RULES.commissaryItemId)} defaultValue="" className="w-full">
                  <option value="" disabled>
                    Select an offering
                  </option>
                  {mapSection.commissaryItems.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.baseUnit})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Store item</span>} className="min-w-0 text-sm" rule={COMMISSARY_MAP_RULES.branchItemId}>
                <Select {...nativeAttrs(COMMISSARY_MAP_RULES.branchItemId)} defaultValue="" className="w-full">
                  <option value="" disabled>
                    Select an item
                  </option>
                  {mapSection.branchItems.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.baseUnit})
                    </option>
                  ))}
                </Select>
              </Field>
              <SwitchField name="isLedgerOnly" label="Books only (no stock moves at the store)" />
              <label className="min-w-0 text-sm">
                <span className="block text-neutral-600 dark:text-neutral-400">Expense category (optional)</span>
                <Select name="expenseCategoryId" defaultValue="" className="w-full">
                  <option value="">None</option>
                  {/* ⭐ T-229 slice 2 — active only: this mapping governs FUTURE receipts. */}
                  {EXPENSE_GROUPS.map((g) => {
                    const rows = categories.filter((c) => c.group === g && c.isActive);
                    if (rows.length === 0) return null;
                    return (
                      <optgroup key={g} label={g}>
                        {rows.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.category}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </Select>
              </label>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Save
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
          )}
          </ActionGate>
        </div>

        <FilterRow>
          <input type="hidden" name="commissary" value={commissaryStoreId} />
          <KeepParams params={{ q }} />
          <label className="text-sm">
            <span className="block text-neutral-600 dark:text-neutral-400">Store</span>
            <Select name="branch" defaultValue={branchStoreId ?? ''}>
              <option value="" disabled>
                Pick a linked store
              </option>
              {links.map((l) => (
                <option key={l.branchStoreId} value={l.branchStoreId}>
                  {l.branchName}
                </option>
              ))}
            </Select>
          </label>
        </FilterRow>

        {!branchStoreId || !mapSection ? (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">Pick a store above to map its items.</p>
        ) : (
          <>
            {mapSection.map.length === 0 ? (
              <EmptyNote>No items mapped to {storeName.get(branchStoreId) ?? '—'} yet.</EmptyNote>
            ) : (
              <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
                <table aria-label="Item map" className="w-full min-w-[720px] border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                      <th className="px-4 py-2 font-medium">Commissary item</th>
                      <th className="px-4 py-2 font-medium">Store item</th>
                      <th className="px-4 py-2 font-medium">Ledger only</th>
                      <th className="px-4 py-2 font-medium">Expense category</th>
                      <th className="px-4 py-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {mapSection.map.map((m) => (
                      <tr key={m.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                        <td className="px-4 py-2">
                          {m.commissaryItemName}{' '}
                          <span className="text-xs text-neutral-500">({m.commissaryItemUnit})</span>
                        </td>
                        <td className="px-4 py-2">
                          {m.branchItemName} <span className="text-xs text-neutral-500">({m.branchItemUnit})</span>
                        </td>
                        <td className="px-4 py-2">{m.isLedgerOnly ? 'Yes' : 'No'}</td>
                        <td className="px-4 py-2">
                          {m.expenseGroup
                            ? `${m.expenseGroup} — ${m.expenseCategory}`
                            : '—'}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <ActionGate allowed={may.removeMap}>
                          <form action={removeMapAction}>
                            <input type="hidden" name="id" value={m.id} />
                            <input type="hidden" name="commissaryStoreId" value={commissaryStoreId} />
                            <input type="hidden" name="branchStoreId" value={branchStoreId} />
                            <ConfirmDestructive
                              tier="retype"
                              label="Remove mapping"
                              consequence="Removes this item mapping."
                              expectedName={m.branchItemName}
                            />
                          </form>
                          </ActionGate>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}


          </>
        )}
      </section>
    </Page>
  );
}
