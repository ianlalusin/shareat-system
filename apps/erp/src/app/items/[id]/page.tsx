import Link from 'next/link';
import { ITEMS_PACK_RULES, ITEMS_RENAME_RULES, ITEMS_UNIT_RULES, mergeFieldRules, nativeAttrs } from '@shareat/domain/field-rules';
import { notFound } from 'next/navigation';
import { requirePageAccess } from '../../../lib/page-access';
import { can } from '@shareat/auth';
import { aliasesOf, expenseCategoryOptions, expenseSubcategoryOptions, getItem, itemPrices, itemPriceToStores, mayDecideItemRequests, peso, retireReadout, sellabilityByStore, soldAsLabel, unitHistoryExists, variationsOf, withOrgPrincipal } from '../lib';
import { whoSells } from '../../ap/lib';
import {
  clearStoreSellabilityAction,
  saveItemAction,
  setItemStatusAction,
  setStoreSellabilityAction,
  suggestItemCodeAction,
} from '../actions';
import { ItemCodeField } from '../ItemCodeField';
import { PriceToStoresText, branchPriceLine } from '../price-to-stores';
import { SubcategorySelect } from '../SubcategorySelect';
import { VariationParentPicker } from '../VariationParentPicker';
import { BASE_UNITS, itemKindLabel } from '@shareat/db';
import { PACK_UNITS, isPackUnit, packRecordText, plainNumber } from '@shareat/domain/pack';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { ITEM_EDIT, ITEM_EDIT_FIELD_IDS, ITEM_STORE_SELLABILITY } from '../typed-forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { ChipListField, EditableRecord, RecordSummary } from '@/components/forms';
import { Badge, Banner, ConfirmDestructive, DisclosureCard, Field, FlashBanner, FormGrid, HelpTip, Input, Select, SplitWorkspace, SwitchField, statusLabel, EmptyNote, Table, Th, Td, NumTd } from '@/components/ui';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Item — Shareat System' };
export const dynamic = 'force-dynamic';

/** ₱ per base unit, to 2dp for reading. The stored figure keeps 4 — a per-gram price needs them. */
/**
 * T-371 — a month's bar, as a share of the dearest price seen. Display only. No relational test on a figure read from a
 * string: a ratio that is not finite (a zero peak, or a price that does not read as a number) simply draws no bar.
 */
function barWidth(avgPrice: string, peak: number): string {
  const ratio = Number(avgPrice) / peak;
  return Number.isFinite(ratio) ? `${ratio * 100}%` : '0%';
}

function per(value: string): string {
  return peso(Number(value).toFixed(2));
}

/** Renders a tri-state override as its select value. `null` is "follow the org", never "no". */
function triValue(v: boolean | null | undefined): string {
  return v === true ? 'yes' : v === false ? 'no' : '';
}

/** The typed value of a name the browser sent once (a string) or many times (an array). */
function typedList(v: string | string[] | undefined): string[] | undefined {
  return v === undefined ? undefined : Array.isArray(v) ? v : [v];
}

const yesNo = (v: boolean) => (v ? 'Yes' : 'No');

