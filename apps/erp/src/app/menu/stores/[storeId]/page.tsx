import Link from 'next/link';
import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import { can } from '@shareat/auth';
import { listSoldOutToday, loadStoreSells, type SellsItem, type SellsSlot, type SellsVariant, type SoldOutLine } from '@shareat/domain';
import { MENU_OPTION_PRICE_RULES, MENU_PRICE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { requirePageAccess } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { NAV_LINK } from '@/components/action-link';
import { Badge, Banner, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, Select, SignalTip, SwitchTrack, EmptyState, MENU_ROW_TAP } from '@/components/ui';
import { ROW_LINK_STRETCH } from '@/components/ui/Table';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { isUuid, storesInScope, withOrgPrincipal } from '../../lib';
import { clearSoldOutAction, flavourAction, switchOffAction, switchOnAction } from './actions';

import { FLAVOURS_OFF_WARNING, flavoursOffEverywhere } from './flavour-warning';

export const metadata = { title: 'What a store sells - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  show?: string;
  store?: string;
}

type Show = 'all' | 'on' | 'off' | 'station';
const SHOWS: readonly Show[] = ['all', 'on', 'off', 'station'];
const TYPE_LABEL: Record<string, string> = { a_la_carte: 'À la carte', package: 'Package', refill: 'Refill' };

const slotKey = (s: SellsSlot): string => s.daypartId ?? 'all';
const slotName = (s: SellsSlot): string => s.daypartName ?? 'All day';

/** "Lunch 120.00 · Dinner 140.00", or "All day 120.00", or "Free refill". */
function priceText(v: SellsVariant, isRefill: boolean): string {
  if (isRefill) return 'Free refill';
  return v.formSlots
    .filter((s) => s.amount !== null)
    .map((s) => `${slotName(s)} ${s.amount}`)
    .join(' · ');
}

export default async function StoreSellsPage({ params, searchParams }: { params: Promise<{ storeId: string }>; searchParams: Promise<SearchParams> }) {
  const { storeId } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/menu/stores/${storeId}`);
  if (refusal) return refusal;
  if (!isUuid(storeId)) notFound();
  // T-711: the top bar is the only store switcher. It sends ?store=<id>; this page keeps its store in the path, so follow the top bar's choice.
  if (sp.store && sp.store !== storeId && isUuid(sp.store)) redirect(`/menu/stores/${sp.store}`);

  const loaded = await withOrgPrincipal(actor.orgId, async (tx) => {
    const stores = await storesInScope(tx, actor);
    // A store outside the person's scope is never drawn.
    const store = stores.find((s) => s.id === storeId);
    if (!store) return null;
    const data = await loadStoreSells(tx, actor.orgId, store.id, stores);
    const canPrice = await can(tx, actor, 'set_menu_price', { storeId: store.id });
    // Presentation only: the domain gates every write. A dayparted price is a super admin's to create or remove (T-510 R8).
    const canPair = canPrice && (await can(tx, actor, 'pair_menu_dayparts', {}));
    const canKitchen = await can(tx, actor, 'manage_store_settings', { storeId: store.id });
    // T-654 S2: today's sold-out marks, for a person who sells at this store (the domain gate is `record_sale` here).
    const soldOut: SoldOutLine[] = (await can(tx, actor, 'record_sale', { storeId: store.id })) ? await listSoldOutToday(tx, actor, { storeId: store.id }) : [];
    return { stores, store, data, canPrice, canPair, canKitchen, soldOut };
  });
  if (!loaded) notFound();
  const { store, data, canPrice, canPair, canKitchen, soldOut } = loaded;

  const show: Show = SHOWS.find((s) => s === sp.show) ?? 'all';
  const on = data.items.filter((i) => i.on).length;
  const noStation = data.items.filter((i) => i.noStation).length;
  const keep = (i: SellsItem): boolean => show === 'all' || (show === 'on' && i.on) || (show === 'off' && !i.on) || (show === 'station' && i.noStation);

  return (
    <Page
      density="table"
      title={`What ${store.name} sells`}
      description="Every item on the company menu. Switch an item on to sell it here, off to stop. Switching off keeps every past sale. Prices are per store and per menu hour."
      actions={
        <Link href="/menu" className={NAV_LINK}>
          Back to the menu
        </Link>
      }
    >
      <FlashBanner flash={sp} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}

      {soldOut.length > 0 && (
        <section className="space-y-2" aria-labelledby="sold-out-h">
          <h2 id="sold-out-h" className="flex items-center text-lg font-semibold">
            Sold out today
            <SignalTip kind="help" label="Sold out today">Marked on the POS for today only. Tomorrow they are on sale again by themselves; press Available again to put one back sooner.</SignalTip>
          </h2>
          <ul className="divide-y divide-surface-border rounded-[14px] border border-surface-border">
            {soldOut.map((s) => (
              <li key={`${s.menuItemId}:${s.variantId ?? 'all'}`} className="flex flex-wrap items-center gap-4 p-4">
                <span className="min-w-0 flex-1 font-medium">{s.variantLabel ? `${s.itemName} (${s.variantLabel} size only)` : s.itemName}</span>
                <form action={clearSoldOutAction}>
                  <input type="hidden" name="storeId" value={s.storeId} />
                  <input type="hidden" name="menuItemId" value={s.menuItemId} />
                  <input type="hidden" name="variantId" value={s.variantId ?? ''} />
                  <SubmitButton variant="secondary" icon={null} pendingLabel="Saving…">
                    Available again
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-sm tabular-nums">
        {`${on} on · ${data.items.length - on} off`}
        {noStation > 0 && ` · ${noStation} on with no kitchen station`}
      </p>
      {!canPrice && <p className="text-sm text-muted">You can see what this store sells but not change it.</p>}
      {canPrice && !canPair && data.hasDayparts && (
        <SignalTip kind="locked" label="Switching items on or off">This store prices by menu hours, so only a super admin can switch an item on or off. You can still change a price.</SignalTip>
      )}

      <FilterRow>
        <label className="text-sm">
          <span className="block text-muted">Show</span>
          <Select name="show" defaultValue={show}>
            <option value="all">All items</option>
            <option value="on">On</option>
            <option value="off">Off</option>
            <option value="station">On, no kitchen station</option>
          </Select>
        </label>
        <Link href={`/prices?tab=menu&store=${store.id}`} className={NAV_LINK}>
          Online prices: Menu &gt; Prices
        </Link>
      </FilterRow>

      {data.categories.map((c) => {
        const items = data.items.filter((i) => i.categoryId === c.id && keep(i));
        if (items.length === 0) return null;
        return (
          <section key={c.id} className="space-y-1">
            <h2 className="text-lg font-semibold">{c.name}</h2>
            <ul className="divide-y divide-surface-border rounded-[14px] border border-surface-border">
              {items.map((i) => (
                <ItemRow key={i.itemId} item={i} storeId={store.id} canPrice={canPrice} canPair={canPair} hasDayparts={data.hasDayparts} canKitchen={canKitchen} />
              ))}
            </ul>
          </section>
        );
      })}
      {data.items.filter(keep).length === 0 && <EmptyState size="sm" illustration="magnifier" title="Nothing to show with this filter." />}
    </Page>
  );
}

interface RowProps {
  item: SellsItem;
  storeId: string;
  canPrice: boolean;
  canPair: boolean;
  hasDayparts: boolean;
}

function ItemRow({ item, storeId, canPrice, canPair, hasDayparts, canKitchen }: RowProps & { canKitchen: boolean }) {
  const solo = item.variants.length === 1 && !item.variants[0]?.label;
  const controls = (v: SellsVariant) => <VariantControls item={item} variant={v} storeId={storeId} canPrice={canPrice} canPair={canPair} hasDayparts={hasDayparts} />;
  return (
    <li data-menu-row="" className={`${MENU_ROW_TAP} space-y-2 p-4 first:rounded-t-[14px] last:rounded-b-[14px] sm:p-4`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href={`/menu/items/${item.itemId}`} data-row-link="" className={`inline-flex min-h-6 items-center font-medium underline underline-offset-4 ${ROW_LINK_STRETCH}`}>
          {item.name}
        </Link>
        <span className="text-sm text-muted">{TYPE_LABEL[item.itemType] ?? item.itemType}</span>
        {item.noStation && (
          <span className="inline-flex flex-wrap items-center gap-2">
            <Badge tone="warning" label="Not on the tablet: no kitchen station" />
            {canKitchen && (
              <Link href="/menu?tab=kitchen" className={NAV_LINK}>
                Set up the kitchen
              </Link>
            )}
          </span>
        )}
        {solo && item.variants[0] && <div className="flex flex-wrap items-center gap-4 sm:ml-auto">{controls(item.variants[0])}</div>}
      </div>
      {!solo && (
        <ul className="space-y-2">
          {item.variants.map((v) => (
            <li key={v.variantId} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-surface-border pt-2 sm:pl-4">
              <span className="font-medium">{v.label ?? item.name}</span>
              <div className="flex flex-wrap items-center gap-4 sm:ml-auto">{controls(v)}</div>
            </li>
          ))}
        </ul>
      )}
      {item.flavourGroups.length > 0 && <Flavours item={item} storeId={storeId} canPrice={canPrice} />}
    </li>
  );
}

function VariantControls({ item, variant: v, storeId, canPrice, canPair, hasDayparts }: RowProps & { variant: SellsVariant }) {
  const isRefill = item.itemType === 'refill';
  // A refill and an all-day variant never need a super admin; creating or removing a dayparted price does.
  const structural = v.on ? v.dayparted : hasDayparts && !isRefill;
  const mayFlip = canPrice && (canPair || !structural);
  const name = v.label ? `${item.name}, ${v.label}` : item.name;
  const prices = priceText(v, isRefill);
  const hidden = (
    <>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="variantId" value={v.variantId} />
    </>
  );
  return (
    <>
      {!mayFlip && (v.on ? <Badge tone="success" label="On" /> : <Badge tone="closed" label="Off" />)}
      {v.onlineOnly && <span className="text-sm text-muted">Online only</span>}
      {v.on && prices && <span className="text-sm tabular-nums">{prices}</span>}
      {v.on && mayFlip && (
        <FormModal
          trigger={
            <>
              <SwitchTrack on />
              <span className="text-xs font-semibold">On</span>
            </>
          }
          triggerIcon={null}
          triggerVariant="ghost"
          triggerClassName="!min-h-11 !gap-2 !rounded-full !px-0"
          triggerAttrs={{ role: 'switch', 'aria-checked': true }}
          triggerLabel={`Switch off ${name}`}
          title={`Switch off ${name}?`}
          size="sm"
        >
          <form action={switchOffAction} className="space-y-4">
            {hidden}
            <p className="text-sm">Guests and cashiers can no longer order it here, on the counter or online. Every sale already made is kept. You can switch it on again later.</p>
            <DialogActions>
              <SubmitButton variant="primary">
                Switch off
              </SubmitButton>
            </DialogActions>
          </form>
        </FormModal>
      )}
      {v.on && canPrice && !isRefill && (
        <FormModal trigger="Change prices" triggerIcon={null} triggerVariant="secondary" triggerLabel={`Change the prices of ${name}`} title={`Prices of ${name}`} size="md">
          <PriceForm item={item} variant={v} hidden={hidden} changing />
        </FormModal>
      )}
      {!v.on && mayFlip && (
        <FormModal
          trigger={
            <>
              <SwitchTrack on={false} />
              <span className="text-xs font-semibold">Off</span>
            </>
          }
          triggerIcon={null}
          triggerVariant="ghost"
          triggerClassName="!min-h-11 !gap-2 !rounded-full !px-0"
          triggerAttrs={{ role: 'switch', 'aria-checked': false }}
          triggerLabel={`Switch on ${name}`}
          title={`Switch on ${name}`}
          size="md"
        >
          <PriceForm item={item} variant={v} hidden={hidden} />
        </FormModal>
      )}
    </>
  );
}

/** The price per menu hour (or all day). Nothing is saved until Save; a suggestion is only a starting value. */
function PriceForm({ item, variant: v, hidden, changing }: { item: SellsItem; variant: SellsVariant; hidden: ReactNode; changing?: boolean }) {
  const isRefill = item.itemType === 'refill';
  return (
    <CheckedForm rules={MENU_PRICE_RULES} action={switchOnAction} className="space-y-4">
      {hidden}
      {changing && <input type="hidden" name="changing" value="1" />}
      {isRefill ? (
        <>
          <input type="hidden" name="slot" value="all" />
          <input type="hidden" name="amount" value="" />
          <input type="hidden" name="bundle" value="" />
          <input type="hidden" name="extra" value="" />
          <p className="text-sm">A refill is a free serving a package entitles. It has no price.</p>
        </>
      ) : (
        <>
          <FormGrid>
            {v.formSlots.map((s) => (
              <Field key={slotKey(s)} label={slotName(s)} className="text-sm" rule={MENU_PRICE_RULES.amount}>
                <input type="hidden" name="slot" value={slotKey(s)} />
                <Input {...nativeAttrs(MENU_PRICE_RULES.amount)} defaultValue={s.amount ?? ''} className="w-full" />
                <input type="hidden" name="bundle" value={s.bundleHeads === null ? '' : String(s.bundleHeads)} />
                <input type="hidden" name="extra" value={s.bundleHeads === null ? '' : (s.extraHeadAmount ?? '0.00')} />
                {s.bundleHeads !== null && <span className="mt-1 block text-xs text-muted">{`Bundle price for ${s.bundleHeads} guests, ${s.extraHeadAmount ?? '0.00'} each extra.`}</span>}
              </Field>
            ))}
          </FormGrid>
          {v.formSlots.length > 1 && <p className="text-xs text-muted">{changing ? 'Leave a time of day empty to stop selling it then.' : 'Leave a time of day empty to not sell it then.'}</p>}
          {!changing && v.prefill?.from === 'last_here' && <SignalTip kind="note" label="Starting price">Starting from the price it had here before. Nothing is saved until you press Save.</SignalTip>}
          {!changing && v.prefill?.from === 'other_store' && (
            <SignalTip kind="note" label="Starting price">{`Suggested from ${v.prefill.storeName ?? 'another store'}. Nothing is saved until you press Save.`}</SignalTip>
          )}
        </>
      )}
      <DialogActions>
        <SubmitButton variant="primary">
          Save
        </SubmitButton>
      </DialogActions>
    </CheckedForm>
  );
}

function Flavours({ item, storeId, canPrice }: { item: SellsItem; storeId: string; canPrice: boolean }) {
  const all = item.flavourGroups.flatMap((g) => g.values);
  return (
    <details className="text-sm">
      <summary className="inline-flex min-h-11 cursor-pointer items-center underline underline-offset-4">{`Flavours and options (${all.filter((x) => x.on).length} of ${all.length} on)`}</summary>
      <div className="space-y-4 pb-2">
        {flavoursOffEverywhere(all) && <SignalTip kind="warning" label="Flavours">{FLAVOURS_OFF_WARNING}</SignalTip>}
        {item.flavourGroups.map((g) => (
          <div key={g.groupId}>
            <h3 className="font-medium">{g.name}</h3>
            <ul className="divide-y divide-surface-border">
              {g.values.map((f) => (
                <li key={f.optionValueId} className="py-1">
                  <CheckedForm rules={MENU_OPTION_PRICE_RULES} action={flavourAction} className="flex flex-wrap items-end gap-x-4 gap-y-2">
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="optionValueId" value={f.optionValueId} />
                    <input type="hidden" name="mode" value="on" />
                    <span className="min-w-32 self-center font-medium">{f.name}</span>
                    {f.on ? <Badge tone="success" label="On" /> : <Badge tone="closed" label="Off" />}
                    {canPrice ? (
                      <>
                        <Field label="Price change" className="text-sm sm:min-w-48 sm:flex-1" rule={MENU_OPTION_PRICE_RULES.priceDelta}>
                          <Input {...nativeAttrs(MENU_OPTION_PRICE_RULES.priceDelta)} defaultValue={f.priceDelta ?? '0.00'} className="w-full" />
                        </Field>
                        <SubmitButton variant="secondary" icon={null} aria-label={`${f.on ? 'Save the price change of' : 'Switch on'} ${f.name}`}>
                          Save
                        </SubmitButton>
                      </>
                    ) : (
                      f.priceDelta !== null && <span className="tabular-nums">{f.priceDelta}</span>
                    )}
                  </CheckedForm>
                  {canPrice && f.on && (
                    <form action={flavourAction} className="mt-1">
                      <input type="hidden" name="storeId" value={storeId} />
                      <input type="hidden" name="optionValueId" value={f.optionValueId} />
                      <input type="hidden" name="mode" value="off" />
                      <SubmitButton variant="ghost" icon={null} aria-label={`Switch off ${f.name}`}>
                        Switch off
                      </SubmitButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}
