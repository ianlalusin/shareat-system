// busiest-first: exempt (peer panels, one identical card per channel). (T-683)
// T-701 S1: this is the Menu tab of the one Prices page (it was /menu/prices). The tab bar grows in S2 (Branch) and S3 (Price setups).
import Link from 'next/link';
import { viewingStoreId } from '@/lib/viewing-store';
import { cookies } from 'next/headers';
import { topBarStoreIdFromJar } from '@/lib/active-store';
import { headerStoresFor } from '@/lib/header-stores';
import type { ReactNode } from 'react';
import { can, type Actor } from '@shareat/auth';
import { listPricingRulesForStore, variantCostsFor, type Tx, type VariantCost, type VariantPricingRuleRow } from '@shareat/db';
import type { LiveOfferFault } from '@shareat/domain';
import { planInheritedVariationPrices, resolveItemPricing, resolveOfferPrice } from '@shareat/domain';
import type { OfferInForce } from '@shareat/db';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { requirePageAccess, StoreNotOpenableHere } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { ITEM_PRICING } from '../items/typed-forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { ChevronIcon } from '@/components/shell/icons';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { clearSearchHref, matchesQuery, readQ } from '@/lib/search';
import { Badge, Banner, ConfirmDestructive, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, Select, SwitchTrack, Table, Tabs, Td, Th, EmptyNote, RowActions, type SheetItem, SignalTip } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { MENU_OPTION_PRICE_RULES, MENU_PRICE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import {
  cancelScheduledOptionPriceAction,
  cancelScheduledPriceAction,
  setOptionPriceAction,
  setPriceAction,
  withdrawPriceAction,
} from './actions';
import { applyFlaggedCostPriceAction } from './cost-actions';
import { CostPricingModal } from './CostPricingModal';
import { loadPricesPage, storesInScope, withOrgPrincipal, type DaypartView, type PricesPageData, type ScheduledOffer } from '../menu/lib';
import { dayName, time12, windowText } from '../menu/daypart-text';
import { NAV_LINK } from '@/components/action-link';
import { marginOf } from './margin';
import { PRICE_TABS, pickPriceTab, type PriceTabKey } from './tabs';
import { BranchTab, loadBranchLines, type BranchLine } from './BranchTab';
import { PRICE_SETUP_EDIT } from '../customers/typed-forms';
import { SetupsTab, loadSetups, type SetupsData } from './SetupsTab';
import { CopyFromStoreDialog } from '../copy-from-store/CopyFromStoreDialog';
import { copyChoicesFor } from '../copy-from-store/lib';

export const metadata = { title: 'Prices - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  setup?: string;
  tab?: string;
  store?: string;
  q?: string;
}

type Channel = 'store' | 'online';
const CHANNELS: readonly Channel[] = ['store', 'online'];
/** T-778: only an a la carte item (or a choice it uses) has an online price; an old one on a package or refill is not shown. */
const channelsFor = (online: boolean): readonly Channel[] => (online ? CHANNELS : ['store']);
const CHANNEL_LABEL: Record<Channel, string> = { store: 'Store (counter and tables)', online: 'Online' };
const CHANNEL_SHORT: Record<Channel, string> = { store: 'Store', online: 'Online' };
// T-647: a price in a table cell is a text-style button (24px target, no pill), so a long rule figure wraps like text.
const FIGURE_TRIGGER = '!min-h-6 !gap-0 !rounded-md !px-1 !py-0.5 text-right font-medium tabular-nums underline-offset-4 hover:underline';
// The "Sell online" switch is the trigger of a modal: on = a price is live, off = none. Its track and knob are drawn, the words stay real text.
const SWITCH_TRIGGER = '!min-h-6 !gap-2 !rounded-md !px-1 !py-0.5 text-sm font-medium';
const SET_PRICE_TRIGGER = '!min-h-6 !gap-0 !rounded-md !px-1 !py-0.5 text-sm font-medium underline underline-offset-4';

/** A percent figure without its trailing zeros: 7.5000 reads 7.5. */
const plainPercent = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);
const signed = (v: string): string => (v.startsWith('-') ? v : `+${v}`);

interface PriceShape {
  withdrawn: boolean;
  pricingMode: 'fixed' | 'fixed_markup' | 'percent_markup';
  amount: string | null;
  bundleHeads?: number | null;
  extraHeadAmount?: string | null;
  markupPercent: string | null;
  fixedMarkupAmount: string | null;
}

/** The figure a row carries, as a person reads it. A rule reads as the rule; the resolved price is shown beside it. */
function figureText(r: PriceShape): string {
  if (r.withdrawn) return 'Withdrawn';
  if (r.pricingMode === 'percent_markup') return `${signed(plainPercent(r.markupPercent ?? '0'))}% over the store price`;
  if (r.pricingMode === 'fixed_markup') return `${signed(r.fixedMarkupAmount ?? '0.00')} over the store price`;
  if (r.amount === null) return 'Offered (no price)';
  if (r.bundleHeads != null) return `${r.amount} for ${r.bundleHeads} guests, ${r.extraHeadAmount ?? '0.00'} each extra`;
  return r.amount;
}

/** The price fields an online rule follows: the store row live now. */
const basisOf = (r: OfferInForce): NonNullable<OfferInForce['basis']> => ({
  withdrawn: r.withdrawn,
  pricingMode: r.pricingMode,
  amount: r.amount,
  bundleHeads: r.bundleHeads,
  extraHeadAmount: r.extraHeadAmount,
  markupPercent: r.markupPercent,
  fixedMarkupAmount: r.fixedMarkupAmount,
});

function resolvedText(row: OfferInForce): string | null {
  if (row.pricingMode === 'fixed' || row.withdrawn) return null;
  const r = resolveOfferPrice(row);
  if ('notOffered' in r) {
    if (r.notOffered === 'rule_below_zero') return 'Not offered online: the rule gives a price below zero. Change the rule.';
    if (r.notOffered === 'no_basis') return 'Not offered online: no counter price (the store has no price to follow).';
    return 'Not offered online: the store price is withdrawn.';
  }
  const bundle = r.bundleHeads != null ? ` for ${r.bundleHeads} guests, ${r.extraHeadAmount ?? '0.00'} each extra` : '';
  return `Online price: ${r.amount ?? ''}${bundle}`;
}

/** Presentation only: whether to draw the price forms at this store. The domain's own `set_menu_price` gate is the control. */
async function mayPrice(tx: Tx, actor: Actor, storeId: string): Promise<boolean> {
  return can(tx, actor, 'set_menu_price', { storeId });
}

