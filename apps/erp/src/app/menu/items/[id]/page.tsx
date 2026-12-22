import Link from 'next/link';
import { notFound } from 'next/navigation';
import { heldCapabilities } from '@shareat/auth';
import { navHrefAllowed } from '@/lib/route-capability';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash, type FlashFields } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { ChevronIcon } from '@/components/shell/icons';
import { CheckAllButtons, CheckedForm, EditableRecord } from '@/components/forms';
import {
  MENU_DEPLETION_RULES,
  MENU_ITEM_EDIT_RULES,
  MENU_OPTION_GROUP_RULES,
  MENU_OPTION_VALUE_RULES,
  MENU_VARIANT_RULES,
  nativeAttrs,
} from '@shareat/domain/field-rules';
import { Badge, Banner, Checkbox, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, Select, SignalTip, SwitchField, Table, Td, Textarea, Th, EmptyNote } from '@/components/ui';
import {
  addOptionValueAction,
  addVariantAction,
  createOptionGroupAction,
  editItemAction,
  editOptionGroupAction,
  editOptionValueAction,
  removeItemPhotoAction,
  setItemPhotoAction,
  linkOptionGroupAction,
  setAllowedFlavoursAction,
  setDepletionRuleAction,
  setPackageRefillsAction,
  unlinkOptionGroupAction,
} from './actions';
import { MENU_ITEM, MENU_OPTION_GROUP, MENU_OPTION_VALUE } from './typed-forms';
import { PACKAGE_FLAVOUR_LIMITS } from '@shareat/domain';
import { flavourCardLevels, flavourPickChoices, inheritingVariants } from '../../flavour-levels';
import { listActiveRecipes, listActiveStockItems, loadItemPage, withOrgPrincipal, type AllowedFlavours, type ItemPageData, type OfferHistoryRow, type OptionGroupView } from '../../lib';
import { NAV_LINK } from '@/components/action-link';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { getMenuItemPhoto } from '@shareat/domain';

export const metadata = { title: 'Menu item - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

const TYPE_LABEL: Record<string, string> = { a_la_carte: 'À la carte', package: 'Package', refill: 'Refill' };
const MODE_LABEL: Record<string, string> = { direct: 'Uses a stock item', recipe: 'Uses a recipe', no_stock: 'Uses no stock' };
const CHANNEL_LABEL: Record<string, string> = { store: 'Store', online: 'Online' };
const STATE_LABEL: Record<OfferHistoryRow['state'], string> = { in_force: 'Current', scheduled: 'Scheduled', replaced: 'Replaced' };

/** A percent figure without its trailing zeros: 7.5000 reads 7.5. */
const plainPercent = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);
const signed = (v: string): string => (v.startsWith('-') ? v : `+${v}`);

function priceText(r: OfferHistoryRow): string {
  if (r.withdrawn) return 'Withdrawn';
  if (r.pricingMode === 'percent_markup') return `Store price ${signed(plainPercent(r.markupPercent ?? '0'))}%`;
  if (r.pricingMode === 'fixed_markup') return `Store price ${signed(r.fixedMarkupAmount ?? '0.00')}`;
  if (r.amount === null) return 'Offered (no price)';
  if (r.bundleHeads !== null) return `${r.amount} for ${r.bundleHeads} guests, ${r.extraHeadAmount ?? '0.00'} each extra`;
  return r.amount;
}