export default async function ItemDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/items/${id}`);
  if (refusal) return refusal;
  const item = await getItem(actor.orgId, id);
  if (!item) notFound();

  const [{ history, movement, bySupplier }, sellers, byStore, unitLocked] = await Promise.all([
    itemPrices(actor.orgId, id),
    whoSells(actor.orgId, id),
    sellabilityByStore(actor.orgId, id),
    unitHistoryExists(actor.orgId, id),
  ]);
  // T-378 S4 (DEF-600). Presentation aid only: the same gate the action uses, asked here so the form is drawn only for
  // who may use it. `changeItemBaseUnit` stays the enforcement. Pattern: channel-settlements/page.tsx.
  const mayApproveItem = await withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'approve_item', {}));
  // T-638. Same presentation-aid rule: `setItemPricing` (manage_price_lists, admin only) is the gate; the price is drawn for everyone who can open the page.
  const [mayPrice, mayFlags, priceToStores] = await Promise.all([
    withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_price_lists', {})),
    withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_items', {})),
    itemPriceToStores(actor.orgId, id),
  ]);
  const soldWholesale = item.sellableWholesale || byStore.some((s) => s.resolved.sellableWholesale);
  // T-502 S1/S2. An admin (not only a super-admin) keeps the item's expense category and other names; presentation aid, the domain is the gate.
  const mayKeepCatalogue = await mayDecideItemRequests(actor);
  const [aliases, categoryChoices, subcategoryChoices] = await Promise.all([aliasesOf(actor.orgId, id), expenseCategoryOptions(actor.orgId), expenseSubcategoryOptions(actor.orgId)]);
  // T-443 R1. The variations of this item, its parent (if it is one), and - for who may group items - the parents it could go under.
  const variations = await variationsOf(actor.orgId, id);
  const parentItem = item.variantOfItemId ? await getItem(actor.orgId, item.variantOfItemId) : undefined;
  // T-383 R5/B2.4. Advisory readout for the Retire section: active or retired, never merged, and only for who may use it.
  const readout =
    mayApproveItem && (item.status === 'active' || item.status === 'inactive')
      ? await retireReadout(actor.orgId, id)
      : null;
  // A refusal must show where the user acted: the action returns to #retire, so the section repeats its own outcomes.
  const RETIRE_OUTCOMES = [
    'Only a super-admin can rename, retire or restore an item.',
    'This item was merged into another, so it cannot be retired or restored.',
    'Choose Retire or Restore, then try again.',
  ];
  const retireFlash = sp.error && RETIRE_OUTCOMES.includes(sp.error) ? sp.error : null;
  const peak = movement.reduce((m, r) => Math.max(m, Number(r.maxPrice)), 0);

  // T-689 S1. What THIS person may change in the one "Edit item" form. Presentation aid only: every rule owner re-checks on the server,
  // and a field posted without the right is refused there, never silently dropped.
  const may = {
    flags: mayFlags,
    name: mayApproveItem,
    aliases: mayKeepCatalogue && item.status !== 'merged',
    barcode: mayFlags && item.status !== 'merged', // T-728: manage_items, like the flags
    category: mayKeepCatalogue,
    variant: mayApproveItem && item.status !== 'merged' && variations.length === 0,
    pack: mayApproveItem && item.status !== 'merged', // T-795: approve_item, like the unit, but open after the unit is fixed
    unit: mayApproveItem && !unitLocked,
  };
  const packUnit = item.purchaseUnit ?? '';
  const packSize = plainNumber(item.purchaseFactor ?? '');
  const mayEdit = Object.values(may).some(Boolean);
  const editRules = mergeFieldRules('items.editItem', ...(may.name ? [ITEMS_RENAME_RULES] : []), ...(may.unit ? [ITEMS_UNIT_RULES] : []), ...(may.pack ? [ITEMS_PACK_RULES] : []));
  const typed = typedFor(sp, ITEM_EDIT, item.id, actor.personId);
  const typedFields = typed?.kind === 'typed' ? typed.fields : undefined;
  const typedKeep = typedList(typedFields?.['aliasKeep']);
  const typedAdd = typedList(typedFields?.['aliasAdd']);
  // The flash names the control a refusal marks; only this form's own controls count.
  const errorField = sp.field && (Object.values(ITEM_EDIT_FIELD_IDS) as string[]).includes(sp.field) ? sp.field : undefined;

  const categoryLabel = categoryChoices.find((c) => c.id === item.expenseCategoryId)?.label ?? (item.expenseCategoryId ? 'A retired category' : null);
  const subcategoryLabel = subcategoryChoices.find((s) => s.id === item.expenseSubcategoryId)?.name ?? (item.expenseSubcategoryId ? 'A retired sub-category' : null);

  const FLAGS = [
    { key: 'isPurchasable', label: 'Bought from suppliers', org: item.isPurchasable },
    { key: 'sellableRetail', label: 'Sold à la carte', org: item.sellableRetail },
    { key: 'sellableWholesale', label: 'Sold to other stores or buyers (wholesale)', org: item.sellableWholesale },
  ] as const;

  return (
    <Page view="detail" density="table">
      <div>
        <a data-screen-return href="/items" className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}>
          Items
        </a>
        {/* T-689: the item's ONE Edit button sits with its name; the cards below only read. */}
        <div className="mt-1 flex flex-wrap items-start justify-between gap-4">
          <div>
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold">
            {item.name}
            {item.status !== 'active' && <Badge status={item.status} />}
          </h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            <span className="font-mono text-xs">{item.code}</span> · {itemKindLabel(item.kind)} ·
            priced per {item.baseUnit} · {soldAsLabel(item)}
          </p>
          {parentItem && (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              Variation of{' '}
              <a href={`/items/${parentItem.id}`} className="inline-block py-0.5 underline underline-offset-2">{parentItem.name}</a>
            </p>
          )}
          </div>
          <div className="flex flex-wrap items-center gap-4 max-sm:w-full">
          {/* T-728 S4: one QR label for this item (its code). The sheet has its own page; the read gate is /items'. */}
          <a href={`/items/labels?ids=${item.id}`} className={NAV_LINK}>Print label</a>
          {mayEdit && (
            <div className="max-sm:w-full max-sm:[&>span]:flex max-sm:[&>span>button]:w-full">
              <EditableRecord
                action={saveItemAction}
                label={item.name}
                rules={editRules}
                hidden={{
                  itemId: item.id,
                  ...(may.flags ? { flagsSent: '1', o_isPurchasable: item.isPurchasable ? '1' : '0', o_sellableRetail: item.sellableRetail ? '1' : '0', o_sellableWholesale: item.sellableWholesale ? '1' : '0' } : {}),
                  // M1: what this form is OPENED with. The save judges what the person changed against these, so a stale form never overwrites someone else's edit.
                  ...(may.name ? { o_name: item.name, o_code: item.code } : {}),
                  ...(may.aliases ? { o_aliasIds: aliases.map((a) => a.id).join(',') } : {}),
                  ...(may.barcode ? { o_barcode: item.barcode ?? '' } : {}),
                  ...(may.category ? { o_expenseCategoryId: item.expenseCategoryId ?? '', o_expenseSubcategoryId: item.expenseSubcategoryId ?? '' } : {}),
                  ...(may.variant ? { o_parentId: item.variantOfItemId ?? '' } : {}),
                  ...(may.pack ? { o_packUnit: packUnit, o_packSize: packSize } : {}),
                  ...(may.unit ? { o_baseUnit: item.baseUnit } : {}),
                }}
                typed={typed}
                errorField={errorField}
                errorText={sp.error}
              >
                <div className="space-y-8 [&>section+section]:border-t [&>section+section]:border-surface-border [&>section+section]:pt-8">
                  {may.flags && (
                    <section aria-labelledby="edit-flags" className="space-y-4">
                      <div>
                        <h2 id="edit-flags" className="text-sm font-medium">Bought and sold as</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          Switch on what applies to this item everywhere. A store can answer differently on the item page. An item with nothing switched on can be neither bought nor sold.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                        {FLAGS.map((f, i) => (
                          <SwitchField key={f.key} {...(i === 0 ? { id: ITEM_EDIT_FIELD_IDS.flags } : {})} name={f.key} defaultOn={f.org} label={f.label} />
                        ))}
                      </div>
                    </section>
                  )}

                  {(may.name || may.aliases || may.barcode) && (
                    <section aria-labelledby="edit-names" className="space-y-4">
                      <h2 id="edit-names" className="text-sm font-medium">Names</h2>
                      {may.name && (
                        <>
                          <FormGrid layout="grid">
                            <Field rule={ITEMS_RENAME_RULES.name} width="name" label="Name">
                              <Input {...nativeAttrs(ITEMS_RENAME_RULES.name)} id={ITEM_EDIT_FIELD_IDS.name} type="text" defaultValue={item.name} className="w-full" />
                            </Field>
                            <Field rule={ITEMS_RENAME_RULES.code} width="code" label="Code">
                              <Input {...nativeAttrs(ITEMS_RENAME_RULES.code)} id={ITEM_EDIT_FIELD_IDS.code} type="text" defaultValue={item.code} className="w-full" />
                            </Field>
                          </FormGrid>
                          {/* T-386 R10 (q4): the code stays on rename; the tick offers the new suggestion. */}
                          <ItemCodeField
                            nameInputId={ITEM_EDIT_FIELD_IDS.name}
                            mode="rename"
                            canOverride
                            currentCode={item.code}
                            itemId={item.id}
                            suggestAction={suggestItemCodeAction}
                          />
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Past records keep pointing at this item and show its new name. To replace an item measured in the wrong
                            unit: rename this one (for example add &quot;(old)&quot;), add the replacement with the old name, then
                            retire this one.
                          </p>
                        </>
                      )}
                      {may.barcode && (
                        <div className="space-y-2">
                          <FormGrid>
                            <Field width="code" label="Barcode">
                              <Input id={ITEM_EDIT_FIELD_IDS.barcode} name="barcode" type="text" inputMode="text" autoComplete="off" defaultValue={item.barcode ?? ''} placeholder="Scan or type" className="w-full font-mono" />
                            </Field>
                          </FormGrid>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            The maker&apos;s barcode on the pack (EAN or UPC), or any code a supplier prints. Optional, one per item. Our own labels use the item code, not this. Leave it empty to clear it.
                          </p>
                        </div>
                      )}
                      {may.aliases && (
                        <div className="space-y-1">
                          <ChipListField
                            name="alias"
                            inputId={ITEM_EDIT_FIELD_IDS.aliases}
                            label="Other names"
                            placeholder="sili"
                            stored={aliases.map((a) => ({ id: a.id, text: a.alias }))}
                            restoredKeep={typedKeep}
                            restoredAdd={typedAdd}
                          />
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Names people use for {item.name}. Each other name belongs to one item only, and cannot be the official name of another item. Removing one takes effect when you save.
                          </p>
                        </div>
                      )}
                    </section>
                  )}

                  {(may.category || may.variant) && (
                    <section aria-labelledby="edit-filing" className="space-y-4">
                      <h2 id="edit-filing" className="text-sm font-medium">Filing</h2>
                      <FormGrid layout="grid">
                        {may.category && (
                          <>
                            <Field width="long" label="Bought under">
                              <Select id={ITEM_EDIT_FIELD_IDS.category} name="expenseCategoryId" defaultValue={item.expenseCategoryId ?? ''} className="w-full">
                                <option value="">{item.isPurchasable ? 'Choose a category…' : '(none)'}</option>
                                {categoryChoices.map((c) => (
                                  <option key={c.id} value={c.id}>{c.label}</option>
                                ))}
                              </Select>
                            </Field>
                            <Field width="long" label="Sub-category">
                              <SubcategorySelect id={ITEM_EDIT_FIELD_IDS.subcategory} options={subcategoryChoices} defaultCategoryId={item.expenseCategoryId ?? ''} defaultValue={item.expenseSubcategoryId ?? ''} />
                            </Field>
                          </>
                        )}
                        {may.variant && (
                          <Field width="long" label="Variation of">
                            {/* T-737 S2: searched in the database as you type; only items of this item's own kind, never itself. */}
                            <VariationParentPicker id={ITEM_EDIT_FIELD_IDS.variant} name="parentId" kind={item.kind} excludeId={item.id} selected={item.variantOfItemId ? { id: item.variantOfItemId, label: parentItem ? `${parentItem.name} (${parentItem.code})` : 'Chosen item' } : null} />
                          </Field>
                        )}
                      </FormGrid>
                    </section>
                  )}

                  {may.pack && (
                    <section aria-labelledby="edit-pack" className="space-y-4">
                      <div>
                        <h2 id="edit-pack" className="text-sm font-medium">Pack</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          For goods you buy or sell by the pack. Stock is always counted in {item.baseUnit}.
                        </p>
                      </div>
                      <FormGrid>
                        <Field width="short" label="One">
                          <Select id={ITEM_EDIT_FIELD_IDS.pack} name="packUnit" defaultValue={packUnit} className="w-full">
                            <option value="">No pack</option>
                            {/* A buying unit that is not a container (from the old system) stays selectable, so it is never cleared by accident. */}
                            {packUnit && !isPackUnit(packUnit) && <option value={packUnit}>{packUnit}</option>}
                            {PACK_UNITS.map((u) => (
                              <option key={u} value={u}>{u}</option>
                            ))}
                          </Select>
                        </Field>
                        <Field rule={ITEMS_PACK_RULES.packSize} width="short" label={`= how many ${item.baseUnit}`}>
                          <Input {...nativeAttrs(ITEMS_PACK_RULES.packSize)} type="text" autoComplete="off" defaultValue={packSize} className="w-full tabular-nums" />
                        </Field>
                      </FormGrid>
                    </section>
                  )}

                  {may.unit && (
                    <section aria-labelledby="edit-unit" className="space-y-4 rounded-lg border border-surface-border p-4">
                      <h2 id="edit-unit" className="text-sm font-medium">Measured in</h2>
                      <FormGrid layout="grid">
                        <Field rule={ITEMS_UNIT_RULES.baseUnit} width="short" label="Unit">
                          <Select {...nativeAttrs(ITEMS_UNIT_RULES.baseUnit)} id={ITEM_EDIT_FIELD_IDS.unit} defaultValue={item.baseUnit} className="w-full">
                            {BASE_UNITS.map((u) => (
                              <option key={u} value={u}>{u}</option>
                            ))}
                          </Select>
                        </Field>
                      </FormGrid>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Only until the item has stock, counts, invoices, recipes, prices or orders. After that it is fixed.
                      </p>
                    </section>
                  )}
                </div>
              </EditableRecord>
            </div>
          )}
          </div>
        </div>
      </div>

      <FlashBanner flash={sp} />

      <SplitWorkspace
        formTitle="Item settings"
        detailsTitle="Item details and prices"
        form={<div className="min-w-0 space-y-4">
      {/* busiest-first: Bought and sold as (prices change most), then About this item (T-683). */}
      {/*
        DEF-130 / T-149. Three independent facts, and TWO layers: the organisation's answer,
        then the store that differs. Bulgogi sauce is one item — one identity, one price history —
        but Lipa MAKES it and sells it wholesale while another branch buys it in. The override
        table holds only the exceptions, so a store that agrees with the org has no row at all.
      */}
      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <div>
          <h2 className="font-medium">Bought and sold as</h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            What applies to this item everywhere. A store can answer differently below. An item with
            nothing ticked can be neither bought nor sold.
          </p>
        </div>

        <RecordSummary rows={FLAGS.map((f) => ({ label: f.label, value: yesNo(f.org) }))} />
        {!may.flags && <p className="text-sm text-neutral-600 dark:text-neutral-400">Only a manager or admin can change these.</p>}

        {/* T-638 (Ian, 25 Nov): the price a commissary charges stores lives here, on the Wholesale row; Commissary -> Catalogue only reads it. */}
        <div id="price-to-stores" className="space-y-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
          <h3 className="text-sm font-medium">Price to stores (wholesale)</h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            This is what a commissary charges a store. Diner (retail) prices are set under Menu, then Prices.
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Franchise prices (e.g. Padre Garcia) come from their own price list under Customers, then Price lists, and don&apos;t follow this price.
          </p>
          {soldWholesale ? (
            <>
              <p className="text-sm">
                <PriceToStoresText view={priceToStores.base} />
              </p>
              {priceToStores.viaManual.map((m) => (
                <p key={m.storeName} className="text-sm text-neutral-600 dark:text-neutral-400">
                  At {m.storeName}: <PriceToStoresText view={m.view} />
                </p>
              ))}
              {/* T-701 S2: one Edit per record - the price is edited on the Branch tab of /prices; here it is read only. */}
              <p className="text-sm" data-branch-price-line>
                {branchPriceLine(priceToStores.base)}
                {mayPrice ? (
                  <>
                    {' · '}
                    <Link href={`/prices?tab=branch&q=${encodeURIComponent(item.name)}`} className="inline-flex min-h-11 items-center underline underline-offset-4">Change price</Link>
                  </>
                ) : (
                  <span className="text-xs text-neutral-500 dark:text-neutral-400"> · Only an admin can change it.</span>
                )}
              </p>
            </>
          ) : (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Applies once &ldquo;Sold to other stores or buyers (wholesale)&rdquo; is ticked in Edit.
            </p>
          )}
        </div>

        {byStore.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Store exceptions</h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              &ldquo;Use the default&rdquo; is not the same as &ldquo;No&rdquo;. It keeps following the default
              above if that changes. A store that says &ldquo;No&rdquo; keeps its own answer.
            </p>
            <ul className="space-y-2">
              {byStore.map((s) => (
                <li
                  key={s.storeId}
                  className={s.override ? 'space-y-2 rounded border border-neutral-200 p-4 text-sm dark:border-neutral-800' : 'text-sm'}
                >
                  {/*
                    Save and Clear are TWO forms, side by side, not one form with a
                    `formAction` button. A click that lands before React hydrates submits the
                    form natively, and a native submit ignores a server-action `formAction` —
                    "Clear" then SAVED the override instead. Two plain forms behave the same
                    with or without JS.
                  */}
                  {s.override ? (
                  <EditableRecord
                      action={setStoreSellabilityAction}
                      label={`${s.storeName} sellability`}
                      hidden={{ itemId: item.id, storeId: s.storeId }}
                      typed={typedFor(sp, ITEM_STORE_SELLABILITY, s.storeId, actor.personId)}
                      extra={
                        s.override ? (
                          <form action={clearStoreSellabilityAction}>
                            <input type="hidden" name="itemId" value={item.id} />
                            <input type="hidden" name="storeId" value={s.storeId} />
                            <SubmitButton variant="ghost">
                              Clear
                            </SubmitButton>
                          </form>
                        ) : null
                      }
                    >
                      <div className="flex flex-wrap items-end gap-4">
                        <div className="min-w-[8rem]">
                          <div className="font-medium">{s.storeName}</div>
                          <div className="text-xs text-neutral-500 dark:text-neutral-400">
                            {s.override ? 'set for this store' : 'uses the default'}
                            {' · here: '}
                            {soldAsLabel(s.resolved)}
                          </div>
                        </div>
                        {FLAGS.map((f) => (
                          <label key={f.key} className="flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
                            {f.label}
                            <Select name={f.key} defaultValue={triValue(s.override?.[f.key])}>
                              <option value="">Use the default ({f.org ? 'yes' : 'no'})</option>
                              <option value="yes">Yes, here</option>
                              <option value="no">No, here</option>
                            </Select>
                          </label>
                        ))}
                        <label className="flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
                          Why
                          <Input
                            name="note"
                            defaultValue={s.override?.note ?? ''}
                            placeholder="made in-house here"
                            className="w-full min-w-[10rem]"
                          />
                        </label>
                      </div>
                    </EditableRecord>
                  ) : (
                  <DisclosureCard
                    id={`sell-${s.storeId}`}
                    title={s.storeName}
                    action="Set for this store"
                    open={typedFor(sp, ITEM_STORE_SELLABILITY, s.storeId, actor.personId) !== null}
                    meta={`uses the default · here: ${soldAsLabel(s.resolved)}`}
                  >
                  <form action={setStoreSellabilityAction}>
                    <input type="hidden" name="itemId" value={item.id} />
                    <input type="hidden" name="storeId" value={s.storeId} />
                    <div className="flex flex-wrap items-end gap-4">
                      {FLAGS.map((f) => (
                        <label key={f.key} className="flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
                          {f.label}
                          <Select name={f.key} defaultValue={triValue(undefined)}>
                            <option value="">Use the default ({f.org ? 'yes' : 'no'})</option>
                            <option value="yes">Yes, here</option>
                            <option value="no">No, here</option>
                          </Select>
                        </label>
                      ))}
                      <label className="flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
                        Why
                        <Input
                          name="note"
                          defaultValue=""
                          placeholder="made in-house here"
                          className="w-full min-w-[10rem]"
                        />
                      </label>
                    </div>
                    <SubmitButton variant="secondary" className="mt-4">
                      Save
                    </SubmitButton>
                  </form>
                  </DisclosureCard>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* T-599 S4 / T-689 S1: one "About this item" card, read-only. Every change goes through the one Edit button beside the name. */}
      <section aria-label="About this item" className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-medium">About this item</h2>
        <RecordSummary
          rows={[
            { label: 'Name', value: item.name },
            { label: 'Code', value: item.code },
            { label: 'Barcode', value: item.barcode },
            { label: 'Other names', value: aliases.map((a) => a.alias).join(', ') || null },
            { label: 'Bought under', value: categoryLabel },
            { label: 'Sub-category', value: subcategoryLabel },
            { label: 'Variation of', value: parentItem ? `${parentItem.name} (${parentItem.code})` : '(none, a top-level item)' },
            { label: 'Measured in', value: item.baseUnit },
            { label: 'Pack', value: packUnit ? packRecordText(packUnit, packSize, item.baseUnit) : 'No pack' },
          ]}
        />
        {variations.length > 0 && (
          <div className="space-y-1 text-sm">
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              These items are sizes or variations of {item.name}. Each keeps its own code, stock and price history. This item has variations, so it cannot itself be a variation. Detach them first to change that.
            </p>
            <ul className="list-inside list-disc">
              {variations.map((v) => (
                <li key={v.id}>
                  <a href={`/items/${v.id}`} className="inline-block py-0.5 underline underline-offset-2">{v.name}</a>{' '}
                  <span className="font-mono text-xs text-neutral-500">{v.code}</span>
                  {v.status !== 'active' && <span className="ml-2 text-xs text-neutral-500">({statusLabel(v.status)})</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {unitLocked && (
          <p className="flex items-center gap-1 text-sm text-neutral-600 dark:text-neutral-400">
            The unit is fixed, it already has records
            <HelpTip label="Measured in">
              {"This item's unit can no longer change: it already has stock, counts, invoices, recipes, prices or orders recorded in its current unit, and changing it would re-read every one of them in the new unit."}{' '}
              It is measured in {item.baseUnit}.
            </HelpTip>
          </p>
        )}
        {!may.name && <p className="text-sm text-neutral-600 dark:text-neutral-400">Only a super-admin can rename, retire or restore an item.</p>}
        {!may.category && <p className="text-sm text-neutral-600 dark:text-neutral-400">Only an admin can change the expense category or other names.</p>}
        {!mayApproveItem && !unitLocked && <p className="text-sm text-neutral-600 dark:text-neutral-400">Only a super-admin can change an item&apos;s unit. It is measured in {item.baseUnit}.</p>}
        {!mayApproveItem && variations.length === 0 && (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {parentItem ? 'Only a super-admin can change which item this is a variation of.' : 'No variations. Only a super-admin can group items as variations.'}
          </p>
        )}
      </section>

        </div>}
        details={<div className="min-w-0 space-y-4">
      {sellers.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Who sells this</h2>
          {sellers.length === 1 && (
            <p className="text-xs text-warning-ink">
              Only one supplier, so there is no backup for this item.
            </p>
          )}
          <ul className="flex flex-wrap gap-2 text-sm">
            {sellers.map((s) => (
              <li
                key={s.supplierId}
                className="rounded-lg border border-neutral-200 px-4 py-2 dark:border-neutral-800"
              >
                <a href={`/ap/suppliers/${s.supplierId}`} className="underline hover:no-underline">
                  {s.supplierName}
                </a>
                <span className="ml-2 text-xs text-neutral-500 dark:text-neutral-400">
                  {s.source === 'observed'
                    ? `billed ${s.timesBilled}× since ${s.firstSeenOn ? formatBusinessDayLong(s.firstSeenOn) : 'the start'}`
                    : 'declared — never billed'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {history.length === 0 ? (
        <EmptyNote>No prices yet. Record a supplier invoice with this item on a line and its history starts here.</EmptyNote>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="font-medium">Price by month</h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              The average is total spent ÷ total {item.baseUnit} bought, so a big cheap purchase counts for more than a small dear one.
            </p>
            <div className="relative overflow-x-auto space-y-1">
              {movement.map((m) => (
                <div key={m.month} className="flex min-w-[30rem] items-center gap-2 text-sm">
                  <span className="w-28 shrink-0 text-xs">{formatBusinessDateTime(new Date(`${m.month}-01T00:00:00+08:00`), { month: 'long', year: 'numeric' })}</span>
                  <div className="h-5 flex-1 overflow-hidden rounded bg-neutral-100 dark:bg-neutral-900">
                    <div
                      className="h-full rounded bg-neutral-800 dark:bg-neutral-200"
                      style={{ width: barWidth(m.avgPrice, peak) }}
                    />
                  </div>
                  <span className="w-28 shrink-0 text-right font-mono tabular-nums">
                    {per(m.avgPrice)}
                  </span>
                  <span className="w-32 shrink-0 text-right text-xs text-neutral-500 dark:text-neutral-400">
                    {per(m.minPrice)}–{per(m.maxPrice)} ({m.observations})
                  </span>
                </div>
              ))}
            </div>
          </section>

          {bySupplier.length > 1 && (
            <section className="space-y-2">
              <h2 className="font-medium">By supplier — cheapest first</h2>
              <Table className="min-w-[520px]">
                <thead>
                  <tr>
                    <Th scope="col">Supplier</Th>
                    <Th numeric scope="col">Average</Th>
                    <Th numeric scope="col">Last</Th>
                    <Th numeric scope="col">Times bought</Th>
                  </tr>
                </thead>
                <tbody>
                  {bySupplier.map((s) => (
                    <tr key={s.supplierId}>
                      <Td>{s.supplierName}</Td>
                      <NumTd className="font-mono">{per(s.avgPrice)}</NumTd>
                      <NumTd className="font-mono">
                        {per(s.lastPrice)}
                        <span className="ml-2 text-xs text-neutral-500">{formatBusinessDayLong(s.lastDate)}</span>
                      </NumTd>
                      <NumTd>{s.observations}</NumTd>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </section>
          )}

          <section className="space-y-2">
            <h2 className="font-medium">Every price paid</h2>
            <Table className="min-w-[640px]">
              <thead>
                <tr>
                  <Th scope="col">Date</Th>
                  <Th scope="col">Supplier</Th>
                  <Th scope="col">Billed as</Th>
                  <Th numeric scope="col">Per {item.baseUnit}</Th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.invoiceId + h.invoiceDate}>
                    <Td>{formatBusinessDayLong(h.invoiceDate)}</Td>
                    <Td>{h.supplierName}</Td>
                    <Td className="text-neutral-500 dark:text-neutral-400">
                      {h.quantity} {h.purchaseUnit} @ {per(h.unitPrice)}
                    </Td>
                    <NumTd className="font-mono">{per(h.basePrice)}</NumTd>
                  </tr>
                ))}
              </tbody>
            </Table>
          </section>
        </>
      )}

        </div>}
      />

      {/* T-383 R6/B2.4. Retire or restore: super-admin only, never for a merged item. The domain (`setItemStatus`) is the enforcement. */}
      {mayApproveItem && readout && (
        <section id="retire" className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">{item.status === 'active' ? 'Retire item' : 'Restore item'}</h2>
          {retireFlash && (
            <Banner tone="error">{retireFlash}</Banner>
          )}
          {item.status === 'inactive' && <p className="text-sm font-medium">Retired.</p>}
          {readout.onHand.length > 0 && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {`Still holds stock at: ${readout.onHand.map((r) => `${r.storeName} (${r.quantity} ${item.baseUnit})`).join(', ')}. ${
                item.status === 'inactive'
                  ? 'It can still be used, wasted, moved and counted until it runs out.'
                  : 'It stays on count sheets until counted out.'
              }`}
            </p>
          )}
          {readout.activeMenuRules > 0 && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {`${readout.activeMenuRules} menu stock ${readout.activeMenuRules === 1 ? 'rule' : 'rules'} still use it. Change the menu rule before retiring.`}
            </p>
          )}
          {readout.activeRecipes > 0 && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {`${readout.activeRecipes} live ${readout.activeRecipes === 1 ? 'recipe' : 'recipes'} still use it.`}
            </p>
          )}
          {item.status === 'active' ? (
            <form action={setItemStatusAction} className="space-y-2">
              <input type="hidden" name="itemId" value={item.id} />
              <input type="hidden" name="status" value="inactive" />
              <ConfirmDestructive
                tier="retype"
                label="Retire item"
                consequence="Retires this item. Every record stays, and it can be restored."
                expectedName={item.name}
              />
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Retiring keeps every record. It can no longer be ordered, received, priced, mapped to a POS item or put on a new recipe. Stock already on hand can still be used, wasted, moved and counted until it runs out. You can restore it.
              </p>
            </form>
          ) : (
            <form action={setItemStatusAction}>
              <input type="hidden" name="itemId" value={item.id} />
              <input type="hidden" name="status" value="active" />
              <SubmitButton variant="secondary">Restore</SubmitButton>
            </form>
          )}
        </section>
      )}
    </Page>
  );
}