export default async function PricesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/prices');
  if (refusal) return refusal;

  const notOpenable: { v: { storeName: string; canPickAnother: boolean } | null } = { v: null };
  const loaded = await withOrgPrincipal(actor.orgId, async (tx) => {
    const stores = await storesInScope(tx, actor);
    // R8: a tab shows only to someone who holds its word (the Menu tab: set_menu_price at one of their stores). Presentation; every write is gated again in the domain.
    const allowedTabs: PriceTabKey[] = [];
    for (const t of PRICE_TABS) {
      let ok = false;
      if (t.scope === 'org') ok = await can(tx, actor, t.capability, {});
      else for (const s of stores) if (!ok && (await can(tx, actor, t.capability, { storeId: s.id }))) ok = true;
      if (ok) allowedTabs.push(t.key);
    }
    // A store outside the person's scope is never drawn: an unknown or foreign ?store= falls back to their first store.
    // T-701 S2: the Branch tab is org-wide (no store); it reads its own rows and never the Menu tab's.
    if (pickPriceTab(sp.tab, allowedTabs) === 'branch') {
      const b = await loadBranchLines(tx, actor);
      return { allowedTabs, stores, store: null, data: null, costs: new Map<string, VariantCost>(), pricingRules: new Map<string, VariantPricingRuleRow>(), canPrice: false, canPair: false, canHours: false, copyStores: null, branch: b, setups: null as SetupsData | null };
    }
    // T-701 S3: the Price setups tab is org-wide too: wholesale customers and the franchise, one setup open at a time (?setup=<id>).
    if (pickPriceTab(sp.tab, allowedTabs) === 'setups') {
      const setups = await loadSetups(tx, actor, sp.setup);
      return { allowedTabs, stores, store: null, data: null, costs: new Map<string, VariantCost>(), pricingRules: new Map<string, VariantPricingRuleRow>(), canPrice: false, canPair: false, canHours: false, copyStores: null, branch: null as { lines: BranchLine[]; mayEdit: boolean } | null, setups: setups as SetupsData | null };
    }
    // T-771 S1: the top bar's store; when it is not one of this viewer's stores the Menu tab says so by name instead of showing another store.
    const headerStores = await headerStoresFor(tx, actor);
    const viewing = await viewingStoreId(sp.store, stores, headerStores);
    if (!viewing) {
      const top = topBarStoreIdFromJar(await cookies(), headerStores);
      const topName = headerStores.find((h) => h.id === top)?.name;
      if (topName) notOpenable.v = { storeName: topName, canPickAnother: headerStores.length >= 2 };
    }
    const store = stores.find((s) => s.id === viewing) ?? null;
    if (!store) return { allowedTabs, stores, store: null, data: null, costs: new Map<string, VariantCost>(), pricingRules: new Map<string, VariantPricingRuleRow>(), canPrice: false, canPair: false, canHours: false, copyStores: null, branch: null as { lines: BranchLine[]; mayEdit: boolean } | null, setups: null as SetupsData | null };
    const data = await loadPricesPage(tx, actor.orgId, store.id);
    const canPrice = await mayPrice(tx, actor, store.id);
    // T-701 S1: the cost of one sale of each variant (from costBasisFor), for the Cost and Margin columns.
    const allVariantIds = data.items.flatMap((i) => i.variants.map((v) => v.id));
    const costs = await variantCostsFor(tx, actor.orgId, allVariantIds);
    const pricingRules = await listPricingRulesForStore(tx, actor.orgId, store.id, allVariantIds);
    // T-510 R8, presentation only: the pairing controls (which price belongs to lunch, dinner or all day). The domain gates every write.
    const canPair = canPrice && (await can(tx, actor, 'pair_menu_dayparts', {}));
    const canHours = await can(tx, actor, 'manage_store_settings', { storeId: store.id });
    // T-611 S1: the copy button, for an administrator who can price this store (presentation only; the domain and a PIN gate the write).
    const copyStores = canPrice ? await copyChoicesFor(tx, actor, store.id) : null;
    return { allowedTabs, stores, store, data, costs, pricingRules, canPrice, canPair, canHours, copyStores, branch: null as { lines: BranchLine[]; mayEdit: boolean } | null, setups: null as SetupsData | null };
  });
  const { allowedTabs, store, data, costs, pricingRules, canPrice, canPair, canHours, copyStores, branch, setups } = loaded;
  const tab = pickPriceTab(sp.tab, allowedTabs);
  const q = readQ(sp.q); // T-645

  return (
    <Page density="table" className="space-y-4">
      <PageHeader title="Prices" description={<>
            What each variant sells for at one store, on the counter and online. A new price starts right now unless you pick a date and
            time (Manila time). An online price can follow the store price by a rule, so it moves when the store price moves.
          </>} actions={
        <Link href="/menu" className={NAV_LINK}>
          Back to the menu
        </Link>
      } />

      <FlashBanner flash={sp} />
      {sp.ok && <Banner tone="success">{sp.ok}</Banner>}

      <Tabs
        basePath="/prices"
        label="Price lists"
        current={tab ?? 'menu'}
        params={store ? { store: store.id } : {}}
        items={PRICE_TABS.filter((t) => allowedTabs.includes(t.key)).map((t) => ({ key: t.key, label: t.label }))}
      />

      {!tab ? (
        <p className="text-sm text-muted">You do not hold the right to change prices at any store, so there is no price list for you here.</p>
      ) : tab === 'branch' && branch ? (
        <BranchTab lines={branch.lines} mayEdit={branch.mayEdit} q={q} typedOf={(id) => typedFor(sp, ITEM_PRICING, id, actor.personId)} />
      ) : tab === 'setups' && setups ? (
        <SetupsTab data={setups} errorText={sp.error} typed={sp.setup ? typedFor(sp, PRICE_SETUP_EDIT, sp.setup, actor.personId) : null} />
      ) : !store && notOpenable.v ? (
        <StoreNotOpenableHere storeName={notOpenable.v.storeName} canPickAnother={notOpenable.v.canPickAnother} />
      ) : !store || !data ? (
        <p className="text-sm text-muted">You are not assigned to any store, so there are no prices for you to see here.</p>
      ) : (
        <>
          <FilterRow>
            <input type="hidden" name="tab" value="menu" />
            <input type="hidden" name="store" value={store.id} />
            <SearchBox q={q} placeholder="Item or variant…" />
          </FilterRow>
          {!canPrice && <p className="text-sm text-muted">You can read these prices but not change them at this store.</p>}
          {canPrice && !canPair && data.slots.some((r) => r.daypartId !== null) && (
            <SignalTip kind="help" label="Prices by menu hours">Only a super admin can change which prices belong to menu hours. You can still change a price.</SignalTip>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href={`/menu/stores/${store.id}`} className={NAV_LINK}>
              What this store sells: switch items on or off
            </Link>
            {canHours && (
              <Link href={`/menu?store=${store.id}&tab=hours`} className={NAV_LINK}>
                Change the menu hours
              </Link>
            )}
            {copyStores && <CopyFromStoreDialog key={store.id} kind="prices" currentStoreId={store.id} stores={copyStores} />}
          </div>
          <Grid data={data} costs={costs} pricingRules={pricingRules} storeId={store.id} canPrice={canPrice} canPair={canPair} q={q} clearHref={clearSearchHref('/prices', { tab: 'menu', store: store.id })} />
          <OptionPrices data={data} storeId={store.id} canPrice={canPrice} />
        </>
      )}
    </Page>
  );
}

/** Helper to format a cost rule (`+₱X` / `+X%`) cleanly. */
function costRuleLabel(rule: VariantPricingRuleRow | undefined): string | null {
  if (!rule || !rule.costRuleMode || !rule.costRuleValue) return null;
  if (rule.costRuleMode === 'fixed_markup') return `+₱${rule.costRuleValue}`;
  return `+${plainPercent(rule.costRuleValue)}%`;
}

/** The Cost cell (T-701 R2 + cost-pricing P2): effective cost with (Manual)/(Delivery) tag, clickable for canPrice. */
function CostCell({
  cost,
  rule,
  storeId,
  variantId,
  label,
  isDefault,
  inheritingVariationCount,
  livePrice,
  resolved,
  canPrice,
}: {
  cost: VariantCost | undefined;
  rule: VariantPricingRuleRow | undefined;
  storeId: string;
  variantId: string;
  label: string;
  isDefault: boolean;
  inheritingVariationCount: number;
  livePrice: string | null;
  resolved: ReturnType<typeof resolveItemPricing>;
  canPrice: boolean;
}) {
  const sourceTag =
    resolved.effectiveCost.source === 'manual'
      ? ' (Manual)'
      : resolved.effectiveCost.source === 'delivery'
        ? ' (Delivery)'
        : '';
  const display =
    resolved.effectiveCost.amount !== null ? (
      <span className="tabular-nums">
        {`₱${resolved.effectiveCost.amount}`}
        <span className="text-xs text-muted">{sourceTag}</span>
      </span>
    ) : (
      <span className="text-muted">{cost && cost.cost === null && cost.why === 'no_stock' ? 'Not stock-tracked' : 'No cost yet'}</span>
    );

  if (!canPrice) return display;

  return (
    <CostPricingModal
      storeId={storeId}
      variantId={variantId}
      label={label}
      isDefault={isDefault}
      inheritingVariationCount={inheritingVariationCount}
      lastDeliveryCost={cost && cost.cost !== null ? cost.cost : null}
      initialManualCost={rule?.manualCost ?? null}
      initialCostRuleMode={rule?.costRuleMode ?? null}
      initialCostRuleValue={rule?.costRuleValue ?? null}
      initialActiveSource={rule?.activeSource ?? 'manual'}
      initialLivePrice={livePrice}
      initialInheritMainPrice={rule?.inheritMainPrice ?? true}
      computedPrice={resolved.computedPrice}
      costRuleEnabled={resolved.costRuleEnabled}
      trigger={display}
      triggerLabel={`Edit cost and price setup for ${label}`}
      triggerClassName={FIGURE_TRIGGER}
    />
  );
}

/** The Price setup cell (cost-pricing P2): shows rule -> computed whole-peso price, grayed when superseded, and Apply button when costChanged. */
function PriceSetupCell({
  rule,
  resolved,
  storeId,
  variantId,
  label,
  canPrice,
}: {
  rule: VariantPricingRuleRow | undefined;
  resolved: ReturnType<typeof resolveItemPricing>;
  storeId: string;
  variantId: string;
  label: string;
  canPrice: boolean;
}) {
  if (!resolved.costRuleEnabled) {
    return <span className="text-sm text-muted">No cost yet</span>;
  }
  const ruleText = costRuleLabel(rule);
  if (!ruleText || !resolved.computedPrice) {
    return <span className="text-sm text-muted">—</span>;
  }
  return (
    <div className="flex flex-col items-end gap-2">
      <span
        className={`text-sm tabular-nums ${resolved.computedSuperseded ? 'opacity-50 line-through' : ''}`}
      >
        {`${ruleText} → ₱${resolved.computedPrice}`}
      </span>
      {resolved.costChanged && canPrice && (
        <form action={applyFlaggedCostPriceAction}>
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="variantId" value={variantId} />
          <SubmitButton variant="secondary" aria-label={`Apply ₱${resolved.computedPrice} for ${label}`}>
            Apply
          </SubmitButton>
        </form>
      )}
    </div>
  );
}

/** The Margin cell: the store price now minus the effective cost, in pesos and as a percent of the price. */
function MarginCell({ cost, storePrice }: { cost: string | null; storePrice: string | null }) {
  if (cost === null) return <span className="text-muted">-</span>;
  const m = marginOf(storePrice, cost);
  if (!m) return <span className="text-muted">No store price</span>;
  return <span className={`tabular-nums ${m.negative ? 'text-danger' : ''}`}>{`${m.amount} (${m.percent}%)`}</span>;
}

/** The store price live now as a plain figure (a fixed, unwithdrawn, non-bundle row); a rule or bundle has no single figure to subtract from. */
function storePriceOf(data: PricesPageData, variantId: string): string | null {
  const r = data.inForce.find((x) => x.variantId === variantId && x.channel === 'store');
  return r && !r.withdrawn && r.pricingMode === 'fixed' && r.bundleHeads == null ? r.amount : null;
}

/** The ⋯ list of one price row: every panel's extras, then every Withdraw (Withdraw last). */
function moreOf(parts: readonly PanelParts[]): SheetItem[] {
  return [...parts.flatMap((p) => p.more), ...parts.flatMap((p) => p.danger)];
}

function Grid({ data, costs, pricingRules, storeId, canPrice, canPair, q, clearHref }: { data: PricesPageData; costs: Map<string, VariantCost>; pricingRules: Map<string, VariantPricingRuleRow>; storeId: string; canPrice: boolean; canPair: boolean; q: string; clearHref: string }) {
  const byCategory = data.categories
    .map((c) => ({ c, items: data.items.filter((i) => i.categoryId === c.id && i.variants.length > 0) }))
    .filter((x) => x.items.length > 0);
  // T-645: search by item name or variant label; default (main) variant always comes first, followed by variations.
  const variantsOf = (i: { name: string; variants: PricesPageData['items'][number]['variants'] }) =>
    [...i.variants]
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .filter((v) => matchesQuery(q, i.name, v.label));
  const rowPricing = (i: PricesPageData['items'][number], v: PricesPageData['items'][number]['variants'][number]) => {
    const cost = costs.get(v.id);
    const rule = pricingRules.get(v.id);
    const livePrice = storePriceOf(data, v.id);
    const lastDeliveryCost = cost && cost.cost !== null ? cost.cost : null;
    const resolved = resolveItemPricing({
      lastDeliveryCost,
      manualCost: rule?.manualCost ?? null,
      costRule:
        rule?.costRuleMode && rule.costRuleValue
          ? { mode: rule.costRuleMode, value: rule.costRuleValue }
          : null,
      activeSource: rule?.activeSource ?? 'manual',
      livePrice,
      manualPrice: (rule?.activeSource ?? 'manual') === 'manual' ? livePrice : null,
    });
    const siblings = v.isDefault ? i.variants.filter((s) => !s.isDefault && s.id !== v.id) : [];
    const inheritingVariationCount =
      v.isDefault && siblings.length > 0
        ? planInheritedVariationPrices(
            livePrice ?? '0.00',
            siblings.map((s) => ({
              variantId: s.id,
              inheritMainPrice: pricingRules.get(s.id)?.inheritMainPrice ?? true,
            })),
          ).length
        : 0;
    const inheritMainPrice = !v.isDefault && (rule?.inheritMainPrice ?? true);
    return { cost, rule, livePrice, resolved, inheritingVariationCount, inheritMainPrice };
  };
  const total = byCategory.reduce((n, x) => n + x.items.reduce((m, i) => m + i.variants.length, 0), 0);
  const shown = byCategory.reduce((n, x) => n + x.items.reduce((m, i) => m + variantsOf(i).length, 0), 0);
  return (
    <>
      <SearchCount q={q} shown={shown} total={total} />
      {q && total > 0 && shown === 0 && <NoMatches q={q} clearHref={clearHref} />}
      {byCategory.filter(({ items }) => items.some((i) => variantsOf(i).length > 0)).map(({ c, items }) => {
        const columns = channelsFor(items.some((i) => i.itemType === 'a_la_carte'));
        return (
        <section key={c.id} className="space-y-4">
          <h2 className="text-lg font-semibold">{c.name}</h2>
          {/* T-647 / T-701: a table from tablet up (each price is the button that opens its form); the cards only at phone width. */}
          <div className="hidden md:block">
            <Table label={`${c.name} prices`}>
              <thead>
                <tr>
                  <Th>Item / variant</Th>
                  {columns.map((ch) => (
                    <Th key={ch} numeric>
                      {CHANNEL_LABEL[ch]}
                    </Th>
                  ))}
                  <Th numeric>Cost</Th>
                  <Th numeric>Price setup</Th>
                  <Th numeric>Margin</Th>
                  {canPrice && <Th className="w-0" data-card-heading="More actions"><span className="sr-only">More actions</span></Th>}
                </tr>
              </thead>
              <tbody>
                {items.flatMap((i) =>
                  variantsOf(i).map((v) => {
                    const name = v.label && i.variants.length > 1 ? `${i.name} ${v.label}` : i.name;
                    const offered = channelsFor(i.itemType === 'a_la_carte');
                    const parts = offered.map((ch) => panelParts({ cell: true, label: name, data, storeId, canPrice, canPair, variantId: v.id, channel: ch, itemType: i.itemType }));
                    const rp = rowPricing(i, v);
                    const isVariation = !v.isDefault && i.variants.length > 1;
                    return (
                      <tr key={v.id}>
                        <Td className={`align-top ${isVariation ? 'pl-8' : ''}`}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={isVariation ? 'text-muted' : 'font-medium'}>
                              {isVariation ? (v.label ?? i.name) : i.name}
                            </span>
                            {!isVariation && i.variants.length > 1 && v.label ? <span className="text-muted">{v.label}</span> : null}
                            {isVariation && rp.inheritMainPrice && <Badge tone="info" label="Inherits main" />}
                          </div>
                        </Td>
                        {columns.map((ch, n) => (
                          <Td key={ch} className="align-top text-right tabular-nums">
                            {parts[n]?.node ?? <span className="text-muted">—</span>}
                          </Td>
                        ))}
                        <Td className="align-top text-right">
                          <CostCell
                            cost={rp.cost}
                            rule={rp.rule}
                            storeId={storeId}
                            variantId={v.id}
                            label={name}
                            isDefault={v.isDefault}
                            inheritingVariationCount={rp.inheritingVariationCount}
                            livePrice={rp.livePrice}
                            resolved={rp.resolved}
                            canPrice={canPrice}
                          />
                        </Td>
                        <Td className="align-top text-right">
                          <PriceSetupCell
                            rule={rp.rule}
                            resolved={rp.resolved}
                            storeId={storeId}
                            variantId={v.id}
                            label={name}
                            canPrice={canPrice}
                          />
                        </Td>
                        <Td className="align-top text-right">
                          <MarginCell cost={rp.resolved.effectiveCost.amount} storePrice={rp.livePrice} />
                        </Td>
                        {canPrice && (
                          <Td className="align-top text-right">
                            <RowActions more={{ name, items: moreOf(parts) }} />
                          </Td>
                        )}
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </Table>
          </div>
          <div className="space-y-4 md:hidden">
            {items.flatMap((i) =>
              variantsOf(i).map((v) => {
                const name = v.label ? `${i.name} ${v.label}` : i.name;
                const offered = channelsFor(i.itemType === 'a_la_carte');
                const parts = offered.map((ch) => panelParts({ label: name, data, storeId, canPrice, canPair, variantId: v.id, channel: ch, itemType: i.itemType }));
                const rp = rowPricing(i, v);
                const isVariation = !v.isDefault && i.variants.length > 1;
                return (
                  <div key={v.id} className={`space-y-4 rounded-[14px] border border-surface-border p-4 ${isVariation ? 'ml-4' : ''}`}>
                    <div className="flex flex-wrap items-baseline gap-2">
                      <Link href={`/menu/items/${i.id}`} className="inline-flex min-h-6 items-center font-medium underline underline-offset-4">
                        {i.name}
                      </Link>
                      {v.label ? <span className="text-muted">{v.label}</span> : null}
                      {isVariation && rp.inheritMainPrice && <Badge tone="info" label="Inherits main" />}
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                      <span>
                        <span className="font-medium">Cost </span>
                        <CostCell
                          cost={rp.cost}
                          rule={rp.rule}
                          storeId={storeId}
                          variantId={v.id}
                          label={name}
                          isDefault={v.isDefault}
                          inheritingVariationCount={rp.inheritingVariationCount}
                          livePrice={rp.livePrice}
                          resolved={rp.resolved}
                          canPrice={canPrice}
                        />
                      </span>
                      <span>
                        <span className="font-medium">Setup </span>
                        <PriceSetupCell
                          rule={rp.rule}
                          resolved={rp.resolved}
                          storeId={storeId}
                          variantId={v.id}
                          label={name}
                          canPrice={canPrice}
                        />
                      </span>
                      <span><span className="font-medium">Margin </span><MarginCell cost={rp.resolved.effectiveCost.amount} storePrice={rp.livePrice} /></span>
                    </div>
                    <div className="grid gap-4 md:grid-cols-2">
                      {offered.map((ch, n) => (
                        <div key={ch}>{parts[n]?.node}</div>
                      ))}
                    </div>
                    {canPrice && <RowActions more={{ name, items: moreOf(parts) }} />}
                  </div>
                );
              }),
            )}
          </div>
        </section>
        );
      })}
      {byCategory.length === 0 && (
        <EmptyNote>
          There are no items to price yet. Add items on the{' '}
          <Link href="/menu" className={NAV_LINK}>
            menu
          </Link>
          ; each one appears here, ready for a counter and an online price.
        
        </EmptyNote>
      )}
    </>
  );
}

const FAULT_SENTENCE: Record<LiveOfferFault['reason'], string> = {
  mixed_all_day_and_daypart: 'This package has an all-day price and prices by time of day at the same time, so no price can be shown. A super admin needs to withdraw one of them.',
  overlapping_dayparts: 'Two time-of-day prices for this package cover the same hours, so no price can be shown. A super admin needs to withdraw one of them.',
  tied_offers: 'Two prices for this package were saved at the exact same moment, so no price can be shown. A super admin needs to set the price again.',
  unknown_daypart: 'A price here points to hours that are missing or retired, so no price can be shown. Check this store’s menu hours.',
  invalid_daypart: 'A price here points to hours that are not valid, so no price can be shown. Check this store’s menu hours.',
  invalid_time_zone: 'This store’s time zone cannot be read, so no price can be shown. Ask an administrator to correct it on the store page.',
  invalid_instant: 'The time could not be read, so no price can be shown. Reload the page; if it stays, tell an administrator.',
};

/** "Not offered now, from 5:00 PM"; "from Monday 11:00 AM" when the next opening is more than a day away. */
function notOfferedText(n: { availableFrom: string | null; availableAt: Date | null; availableDay: number | null }, now: Date): string {
  if (n.availableFrom === null) return 'Not offered now.';
  const far = n.availableAt !== null && n.availableDay !== null && n.availableAt.getTime() - now.getTime() > 24 * 3600 * 1000;
  return `Not offered now, from ${far ? `${dayName(n.availableDay as number)} ` : ''}${time12(n.availableFrom)}`;
}

/** The "When" box of the price form: All day, or one of the store's windows. */
function WhenSelect({ choices, initial }: { choices: DaypartView[]; initial: string }) {
  return (
    <Field label="When" className="text-sm" hint="All day, or only during one of the store's menu hours.">
      <Select name="daypartId" defaultValue={initial} className="w-full">
        <option value="">All day</option>
        {choices.map((d) => (
          <option key={d.id} value={d.id}>
            {`${d.name} (${windowText(d.start, d.end)})`}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** The drawn switch (track and knob) and its words. Decoration only: the button around it carries role=switch and the name. */
function SwitchFace({ on, text }: { on: boolean; text: string }) {
  return (
    <>
      <SwitchTrack on={on} />
      <span>{text}</span>
    </>
  );
}

/** The price form. `fixedDaypartId` (a slot's own "Change price") posts that daypart; `whenChoices` (super admin only) draws the When select. */
function PriceForm({
  channel,
  itemType,
  hidden,
  trigger,
  triggerLabel,
  title,
  fixedDaypartId,
  whenChoices,
  defaultWhen,
  triggerClassName,
  triggerVariant = 'secondary',
  triggerAttrs,
}: {
  channel: Channel;
  itemType: 'a_la_carte' | 'package' | 'refill';
  hidden: ReactNode;
  trigger: ReactNode;
  /** The accessible name when it says more than the visible words. */
  triggerLabel?: string;
  /** T-647: the trigger is a switch. */
  triggerAttrs?: { role: 'switch'; 'aria-checked': boolean };
  title: string;
  fixedDaypartId?: string;
  whenChoices?: DaypartView[];
  /** The When select starts on this daypart id ('' = all day). */
  defaultWhen?: string;
  /** T-647: styles the trigger when it is a price figure in a table cell. */
  triggerClassName?: string;
  triggerVariant?: 'secondary' | 'ghost';
}) {
  const accessibleName = triggerLabel ?? (typeof trigger === 'string' ? trigger : undefined);
  return (
    <FormModal trigger={trigger} triggerIcon={null} triggerVariant={triggerVariant} {...(triggerClassName ? { triggerClassName } : {})} {...(accessibleName ? { triggerLabel: accessibleName } : {})} {...(triggerAttrs ? { triggerAttrs } : {})} title={title} size="md">
      <CheckedForm rules={MENU_PRICE_RULES} action={setPriceAction} className="space-y-4">
        {hidden}
        {fixedDaypartId !== undefined && <input type="hidden" name="daypartId" value={fixedDaypartId} />}
        <FormGrid>
          {whenChoices && whenChoices.length > 0 && <WhenSelect choices={whenChoices} initial={defaultWhen ?? ''} />}
          {channel === 'online' && (
            <Field label="Online price is" className="text-sm">
              <Select name="pricingMode" defaultValue="fixed" className="w-full">
                <option value="fixed">A fixed price</option>
                <option value="percent_markup">% over the store price</option>
                <option value="fixed_markup">Pesos over the store price</option>
              </Select>
            </Field>
          )}
          {itemType !== 'refill' && (
            <Field label={channel === 'online' ? 'Fixed price' : 'New price'} className="text-sm" rule={MENU_PRICE_RULES.amount}>
              <Input {...nativeAttrs(MENU_PRICE_RULES.amount)} className="w-full" />
            </Field>
          )}
          {channel === 'online' && (
            <>
              <Field label="Percent over" className="text-sm" rule={MENU_PRICE_RULES.markupPercent}>
                <Input {...nativeAttrs(MENU_PRICE_RULES.markupPercent)} className="w-full" />
              </Field>
              <Field label="Pesos over" className="text-sm" rule={MENU_PRICE_RULES.fixedMarkupAmount}>
                <Input {...nativeAttrs(MENU_PRICE_RULES.fixedMarkupAmount)} className="w-full" />
              </Field>
            </>
          )}
          {itemType === 'package' && channel === 'store' && (
            <>
              <Field label="Bundle covers (guests)" className="text-sm" rule={MENU_PRICE_RULES.bundleHeads}>
                <Input {...nativeAttrs(MENU_PRICE_RULES.bundleHeads)} className="w-full" />
              </Field>
              <Field label="Each extra guest" className="text-sm" rule={MENU_PRICE_RULES.extraHeadAmount}>
                <Input {...nativeAttrs(MENU_PRICE_RULES.extraHeadAmount)} className="w-full" />
              </Field>
            </>
          )}
          <details className="text-sm">
            <summary className="inline-flex min-h-6 cursor-pointer items-center gap-1 underline"><ChevronIcon aria-hidden="true" className="h-4 w-4 -rotate-90 transition-transform [details[open]_&]:rotate-0" />Schedule for later</summary>
            <Field label="From (Manila time, empty = now)" className="text-sm">
              <Input type="datetime-local" name="effectiveFrom" className="w-full" />
            </Field>
          </details>
        </FormGrid>
        {(whenChoices || fixedDaypartId !== undefined) && (
          <SignalTip kind="help" label="New price start time">
            A new price cannot start earlier than a change already saved or scheduled for this package, store and channel. Lunch, Dinner and all day count together.
            If you see &ldquo;a later change is already scheduled&rdquo;, clear the scheduled change or pick a later time.
            {whenChoices && ' To move a package from an all-day price to time-of-day prices, withdraw the all-day price first.'}
          </SignalTip>
        )}
        <DialogActions>
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
        </DialogActions>
      </CheckedForm>
    </FormModal>
  );
}

/** What a price panel hands back: the panel itself, and the controls that sit behind the row's ⋯ (Withdraw and the other danger ones apart, so they can go last). */
interface PanelParts {
  node: ReactNode;
  more: SheetItem[];
  danger: SheetItem[];
}

/**
 * T-767 S2b: a price panel keeps only what the row can show within 3 controls: the Sell online switch and the price figure (or "Set price"). Everything else is built
 * into `more` / `danger` and shown in the row's ⋯ by the caller: a scheduled price's Clear, a time-of-day price's Change price, Add price, and every Withdraw (last).
 * Same actions and field names as before; Withdraw still asks first.
 */
function panelParts({
  data,
  storeId,
  canPrice,
  canPair,
  variantId,
  channel,
  itemType,
  label,
  cell = false,
}: {
  data: PricesPageData;
  storeId: string;
  canPrice: boolean;
  canPair: boolean;
  variantId: string;
  channel: Channel;
  itemType: 'a_la_carte' | 'package' | 'refill';
  /** The item (and variant) in words, for accessible names. */
  label: string;
  /** T-647: a table cell. The price figure is the button that opens the price form, and there is no panel chrome. */
  cell?: boolean;
}): PanelParts {
  const more: SheetItem[] = [];
  const danger: SheetItem[] = [];
  const row = data.inForce.find((r) => r.variantId === variantId && r.channel === channel);
  const later = data.scheduled.filter((r: ScheduledOffer) => r.variantId === variantId && r.channel === channel);
  const resolved = row ? resolvedText(row) : null;
  // T-510: the raw live rows of this variant and channel. A variant with any dayparted row is drawn slot by slot; otherwise exactly as before.
  const dayOf = new Map(data.dayparts.map((d, i) => [d.id, { d, i }]));
  const slots = data.slots
    .filter((r) => r.variantId === variantId && r.channel === channel && r.daypartId !== null)
    .sort((a, b) => (dayOf.get(a.daypartId as string)?.i ?? 0) - (dayOf.get(b.daypartId as string)?.i ?? 0));
  const dayparted = slots.length > 0;
  const storeLive = channel === 'online' ? data.inForce.find((r) => r.variantId === variantId && r.channel === 'store') : undefined;
  const fault = data.faults.find((f) => f.variantId === variantId && f.channel === channel);
  const notNow = data.notOfferedNow.find((n) => n.variantId === variantId && n.channel === channel);
  const activeDayparts = data.dayparts.filter((d) => d.status === 'active');
  // Windows with no live price yet: the only ones an add-a-price can still fill (a window that has one is changed, not added).
  const freeWindows = activeDayparts.filter((d) => !slots.some((x) => x.daypartId === d.id && !x.withdrawn));
  // Slots exist but every one belongs to retired hours: only an all-day price can be set (anyone who may price can).
  const noActiveHours = dayparted && activeDayparts.length === 0;
  const canAdd = canPrice && (!dayparted ? true : noActiveHours || (canPair && freeWindows.length > 0));
  // In a cell the price figure itself opens the form of an all-day price, so the separate "Set price" button is not drawn.
  const showAdd = canAdd && !(cell && !dayparted);
  const where = CHANNEL_SHORT[channel];
  const whenChoices = canPair && activeDayparts.length > 0 ? (dayparted ? freeWindows : activeDayparts) : [];
  const scheduledLabel = (s: ScheduledOffer): string => (s.daypartId === null ? '' : `${dayOf.get(s.daypartId)?.d.name ?? 'Hours'}: `);
  const hidden = (
    <>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="channel" value={channel} />
    </>
  );
  const figure = row ? figureText(row) : 'Not set';
  // T-647 "Sell online": there is no separate flag. Online is ON while a price row is live and not withdrawn (all-day or by time of day).
  const sellOnline = channel === 'online';
  const isOn = !sellOnline || (row !== undefined && !row.withdrawn) || data.slots.some((r) => r.variantId === variantId && r.channel === 'online' && !r.withdrawn);
  const soldText = isOn ? 'Sold online' : 'Not sold online';
  const sellName = `Sell online: ${label}`;
  // Turning ON = the ordinary Set price form for Online, opened by the switch itself (saving it is the ON; closing it leaves OFF).
  const switchOn = sellOnline && !isOn && canAdd && (
    <PriceForm
      channel="online"
      itemType={itemType}
      hidden={hidden}
      trigger={<SwitchFace on={false} text="Sell online" />}
      triggerLabel={sellName}
      triggerAttrs={{ role: 'switch', 'aria-checked': false }}
      triggerVariant="ghost"
      triggerClassName={SWITCH_TRIGGER}
      title={`Set price — ${CHANNEL_LABEL.online}`}
      {...(whenChoices.length > 0 ? { whenChoices } : {})}
      {...(dayparted ? { defaultWhen: freeWindows[0]?.id ?? '' } : {})}
    />
  );
  // Turning OFF = the existing Withdraw form for the all-day online price, behind a confirm. With time-of-day prices each one is withdrawn below.
  const switchOff = sellOnline && isOn && canPrice && !dayparted && (
    <form action={withdrawPriceAction} className="w-full min-w-0 text-sm">
      {hidden}
      <ConfirmDestructive
        tier="confirm"
        label="Stop selling online"
        shortLabel="Stop selling"
        consequence={`Stop selling ${label} online? Its online price is not kept; you will type it again to turn it back on.`}
        toggle={{ name: sellName, face: <SwitchFace on text="Sell online" />, className: SWITCH_TRIGGER }}
      />
    </form>
  );
  // Who cannot flip it (or whose ON state is by time of day) sees the state as words, never a dead switch.
  const soldLine = sellOnline && !switchOn && !switchOff && (
    <span className="inline-flex min-h-6 items-center text-sm font-medium">{soldText}</span>
  );
  const laterLines = later.map((s) => {
    if (canPrice && (s.daypartId === null ? !dayparted || canPair : canPair)) {
      more.push({
        key: `clear-${s.id}`,
        label: `${where} price scheduled`,
        value: `${formatBusinessDateTime(s.effectiveFrom, { dateStyle: 'long', timeStyle: 'short' })}: ${scheduledLabel(s)}${figureText(s)}`,
        node: (
          <form action={cancelScheduledPriceAction}>
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="offerId" value={s.id} />
            <SubmitButton variant="ghost" aria-label="Clear (cancel the scheduled price)">
              Clear
            </SubmitButton>
          </form>
        ),
      });
    }
    return (
      <div key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone="info" label="Scheduled" />
        <span>{`${formatBusinessDateTime(s.effectiveFrom, { dateStyle: 'long', timeStyle: 'short' })}: ${scheduledLabel(s)}${figureText(s)}`}</span>
      </div>
    );
  });
  if (fault && canPrice && canPair) {
    for (const r of data.slots.filter((x) => x.variantId === variantId && x.channel === channel && !x.withdrawn)) {
      const slotName = r.daypartId === null ? 'All day' : (dayOf.get(r.daypartId)?.d.name ?? 'Hours');
      danger.push({
        key: `fault-withdraw-${channel}-${r.id}`,
        label: `${where} price: ${slotName}`,
        node: (
          <form action={withdrawPriceAction}>
            {hidden}
            {r.daypartId !== null && <input type="hidden" name="daypartId" value={r.daypartId} />}
            <ConfirmDestructive
              tier="confirm"
              quiet
              label="Withdraw"
              name={`Withdraw the ${slotName} price`}
              consequence={`Stops offering this item at the ${slotName} price. It is not sold at that price until you set a new one.`}
            />
          </form>
        ),
      });
    }
  }
  const faultBlock = fault && (
        <div className="space-y-2">
          <Badge tone="danger" label="Check this price" />
          <p role="alert" className="text-sm text-danger">
            {FAULT_SENTENCE[fault.reason]}
          </p>
        </div>
  );
  const frame = cell ? 'flex flex-col items-end gap-2' : 'space-y-4 rounded-[10px] bg-canvas p-4';
  // OFF: only the switch, plus any future-dated price (so nothing is hidden). No "Not set", no Withdraw.
  if (!isOn) {
    return {
      node: (
        <div className={frame}>
          {!cell && <h3 className="text-sm font-semibold">{CHANNEL_LABEL[channel]}</h3>}
          {switchOn || soldLine}
          {fault && faultBlock}
          {laterLines}
        </div>
      ),
      more,
      danger,
    };
  }
  const isStatus = row !== undefined && (row.withdrawn || (row.pricingMode === 'fixed' && row.amount === null));
  const cellForm = (trigger: string, triggerLabel: string, triggerClassName: string) => (
    <PriceForm
      channel={channel}
      itemType={itemType}
      hidden={hidden}
      trigger={trigger}
      triggerLabel={triggerLabel}
      triggerVariant="ghost"
      triggerClassName={triggerClassName}
      title={`Set price — ${CHANNEL_LABEL[channel]}`}
      {...(whenChoices.length > 0 ? { whenChoices } : {})}
    />
  );
  if (!fault && canPrice) {
    for (const slot of slots) {
      const info = dayOf.get(slot.daypartId as string)?.d;
      if (slot.withdrawn || info?.status === 'retired') continue;
      more.push({
        key: `change-${slot.id}`,
        label: `${where} price: ${info?.name ?? 'Hours'}`,
        node: (
          <PriceForm
            channel={channel}
            itemType={itemType}
            hidden={hidden}
            trigger="Change price"
            title={`Change ${info?.name ?? 'price'} price — ${CHANNEL_LABEL[channel]}`}
            fixedDaypartId={slot.daypartId as string}
          />
        ),
      });
      if (canPair) {
        danger.push({
          key: `withdraw-${slot.id}`,
          label: `${where} price: ${info?.name ?? 'Hours'}`,
          node: (
            <form action={withdrawPriceAction}>
              {hidden}
              <input type="hidden" name="daypartId" value={slot.daypartId as string} />
              <ConfirmDestructive
                tier="confirm"
                quiet
                label="Withdraw"
                name={`Withdraw the ${info?.name ?? ''} price`}
                consequence={`Stops offering this item at the ${info?.name ?? 'hours'} price. It is not sold in those hours until you set a new price.`}
              />
            </form>
          ),
        });
      }
    }
  }
  // A time-of-day variant's add-another button and an all-day price's Withdraw are not drawn in the row: they go behind its ⋯.
  if (canPrice && showAdd && dayparted) {
    more.push({
      key: `add-${channel}`,
      label: `${where} price`,
      node: (
        <PriceForm
          channel={channel}
          itemType={itemType}
          hidden={hidden}
          trigger={!noActiveHours ? 'Add price' : 'Set price'}
          {...(!noActiveHours ? { triggerLabel: 'Add price for another time' } : {})}
          title={!noActiveHours ? `Add a price — ${CHANNEL_LABEL[channel]}` : `Set price — ${CHANNEL_LABEL[channel]}`}
          {...(whenChoices.length > 0 ? { whenChoices } : {})}
          // On a variant that already has time-of-day prices, "all day" would be refused: start on the first window with no price yet.
          defaultWhen={freeWindows[0]?.id ?? ''}
        />
      ),
    });
  }
  if (canPrice && !dayparted && row && !row.withdrawn && !switchOff) {
    danger.push({
      key: `withdraw-${channel}`,
      label: `${where} price`,
      node: (
        <form action={withdrawPriceAction}>
          {hidden}
          <ConfirmDestructive
            tier="confirm"
            quiet
            label="Withdraw"
            name={`Withdraw the ${CHANNEL_SHORT[channel]} price for ${label}`}
            consequence={`Stops offering ${label} at the ${CHANNEL_SHORT[channel]} price. It is not sold at that price until you set a new one.`}
          />
        </form>
      ),
    });
  }
  const node = (
    <div className={frame}>
      {!cell && <h3 className="text-sm font-semibold">{CHANNEL_LABEL[channel]}</h3>}
      {switchOff || soldLine}
      {fault ? (
        faultBlock
      ) : dayparted ? (
        <ul className={`divide-y divide-surface-border${cell ? ' w-full text-left' : ''}`}>
          {slots.map((slot) => {
            const info = dayOf.get(slot.daypartId as string)?.d;
            // An online rule follows the STORE price live now, not the raw per-window join: the on-now slot uses the domain-resolved row, a
            // closed window re-links to the store row live now (resolveStoreOffers' rule), and with no store row there is no line, never a wrong one.
            const slotResolved =
              channel !== 'online' ? null : row?.id === slot.id ? resolvedText(row) : storeLive ? resolvedText({ ...slot, basis: basisOf(storeLive) }) : null;
            return (
              <li key={slot.id} className="space-y-2 py-2 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{info ? `${info.name}${info.status === 'retired' ? ' (retired)' : ''}` : 'Hours'}</span>
                      {row?.id === slot.id && <Badge tone="success" label="On now" />}
                    </span>
                    {info && <span className="block text-xs text-muted tabular-nums">{windowText(info.start, info.end)}</span>}
                  </span>
                  <span className={`tabular-nums ${slot.withdrawn ? 'text-muted' : 'font-medium'}`}>{figureText(slot)}</span>
                </div>
                {slotResolved && <p className="text-sm">{slotResolved}</p>}
              </li>
            );
          })}
        </ul>
      ) : (
        <div>
          {cell && canAdd ? (
            // A priced figure is itself the button. A status (withdrawn, offered with no price) stays plain text beside a small "Set price".
            isStatus ? (
              <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
                <span className="text-muted">{figure}</span>
                {cellForm('Set price', `Set price — ${CHANNEL_SHORT[channel]}, ${label}`, SET_PRICE_TRIGGER)}
              </span>
            ) : (
              cellForm(figure, `${figure} — set the ${CHANNEL_SHORT[channel]} price for ${label}`, FIGURE_TRIGGER)
            )
          ) : row ? (
            <span className="font-medium tabular-nums">{figureText(row)}</span>
          ) : (
            <span className="text-muted">Not set</span>
          )}
          {row && resolved && <span className="block text-sm">{resolved}</span>}
        </div>
      )}
      {!fault && notNow && <p className="text-sm text-muted">{notOfferedText(notNow, data.now)}</p>}

      {laterLines}

      {canPrice && noActiveHours && (
        <p className="text-sm text-muted">This store has no active menu hours, so only an all-day price can be set here. Add hours first to price by time of day.</p>
      )}
      {canPrice && canPair && dayparted && !noActiveHours && freeWindows.length === 0 && (
        <p className="text-sm text-muted">Every set of hours already has a price. Change a price above, or withdraw one first.</p>
      )}
      {canPrice && showAdd && !dayparted && (
        <div className="flex flex-wrap items-center gap-2">
          <PriceForm
            channel={channel}
            itemType={itemType}
            hidden={hidden}
            trigger="Set price"
            title={`Set price — ${CHANNEL_LABEL[channel]}`}
            {...(whenChoices.length > 0 ? { whenChoices } : {})}
          />
        </div>
      )}
    </div>
  );
  return { node, more, danger };
}

/**
 * T-767 S2: an option row shows at most its two price buttons (store, online); a scheduled price's Clear and each channel's Withdraw sit behind the row's ⋯, Withdraw last.
 * Same actions and field names as before; Withdraw still asks first.
 */
function optionMoreItems(data: PricesPageData, o: PricesPageData['optionValues'][number], storeId: string): SheetItem[] {
  const hiddenFor = (ch: Channel, extra?: ReactNode) => (
    <>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="optionValueId" value={o.id} />
      <input type="hidden" name="channel" value={ch} />
      {extra}
    </>
  );
  const offered = channelsFor(o.online);
  const clears: SheetItem[] = offered.flatMap((ch) =>
    data.optionScheduled
      .filter((r) => r.optionValueId === o.id && r.channel === ch)
      .map((s) => ({
        key: `clear-${s.id}`,
        label: `${CHANNEL_SHORT[ch]} price scheduled`,
        value: formatBusinessDateTime(s.effectiveFrom, { dateStyle: 'long', timeStyle: 'short' }),
        node: (
          <form action={cancelScheduledOptionPriceAction}>
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="optionOfferId" value={s.id} />
            <SubmitButton variant="ghost" aria-label="Clear (cancel the scheduled price)">
              Clear
            </SubmitButton>
          </form>
        ),
      })),
  );
  const withdraws: SheetItem[] = offered.flatMap((ch) =>
    data.optionInForce.some((r) => r.optionValueId === o.id && r.channel === ch)
      ? [
          {
            key: `withdraw-${ch}`,
            label: `${CHANNEL_SHORT[ch]} price`,
            node: (
              <form action={setOptionPriceAction}>
                {hiddenFor(ch, <input type="hidden" name="withdraw" value="1" />)}
                <ConfirmDestructive
                  tier="confirm"
                  quiet
                  label="Withdraw"
                  name={`Withdraw the ${CHANNEL_LABEL[ch]} price of ${o.label}`}
                  consequence={`Stops offering ${o.label} at the ${CHANNEL_LABEL[ch]} price. It is not offered there until you set a new price.`}
                />
              </form>
            ),
          },
        ]
      : [],
  );
  return [...clears, ...withdraws];
}

function OptionPrices({ data, storeId, canPrice }: { data: PricesPageData; storeId: string; canPrice: boolean }) {
  if (data.optionValues.length === 0) return null;
  const columns = channelsFor(data.optionValues.some((o) => o.online));
  return (
    <section className="space-y-4">
      <h2 className="flex items-center text-lg font-semibold">Option prices
        <SignalTip kind="help" label="Option prices">
        What picking an option adds to (or, with a minus sign, takes off) the price. An option with no price here is not offered at this store.
        {canPrice ? ' Tap a price to change it.' : ''}
      </SignalTip>
      </h2>
      {/* One row per option, like the item prices above: the price is the button that opens its form (Table turns into cards on a phone). */}
      <Table label="Option prices">
        <thead>
          <tr>
            <Th>Option</Th>
            {columns.map((ch) => (
              <Th key={ch} numeric>
                {CHANNEL_LABEL[ch]}
              </Th>
            ))}
            {canPrice && <Th className="w-0" data-card-heading="More actions"><span className="sr-only">More actions</span></Th>}
          </tr>
        </thead>
        <tbody>
          {data.optionValues.map((o) => (
            <tr key={o.id}>
              <Td className="align-top font-medium">{o.label}</Td>
              {columns.map((ch) => {
                if (ch === 'online' && !o.online) return <Td key={ch} className="align-top text-right text-muted">—</Td>;
                const row = data.optionInForce.find((r) => r.optionValueId === o.id && r.channel === ch);
                const later = data.optionScheduled.filter((r) => r.optionValueId === o.id && r.channel === ch);
                const figure = row ? row.priceDelta : 'Not offered';
                const hidden = (
                  <>
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="optionValueId" value={o.id} />
                    <input type="hidden" name="channel" value={ch} />
                  </>
                );
                return (
                  <Td key={ch} className="align-top text-right tabular-nums">
                    <div className="flex flex-col items-end gap-2">
                      {canPrice ? (
                        <FormModal
                          trigger={figure}
                          triggerIcon={null}
                          triggerVariant="ghost"
                          triggerClassName={row ? FIGURE_TRIGGER : SET_PRICE_TRIGGER}
                          triggerLabel={`${figure}: set the ${CHANNEL_SHORT[ch]} price of ${o.label}`}
                          title={`Price of ${o.label}: ${CHANNEL_LABEL[ch]}`}
                          size="md"
                        >
                          <CheckedForm rules={MENU_OPTION_PRICE_RULES} action={setOptionPriceAction} className="space-y-4">
                            {hidden}
                            <FormGrid>
                              <Field label="Price change" className="text-sm" rule={MENU_OPTION_PRICE_RULES.priceDelta}>
                                <Input {...nativeAttrs(MENU_OPTION_PRICE_RULES.priceDelta)} className="w-full" />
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
                      ) : (
                        <span className={row ? 'font-medium' : 'text-muted'}>{figure}</span>
                      )}
                      {later.map((s) => (
                        <div key={s.id} className="flex flex-wrap items-center justify-end gap-2 text-sm">
                          <Badge tone="info" label="Scheduled" />
                          <span>{`${formatBusinessDateTime(s.effectiveFrom, { dateStyle: 'long', timeStyle: 'short' })}: ${s.withdrawn ? 'Withdrawn' : (s.priceDelta ?? '')}`}</span>
                        </div>
                      ))}
                    </div>
                  </Td>
                );
              })}
              {canPrice && (
                <Td className="align-top text-right">
                  <RowActions more={{ name: o.label, items: optionMoreItems(data, o, storeId) }} />
                </Td>
              )}
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}