export default async function MenuItemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SearchParams> }) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/menu/items/${id}`);
  if (refusal) return refusal;

  const loaded = await withOrgPrincipal(actor.orgId, async (tx) => {
    const data = await loadItemPage(tx, actor, id);
    if (!data) return null;
    const held = await heldCapabilities(tx, actor);
    const canRule = held.has('set_menu_depletion');
    const stockItems = canRule ? await listActiveStockItems(tx, actor.orgId) : [];
    const recipes = canRule ? await listActiveRecipes(tx, actor.orgId) : [];
    const photo = held.has('manage_menu') ? await getMenuItemPhoto(tx, actor.orgId, id) : null;
    return { data, held, stockItems, recipes, photo };
  });
  if (!loaded) notFound();
  const { data, held, stockItems, recipes, photo } = loaded;
  const canManage = held.has('manage_menu');
  const canAddItem = held.has('add_menu_item');
  const canRule = held.has('set_menu_depletion');
  const { item } = data;
  const variantName = (variantId: string) => data.variants.find((v) => v.id === variantId)?.label ?? 'Default';
  const storeName = (storeId: string) => data.stores.find((s) => s.id === storeId)?.name ?? '';

  return (
    <Page view="detail" sectioned density="table" className="space-y-4">
      <PageHeader title={item.name} description={<>
            {`${TYPE_LABEL[item.itemType] ?? item.itemType}${item.itemType === 'a_la_carte' ? ` in ${data.category?.name ?? 'no category'}` : ''}. ${item.description ?? ''}`}
          </>} actions={
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Badge status={item.status} />
          <Link href="/menu" className={NAV_LINK}>
            Back to the menu
          </Link>
          {navHrefAllowed('/prices', held) && (
            <Link href="/prices" className={NAV_LINK}>
              Prices
            </Link>
          )}
        </div>
      } />

      <FlashBanner flash={sp} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}


      {/* T-652: ONE grid; DOM order is the phone order (details, prices, variants, refills, option groups). From lg the narrow cards sit LEFT and the
          wide ones RIGHT, with Prices by store first in the wide column. Two independent float stacks (left: details, refills; right: prices, variants, option groups), each `clear`ing only its own side, so the right column never waits for the left one (no gap under Prices when Item details is taller). An empty cell is `empty:hidden`, so it adds no phone gap (Ian, 28 Nov 2026: "move the prices per store card to the right so it is wider"). */}
      <div className="min-w-0 lg:flow-root">
        <div className="min-w-0 mb-4 empty:hidden lg:float-left lg:clear-left lg:w-[calc((100%-1rem)/3)]">
      {canManage && (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="text-lg font-semibold">Item details</h2>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
            {item.status === 'active' ? `Position ${data.position.at} of ${data.position.of}${item.itemType === 'a_la_carte' ? ` in ${data.category?.name ?? 'its category'}` : ''} ·` : 'A retired item has no place in the order ·'}
            <Link href={`/menu/arrange?category=${item.categoryId}&menuItem=${item.id}`} className={NAV_LINK}>
              Arrange order
            </Link>
          </p>
          <EditableRecord action={editItemAction} rules={MENU_ITEM_EDIT_RULES} label={item.name}
            summary={[
              { label: 'Name', value: item.name },
              { label: 'Description', value: item.description },
              ...(item.itemType === 'a_la_carte' ? [{ label: 'Category', value: data.category?.name }] : []),
              { label: 'Status', value: item.status === 'active' ? 'Active' : 'Retired' },
              ...(item.itemType === 'refill' ? [{ label: 'Refill', value: item.refillIsSide ? 'Other refill (keeps a quantity)' : 'Meat (one per request)' }] : []),
            ]}
            hidden={{ menuItemId: item.id }} typed={typedFor(sp, MENU_ITEM, item.id, actor.personId)}>
            <FormGrid>
              <Field label="Name" className="text-sm" rule={MENU_ITEM_EDIT_RULES.name}>
                <Input {...nativeAttrs(MENU_ITEM_EDIT_RULES.name)} defaultValue={item.name} className="w-full" />
              </Field>
              <Field label="Description" className="text-sm">
                <Input name="description" defaultValue={item.description ?? ''} className="w-full" />
              </Field>
              {item.itemType === 'a_la_carte' && (
                <Field label="Category" className="text-sm">
                  <Select name="categoryId" defaultValue={item.categoryId} className="w-full">
                    {/* The item's current category is always an option, even a hidden built-in one, so saving another field never moves the item. */}
                    {[...(data.category && !data.categories.some((c) => c.id === data.category!.id) ? [data.category] : []), ...data.categories]
                      .filter((c) => c.status === 'active' || c.id === item.categoryId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </Select>
                </Field>
              )}
              <Field label="Status" className="text-sm">
                <Select name="status" defaultValue={item.status} className="w-full">
                  <option value="active">Active</option>
                  <option value="retired">Retired</option>
                </Select>
              </Field>
              {item.itemType === 'refill' && (
                <div className="text-sm">
                  <input type="hidden" name="refillIsSideSent" value="1" />
                  <SwitchField name="refillIsSide" defaultOn={item.refillIsSide} label="Other refill" text="Other refill (rice, cheese): can be ordered in quantity. Leave off for a meat: one per request." />
                </div>
              )}
            </FormGrid>
          </EditableRecord>
          <div className="flex items-center gap-2 text-sm">
            {photo ? <PhotoThumb purpose="menu_item_photo" label={`Photo of ${item.name}`} existing={{ fileId: photo.fileId, kind: 'image' }} size="sm" /> : null}
            <span className="text-muted">{photo ? 'Photo on the diner menu.' : 'No photo: diners see a text card.'}</span>
            <FormModal trigger={photo ? 'Change photo' : 'Add photo'} triggerVariant="ghost" title="Menu photo" size="md">
              <div className="space-y-2">
                <p className="text-sm text-muted">Shown to diners as a square picture on the phone menu.</p>
                <form action={setItemPhotoAction} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="menuItemId" value={item.id} />
                  <PhotoUpload name="photo" purpose="menu_item_photo" label="Menu photo" existing={photo ? { fileId: photo.fileId, kind: 'image' } : undefined} />
                  <DialogActions>
                    <SubmitButton variant="primary">
                      Save photo
                    </SubmitButton>
                  </DialogActions>
                </form>
                {photo ? (
                  <form action={removeItemPhotoAction}>
                    <input type="hidden" name="menuItemId" value={item.id} />
                    <DialogActions>
                      <SubmitButton variant="secondary" icon={null}>
                        Remove photo
                      </SubmitButton>
                    </DialogActions>
                  </form>
                ) : null}
              </div>
            </FormModal>
          </div>
        </section>
      )}
        </div>
        <div className="min-w-0 mb-4 lg:float-right lg:clear-right lg:w-[calc((100%-1rem)*2/3-1px)]">
      <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
        <h2 className="text-lg font-semibold">Prices by store</h2>
        {data.offers.length === 0 ? (
          <EmptyNote>No price has been set for this item at your stores yet.</EmptyNote>
        ) : (
          <Table dense>
            <thead>
              <tr>
                <Th>Store</Th>
                <Th>Variant</Th>
                <Th>Channel</Th>
                <Th>From</Th>
                <Th>Price</Th>
                <Th>State</Th>
              </tr>
            </thead>
            <tbody>
              {data.offers.map((r) => (
                <tr key={`${r.storeId}|${r.variantId}|${r.channel}|${r.effectiveFrom.toISOString()}`}>
                  <Td>{storeName(r.storeId)}</Td>
                  <Td>{variantName(r.variantId)}</Td>
                  <Td>{CHANNEL_LABEL[r.channel] ?? r.channel}</Td>
                  <Td>{formatBusinessDateTime(r.effectiveFrom, { dateStyle: 'long', timeStyle: 'short' })}</Td>
                  <Td>{priceText(r)}</Td>
                  <Td>{r.state === 'in_force' ? <Badge tone="success" label={STATE_LABEL[r.state]} /> : r.state === 'scheduled' ? <Badge tone="info" label={STATE_LABEL[r.state]} /> : <Badge tone="closed" label={STATE_LABEL[r.state]} />}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {navHrefAllowed('/prices', held) && (
          <p className="text-sm">
            <Link href="/prices" className={NAV_LINK}>
              Set or change prices
            </Link>
          </p>
        )}
      </section>
        </div>
        <div className="min-w-0 mb-4 lg:float-right lg:clear-right lg:w-[calc((100%-1rem)*2/3-1px)]">
      <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-lg font-semibold">Variants and stock use</h2>
          {canAddItem && (
            <FormModal trigger="+ Add variant" triggerVariant="secondary" title="Add a variant" size="sm">
              <CheckedForm rules={MENU_VARIANT_RULES} action={addVariantAction} className="space-y-4">
                <input type="hidden" name="menuItemId" value={item.id} />
                <FormGrid>
                  <Field label="Label (for example Large)" className="text-sm" rule={MENU_VARIANT_RULES.label}>
                    <Input {...nativeAttrs(MENU_VARIANT_RULES.label)} className="w-full" />
                  </Field>
                </FormGrid>
                <DialogActions>
                  <SubmitButton variant="primary">
                    Save
                  </SubmitButton>
                </DialogActions>
              </CheckedForm>
            </FormModal>
          )}
        </div>
        {data.variants.map((v) => {
          const rules = data.rules.filter((r) => r.variantId === v.id);
          return (
            <div key={v.id} className="space-y-2 border-t border-surface-border pt-4 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-4">
                <h3 className="font-medium">{v.label ?? 'Default'}</h3>
                {v.status === 'retired' && <Badge status="retired" />}
                {rules.length === 0 && <Badge tone="warning" label="No stock rule" />}
              </div>
              {rules.length > 0 && (
                <Table>
                  <thead>
                    <tr>
                      <Th>From</Th>
                      <Th>Uses</Th>
                      <Th>What</Th>
                      <Th numeric>Per sale</Th>
                      <Th>State</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rules.map((r) => (
                      <tr key={r.id}>
                        <Td>{formatBusinessDateTime(r.effectiveFrom, { dateStyle: 'long', timeStyle: 'short' })}</Td>
                        <Td>{MODE_LABEL[r.mode] ?? r.mode}</Td>
                        <Td>{r.mode === 'direct' ? (r.stockItemName ?? '') : r.mode === 'recipe' ? (r.recipeName ?? '') : ''}</Td>
                        <Td className="text-right tabular-nums">{r.quantityPerSale ?? ''}</Td>
                        <Td>{r.inForce ? <Badge tone="success" label="Current" /> : r.effectiveFrom > data.now ? <Badge tone="info" label="Scheduled" /> : <Badge tone="closed" label="Replaced" />}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {canRule && v.status === 'active' && (
                <FormModal trigger="Stock rule" triggerLabel="Stock rule (set one)" triggerIcon={null} triggerVariant={rules.length === 0 ? 'primary' : 'secondary'} title={`Set stock rule — ${v.label ?? 'Default'}`} size="md">
                <CheckedForm rules={MENU_DEPLETION_RULES} action={setDepletionRuleAction} className="space-y-4">
                  <input type="hidden" name="menuItemId" value={item.id} />
                  <input type="hidden" name="variantId" value={v.id} />
                  <FormGrid>
                    <Field label="A sale uses" className="text-sm">
                      <Select name="mode" defaultValue="direct" className="w-full">
                        <option value="direct">A stock item</option>
                        <option value="recipe">A recipe</option>
                        <option value="no_stock">Nothing from stock</option>
                      </Select>
                    </Field>
                    <Field label="Stock item" className="text-sm">
                      <Select name="stockItemId" defaultValue="" className="w-full">
                        <option value="">-</option>
                        {stockItems.map((s) => (
                          <option key={s.id} value={s.id}>
                            {`${s.code} - ${s.name} (${s.baseUnit})`}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Recipe" className="text-sm">
                      <Select name="recipeId" defaultValue="" className="w-full">
                        <option value="">-</option>
                        {recipes.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Quantity per sale" className="text-sm" rule={MENU_DEPLETION_RULES.quantityPerSale}>
                      <Input {...nativeAttrs(MENU_DEPLETION_RULES.quantityPerSale)} className="w-full" />
                    </Field>
                    <details className="text-sm">
                      <summary className="inline-flex min-h-6 cursor-pointer items-center gap-1 underline"><ChevronIcon aria-hidden="true" className="h-4 w-4 -rotate-90 transition-transform [details[open]_&]:rotate-0" />Schedule for later</summary>
                      <Field label="From (Manila time, empty = now)" className="text-sm">
                        <Input type="datetime-local" name="effectiveFrom" className="w-full" />
                      </Field>
                    </details>
                  </FormGrid>
                  <DialogActions>
                    <SubmitButton variant="primary">
                      Save
                    </SubmitButton>
                  </DialogActions>
                </CheckedForm>
                </FormModal>
              )}
            </div>
          );
        })}
      </section>
        </div>
        <div className="min-w-0 mb-4 empty:hidden lg:float-left lg:clear-left lg:w-[calc((100%-1rem)/3)]">
      {item.itemType === 'package' && (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="text-lg font-semibold">Refills this package allows</h2>
          {data.variants.map((v) => {
            const ticked = data.refillsByVariant.get(v.id) ?? new Set<string>();
            return (
              <div key={v.id} className="space-y-2">
                <h3 className="font-medium">{v.label ?? 'Default'}</h3>
                {!canManage ? (
                  <p className="text-sm">{data.refillChoices.filter((r) => ticked.has(r.id)).map((r) => r.name).join(', ') || 'No refills.'}</p>
                ) : data.refillChoices.length === 0 ? (
                  <p className="text-sm text-muted">There are no refill items yet.</p>
                ) : (
                  <form action={setPackageRefillsAction} className="flex flex-wrap items-center gap-4">
                    <input type="hidden" name="menuItemId" value={item.id} />
                    <input type="hidden" name="packageVariantId" value={v.id} />
                    {data.refillChoices.map((r) => (
                      <Checkbox key={r.id} name="refillItemIds" value={r.id} defaultChecked={ticked.has(r.id)} label={r.name} />
                    ))}
                    <CheckAllButtons name="refillItemIds" subject={`refills for ${v.label ?? 'Default'}`} />
                    <SubmitButton variant="secondary" icon={null}>
                      Save
                    </SubmitButton>
                  </form>
                )}
              </div>
            );
          })}
        </section>
      )}

      {(item.itemType === 'package' || item.itemType === 'refill') && (
        <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
          <h2 className="text-lg font-semibold">{item.itemType === 'package' ? 'Flavours this package allows' : 'Flavours this refill allows'}</h2>
          {(() => {
            // The link is edited at the level where it exists: on the item (every variant) or per variant. Nothing set yet: a package is set per variant, a refill on the item.
            const isRefill = item.itemType === 'refill';
            const onItem = data.flavoursForItem?.linked === true;
            const variantLinked = data.variants.some((v) => data.flavoursByVariant.get(v.id)?.linked === true);
            const { item: showItem, variants: showVariants } = flavourCardLevels(item.itemType as 'package' | 'refill', onItem, variantLinked);
            // Mixed case: a variant with no link of its own uses the item's (rule I9). Its card is read-only; the item card says which variants it changes.
            const linkedIds = new Set(data.variants.filter((v) => data.flavoursByVariant.get(v.id)?.linked === true).map((v) => v.id));
            const inheriting = showItem && showVariants ? inheritingVariants(onItem, data.variants, linkedIds) : [];
            const inheritingIds = new Set(inheriting.map((v) => v.id));
            return (
              <>
                {showItem && (
                  <FlavourCard
                    data={data}
                    canManage={canManage}
                    itemId={item.id}
                    variantId={null}
                    isRefill={isRefill}
                    heading={isRefill ? item.name : 'Every variant'}
                    note={
                      isRefill
                        ? undefined
                        : showVariants
                          ? `Changes every size without its own flavours${inheriting.length > 0 ? `: ${inheriting.map((v) => v.label ?? 'Default').join(', ')}` : ''}.`
                          : 'These flavours are set on the whole package, so saving here changes every variant.'
                    }
                    allowed={data.flavoursForItem}
                  />
                )}
                {showVariants &&
                  data.variants.map((v) => (
                    <FlavourCard
                      key={v.id}
                      data={data}
                      canManage={canManage}
                      itemId={item.id}
                      variantId={v.id}
                      isRefill={isRefill}
                      heading={v.label ?? 'Default'}
                      inherited={inheritingIds.has(v.id) ? data.flavoursForItem : null}
                      allowed={data.flavoursByVariant.get(v.id) ?? null}
                    />
                  ))}
              </>
            );
          })()}
        </section>
      )}
        </div>
        <div className="min-w-0 mb-4 lg:float-right lg:clear-right lg:w-[calc((100%-1rem)*2/3-1px)]">
      <OptionGroups data={data} canManage={canManage} sp={sp} actorId={actor.personId} />
        </div>
      </div>
    </Page>
  );
}

/**
 * T-653: the flavours one package variant (or one refill item) allows, ticked from THE flavour list. Select all / Clear tick the boxes on the page; Save sends the ticks.
 * A package picks 1 to 3 by default (the boxes below); a refill always picks exactly one (not shown; the domain forces it). The card edits the link where it exists: variantId null
 * means the link on the ITEM (every variant of a package, or the refill item), a variant id means that variant's own link. Ticked boxes are the flavours the link allows; a link
 * that allows every flavour shows every box ticked, and one that does not exist shows none.
 */
function FlavourCard({
  data,
  canManage,
  itemId,
  variantId,
  isRefill,
  heading,
  note,
  inherited,
  allowed,
}: {
  data: ItemPageData;
  canManage: boolean;
  itemId: string;
  variantId: string | null;
  isRefill: boolean;
  heading: string;
  note?: string | undefined;
  /** The item's link, when this variant has none of its own and so uses it: the card is read-only. */
  inherited?: AllowedFlavours | null | undefined;
  allowed: AllowedFlavours | null;
}) {
  const list = data.flavourList;
  const ticked = new Set(allowed?.linked ? (allowed.optionValueIds.length > 0 ? allowed.optionValueIds : (list ?? []).map((f) => f.id)) : []);
  const names = (list ?? []).filter((f) => ticked.has(f.id)).map((f) => f.name);
  const inheritedNames = inherited?.linked ? (list ?? []).filter((f) => (inherited.optionValueIds.length > 0 ? inherited.optionValueIds.includes(f.id) : true)).map((f) => f.name) : [];
  // The stored limits are the selects' starting values (a package's own, else guests pick 1 to 3), never above the flavours ticked (the server refuses that).
  const pick = flavourPickChoices(allowed ? { min: allowed.min, max: allowed.max } : null, ticked.size, PACKAGE_FLAVOUR_LIMITS);
  const minAttrs = { defaultValue: String(pick.min) };
  const maxAttrs = { defaultValue: String(pick.max) };
  return (
    <div className="space-y-2">
      {(!isRefill || variantId !== null) && <h3 className="font-medium">{heading}</h3>}
      {note && <p className="text-sm text-muted">{note}</p>}
      {inherited ? (
        <p className="text-sm">
          <span className="text-muted">Uses the package&apos;s flavours: </span>
          {inheritedNames.length > 0 ? inheritedNames.join(', ') : 'No flavours.'}
        </p>
      ) : !canManage ? (
        <p className="text-sm">{names.length > 0 ? names.join(', ') : 'No flavours.'}</p>
      ) : list === null ? (
        <p className="text-sm text-muted">
          You have not started your flavour list yet.{' '}
          <Link href="/menu/flavours" className={NAV_LINK}>
            Start your flavour list
          </Link>
        </p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted">
          The flavour list is empty.{' '}
          <Link href="/menu/flavours" className={NAV_LINK}>
            Add flavours
          </Link>
        </p>
      ) : (
        <form action={setAllowedFlavoursAction} className="space-y-4">
          <input type="hidden" name="menuItemId" value={itemId} />
          {variantId !== null && <input type="hidden" name="packageVariantId" value={variantId} />}
          <div className="flex flex-wrap items-center gap-4">
            {list.map((f) => (
              <Checkbox key={f.id} name="optionValueIds" value={f.id} defaultChecked={ticked.has(f.id)} label={f.name} />
            ))}
            <CheckAllButtons name="optionValueIds" subject={`flavours for ${heading}`} />
          </div>
          {!isRefill && (
            <FormGrid>
              <Field label="Guests pick at least" className="text-sm">
                <Select name="min" {...minAttrs} className="w-full">
                  {pick.minChoices.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Guests pick at most" className="text-sm">
                <Select name="max" {...maxAttrs} className="w-full">
                  {pick.maxChoices.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>
          )}
          <SignalTip kind="help" label="Flavours">
            {!isRefill && <span className="block">The numbers offered here follow the flavours ticked when the page loaded. Tick more flavours, Save, then raise how many guests can pick.</span>}
            <span className="block">{isRefill ? 'A refill always carries exactly one flavour. Untick every flavour to give this refill none.' : 'Untick every flavour to give this package none.'}</span>
          </SignalTip>
          <SubmitButton variant="secondary" icon={null}>
            Save
          </SubmitButton>
        </form>
      )}
    </div>
  );
}

function OptionGroups({ data, canManage, sp, actorId }: { data: ItemPageData; canManage: boolean; sp: FlashFields; actorId: string }) {
  const itemId = data.item.id;
  const where = (g: OptionGroupView) => (g.variantId === null ? 'the whole item' : `the ${data.variants.find((v) => v.id === g.variantId)?.label ?? 'Default'} variant`);
  return (
    <section className="space-y-4 rounded-[14px] border border-surface-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">Option groups</h2>
      {canManage && (
                  <div className="flex flex-wrap items-center gap-4">
          <FormModal trigger="Existing group" triggerLabel="Existing group (add one to this item)" triggerIcon={null} triggerVariant="secondary" title="Add an existing group" size="md">
          <form action={linkOptionGroupAction} className="space-y-4">
            <input type="hidden" name="menuItemId" value={itemId} />
            <FormGrid>
              <Field label="Group" className="text-sm">
                <Select name="optionGroupId" defaultValue="" className="w-full">
                  <option value="">-</option>
                  {data.allGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="To" className="text-sm">
                <Select name="variantId" defaultValue="" className="w-full">
                  <option value="">The whole item</option>
                  {data.variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {`Only the ${v.label ?? 'Default'} variant`}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </form>
          </FormModal>
          <FormModal trigger="+ New group" triggerIcon={null} triggerLabel="New group (a new option group)" triggerVariant="secondary" title="Add an option group" size="md">
          <CheckedForm rules={MENU_OPTION_GROUP_RULES} action={createOptionGroupAction} className="space-y-4">
            <input type="hidden" name="menuItemId" value={itemId} />
            <FormGrid>
              <Field label="Group name (for example Flavour)" className="text-sm" rule={MENU_OPTION_GROUP_RULES.name}>
                <Input {...nativeAttrs(MENU_OPTION_GROUP_RULES.name)} className="w-full" />
              </Field>
              <Field label="Guests pick" className="text-sm">
                <Select name="selectionMode" defaultValue="single" className="w-full">
                  <option value="single">One</option>
                  <option value="multi">Several</option>
                </Select>
              </Field>
              <Field label="At least" className="text-sm" rule={MENU_OPTION_GROUP_RULES.minSelections}>
                <Input {...nativeAttrs(MENU_OPTION_GROUP_RULES.minSelections)} defaultValue="0" className="w-full" />
              </Field>
              <Field label="At most" className="text-sm" rule={MENU_OPTION_GROUP_RULES.maxSelections}>
                <Input {...nativeAttrs(MENU_OPTION_GROUP_RULES.maxSelections)} defaultValue="1" className="w-full" />
              </Field>
              <Field label="Options, one per line" span="full" className="text-sm">
                <Textarea name="values" rows={3} className="w-full" />
              </Field>
            </FormGrid>
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
          </FormModal>
          </div>
      )}
      </div>
      {data.optionGroups.length === 0 && <EmptyNote>No option groups are attached.</EmptyNote>}
      {data.optionGroups.map((g) => (
        <div key={g.linkId} className="space-y-2 border-t border-surface-border pt-4 first:border-t-0 first:pt-0">
          <div className="flex flex-wrap items-center gap-4">
            <h3 className="font-medium">{g.group.name}</h3>
            <span className="text-sm text-muted">
              {`${g.group.selectionMode === 'single' ? 'Pick one' : 'Pick several'}, at least ${g.group.minSelections}, at most ${g.group.maxSelections}. Attached to ${where(g)}.`}
            </span>
            {g.group.status === 'retired' && <Badge status="retired" />}
            {canManage && (
              <form action={unlinkOptionGroupAction}>
                <input type="hidden" name="menuItemId" value={itemId} />
                <input type="hidden" name="linkId" value={g.linkId} />
                <SubmitButton variant="ghost" aria-label={`Detach ${g.group.name} from this item`}>
                  Clear
                </SubmitButton>
              </form>
            )}
          </div>
          <ul className="space-y-2">
            {g.values.map((v) => (
              <li key={v.id} className="space-y-1 text-sm">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="font-medium">{v.name}</span>
                  {v.status === 'retired' && <Badge status="retired" />}
                  {canManage && (
                    <form action={editOptionValueAction}>
                      <input type="hidden" name="menuItemId" value={itemId} />
                      <input type="hidden" name="id" value={v.id} />
                      <input type="hidden" name="status" value={v.status === 'active' ? 'retired' : 'active'} />
                      <SubmitButton variant="ghost" aria-label={`${v.status === 'active' ? 'Retire' : 'Restore'} ${v.name}`}>
                        {v.status === 'active' ? 'Retire' : 'Restore'}
                      </SubmitButton>
                    </form>
                  )}
                </div>
                {canManage && (
                  <EditableRecord action={editOptionValueAction} rules={MENU_OPTION_VALUE_RULES} label={v.name} hidden={{ menuItemId: itemId, id: v.id }} typed={typedFor(sp, MENU_OPTION_VALUE, v.id, actorId)}>
                    <FormGrid>
                      <Field label="Option name" className="text-sm" rule={MENU_OPTION_VALUE_RULES.name}>
                        <Input {...nativeAttrs(MENU_OPTION_VALUE_RULES.name)} defaultValue={v.name} className="w-full" />
                      </Field>
                    </FormGrid>
                  </EditableRecord>
                )}
              </li>
            ))}
          </ul>
          {canManage && (
            <>
              <EditableRecord action={editOptionGroupAction} rules={MENU_OPTION_GROUP_RULES} label={g.group.name} hidden={{ menuItemId: itemId, id: g.group.id }} typed={typedFor(sp, MENU_OPTION_GROUP, g.group.id, actorId)}>
                <FormGrid>
                  <Field label="Group name" className="text-sm" rule={MENU_OPTION_GROUP_RULES.name}>
                    <Input {...nativeAttrs(MENU_OPTION_GROUP_RULES.name)} defaultValue={g.group.name} className="w-full" />
                  </Field>
                  <Field label="Guests pick" className="text-sm">
                    <Select name="selectionMode" defaultValue={g.group.selectionMode} className="w-full">
                      <option value="single">One</option>
                      <option value="multi">Several</option>
                    </Select>
                  </Field>
                  <Field label="At least" className="text-sm" rule={MENU_OPTION_GROUP_RULES.minSelections}>
                    <Input {...nativeAttrs(MENU_OPTION_GROUP_RULES.minSelections)} defaultValue={String(g.group.minSelections)} className="w-full" />
                  </Field>
                  <Field label="At most" className="text-sm" rule={MENU_OPTION_GROUP_RULES.maxSelections}>
                    <Input {...nativeAttrs(MENU_OPTION_GROUP_RULES.maxSelections)} defaultValue={String(g.group.maxSelections)} className="w-full" />
                  </Field>
                </FormGrid>
              </EditableRecord>
              <FormModal trigger="+ Add choice" triggerIcon={null} triggerVariant="ghost" title={`Add a choice to ${g.group.name}`} size="sm">
                <CheckedForm rules={MENU_OPTION_VALUE_RULES} action={addOptionValueAction} className="space-y-4">
                  <input type="hidden" name="menuItemId" value={itemId} />
                  <input type="hidden" name="optionGroupId" value={g.group.id} />
                  <FormGrid>
                    <Field label="New option" className="text-sm" rule={MENU_OPTION_VALUE_RULES.name}>
                      <Input {...nativeAttrs(MENU_OPTION_VALUE_RULES.name)} className="w-full" />
                    </Field>
                  </FormGrid>
                  <DialogActions>
                    <SubmitButton variant="primary">
                      Save
                    </SubmitButton>
                  </DialogActions>
                </CheckedForm>
              </FormModal>
            </>
          )}
        </div>
      ))}

    </section>
  );
}
