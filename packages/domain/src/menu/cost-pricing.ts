/**
 * Pure, DB-free cost-based pricing math for `/menu` (whole-peso round UP, never JS floats):
 *   - Effective cost = manualCost ?? lastDeliveryCost.
 *   - Cost-based price setup is disabled when effective cost is null or <= 0; manual price is always allowed.
 *   - A new delivery updates lastDeliveryCost and flags costChanged instead of silently overwriting live till prices.
 *   - A size follows the main item's price only by `sizeFollowsMain` (DEF-1111): one rule for the save, the apply and the screen.
 */
import { authorize, type Actor } from '@shareat/auth';
import { listPricingRulesForStore, menuRepo, upsertPricingRule, variantCostsFor, type Tx } from '@shareat/db';
import { decimal } from '@shareat/core/money';
import { pow10, textOf } from '../shared/exact-decimal';
import { gone, refuse } from '../shared/refusal';
import { assertVariantHasKitchenToSwitchOn } from './kitchen-route';
import { setMenuOffer } from './pricing';
import { audit, inTx, parseMarkupPercent, parseMenuAmount } from './shared';

export type CostRuleMode = 'fixed_markup' | 'percent_markup';

export interface EffectiveCost {
  /** 2-decimal text, or null when neither manual nor delivery cost exists. */
  readonly amount: string | null;
  readonly source: 'manual' | 'delivery' | 'none';
  /** True when a manual override is active and a delivery cost is also present. */
  readonly deliveryCostAvailable: boolean;
  /** False when cost is null or <= 0 (disables cost-based price setup only; manual price stays enabled). */
  readonly canUseCostRule: boolean;
}

export interface CostRule {
  readonly mode: CostRuleMode;
  /** For `fixed_markup`: 2-decimal pesos. For `percent_markup`: up to 4-decimal percent (e.g. '40' or '37.5'). */
  readonly value: string;
}

export interface ItemPricingInput {
  readonly lastDeliveryCost: string | null;
  readonly manualCost: string | null;
  readonly costRule: CostRule | null;
  readonly activeSource: 'cost_rule' | 'manual';
  /** Currently live selling price at the till (2-decimal text), or null if unset. */
  readonly livePrice: string | null;
  /** Explicit manual price when `activeSource === 'manual'` (2-decimal text), or null. */
  readonly manualPrice: string | null;
}

export interface ResolvedItemPricing {
  readonly effectiveCost: EffectiveCost;
  readonly costRuleEnabled: boolean;
  /** Computed whole-peso price rounded UP from effectiveCost + costRule, or null if cost/rule unavailable. */
  readonly computedPrice: string | null;
  /** True when manual price supersedes the computed price (UI grays out Price setup). */
  readonly computedSuperseded: boolean;
  /** Active selling price shown/used for this item (whole-peso when computed). */
  readonly activePrice: string | null;
  readonly activeSource: 'cost_rule' | 'manual' | 'none';
  /** True when item uses `cost_rule` and the newly computed price differs from `livePrice` (needs manager Apply). */
  readonly costChanged: boolean;
}

/** The all-day counter price of one variant. `special` = its counter row is not one plain price (a bundle, prices by menu hour, a refill, or taken off sale). */
export interface CounterPrice {
  /** 2-decimal text, or null when there is no plain all-day price. */
  readonly amount: string | null;
  readonly special: boolean;
}

export interface SizeLink {
  /** The saved rule's switch; undefined when the size has no saved rule. */
  readonly inheritRule: boolean | undefined;
  readonly price: CounterPrice;
}

type OfferRow = Pick<menuRepo.OfferInForce, 'variantId' | 'channel' | 'daypartId' | 'withdrawn' | 'pricingMode' | 'amount' | 'bundleHeads'>;

const centavos = (v: string): bigint => BigInt(decimal(v, '14,2').replace('.', ''));
const markupUnits = (v: string): bigint => BigInt(decimal(v, '14,4').replace('.', ''));
const percentUnits = (v: string): bigint => BigInt(decimal(v, '8,4').replace('.', ''));

/** Ceiling division for positive numerator and denominator. */
function divCeil(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new RangeError('divCeil: denominator must be positive');
  if (num >= 0n) return (num + den - 1n) / den;
  return num / den;
}

/** Round UP (`ceil`) centavos to the next whole peso (e.g. 10001n -> 10100n, 10000n -> 10000n). */
export function ceilToPeso(amountCentavos: bigint): bigint {
  const rem = amountCentavos % 100n;
  if (rem === 0n) return amountCentavos;
  if (amountCentavos > 0n) return amountCentavos + (100n - rem);
  return amountCentavos - rem;
}

/** Resolve effective cost from optional manual override and latest posted delivery cost. */
export function resolveEffectiveCost(lastDeliveryCost: string | null, manualCost: string | null): EffectiveCost {
  if (manualCost !== null) {
    const c = centavos(manualCost);
    return {
      amount: textOf(c, 2),
      source: 'manual',
      deliveryCostAvailable: lastDeliveryCost !== null,
      canUseCostRule: c > 0n,
    };
  }
  if (lastDeliveryCost !== null) {
    const c = centavos(lastDeliveryCost);
    return {
      amount: textOf(c, 2),
      source: 'delivery',
      deliveryCostAvailable: true,
      canUseCostRule: c > 0n,
    };
  }
  return {
    amount: null,
    source: 'none',
    deliveryCostAvailable: false,
    canUseCostRule: false,
  };
}

/** Compute selling price from cost + markup rule, always rounded UP to a whole peso. Returns null if cost is null/<=0 or result <= 0. */
export function computePriceFromCost(costAmount: string | null, rule: CostRule | null): string | null {
  if (costAmount === null || rule === null) return null;
  const cost = centavos(costAmount);
  if (cost <= 0n) return null;

  let rawCentavos: bigint;
  if (rule.mode === 'fixed_markup') {
    // The stored value is numeric(14,4), so it reads back as '25.0000'.
    rawCentavos = divCeil(cost * 100n + markupUnits(rule.value), 100n);
  } else {
    // cost * (100 + pct) / 100 with pct in ten-thousandths of a percent => denominator 1_000_000.
    // Ceiling division guarantees any fraction of a centavo rounds UP before rounding up to the whole peso.
    const factor = pow10(6) + percentUnits(rule.value);
    if (factor <= 0n) return null;
    rawCentavos = divCeil(cost * factor, pow10(6));
  }

  if (rawCentavos <= 0n) return null;
  return textOf(ceilToPeso(rawCentavos), 2);
}

/** Resolve all display/flag states for one item row on `/menu`. */
export function resolveItemPricing(input: ItemPricingInput): ResolvedItemPricing {
  const effectiveCost = resolveEffectiveCost(input.lastDeliveryCost, input.manualCost);
  const costRuleEnabled = effectiveCost.canUseCostRule;
  const computedPrice = costRuleEnabled ? computePriceFromCost(effectiveCost.amount, input.costRule) : null;

  if (input.activeSource === 'manual' && input.manualPrice !== null) {
    return {
      effectiveCost,
      costRuleEnabled,
      computedPrice,
      computedSuperseded: computedPrice !== null,
      activePrice: textOf(centavos(input.manualPrice), 2),
      activeSource: 'manual',
      costChanged: false,
    };
  }

  if (input.activeSource === 'cost_rule' && computedPrice !== null) {
    const liveNorm = input.livePrice === null ? null : textOf(centavos(input.livePrice), 2);
    return {
      effectiveCost,
      costRuleEnabled,
      computedPrice,
      computedSuperseded: false,
      // Live till price stays what it was until manager clicks Apply.
      activePrice: liveNorm ?? computedPrice,
      activeSource: 'cost_rule',
      costChanged: liveNorm !== null && liveNorm !== computedPrice,
    };
  }

  if (input.livePrice !== null) {
    return {
      effectiveCost,
      costRuleEnabled,
      computedPrice,
      computedSuperseded: false,
      activePrice: textOf(centavos(input.livePrice), 2),
      activeSource: 'manual',
      costChanged: false,
    };
  }

  return {
    effectiveCost,
    costRuleEnabled,
    computedPrice,
    computedSuperseded: false,
    activePrice: null,
    activeSource: 'none',
    costChanged: false,
  };
}

/** The variant's all-day counter price, from the store's offer rows in force (`menuRepo.offersInForce`). */
export function counterPriceOf(offers: readonly OfferRow[], variantId: string): CounterPrice {
  const rows = offers.filter((o) => o.variantId === variantId && o.channel === 'store');
  if (rows.length === 0) return { amount: null, special: false };
  const plain = rows.find((o) => o.daypartId === null && !o.withdrawn && o.pricingMode === 'fixed' && o.bundleHeads == null && o.amount !== null);
  return plain ? { amount: textOf(centavos(plain.amount!), 2), special: false } : { amount: null, special: true };
}

/**
 * DEF-1111, THE rule for "this size copies the main item's price": its saved rule says so (or it has none) AND it has no counter
 * price yet, or its price equals the main item's. A size whose price differs is never overwritten, whatever its saved rule says;
 * neither is one priced by bundle or menu hour, or taken off sale. On a save, `mainPrice` is the main price from BEFORE the save.
 */
export function sizeFollowsMain(size: SizeLink, mainPrice: string | null): boolean {
  if (size.inheritRule === false || size.price.special) return false;
  if (size.price.amount === null) return true;
  return mainPrice !== null && centavos(size.price.amount) === centavos(mainPrice);
}

/** What `sizeFollowsMain` reads for one size. A kept store price makes a size that is not on sale one with a price of its own (T-797). */
export function sizeLinkInput(rule: { inheritMainPrice: boolean; keptStorePrice?: string | null } | undefined, price: CounterPrice): SizeLink {
  const keptOnly = price.amount === null && rule?.keptStorePrice != null;
  return { inheritRule: rule?.inheritMainPrice, price: keptOnly ? { amount: null, special: true } : price };
}

/** What saving a size's typed price does. `price` null = write no offer. */
function planSizeSave(copyMain: boolean, typed: string | null, size: CounterPrice, mainPrice: string | null): { price: string | null; inheritMainPrice: boolean } {
  const asFilledIn = typed === null || typed === size.amount;
  if (!copyMain || (!asFilledIn && typed !== mainPrice)) return { price: asFilledIn ? null : typed, inheritMainPrice: false };
  if (asFilledIn && size.special) return { price: null, inheritMainPrice: true };
  // Nothing to copy yet: a size with a price of its own keeps it, and is not stored as a copy.
  if (mainPrice === null) return { price: null, inheritMainPrice: size.amount === null };
  return { price: mainPrice === size.amount ? null : mainPrice, inheritMainPrice: true };
}

export interface SaveVariantCostPricingInput {
  storeId: string;
  variantId: string;
  manualCost: string | null;
  costRuleMode: CostRuleMode | null;
  costRuleValue: string | null;
  activeSource: 'cost_rule' | 'manual';
  /** The typed price; null = left as it is. */
  manualPrice: string | null;
  /** Sizes only: the "Copy main item price" switch. Omitted = `sizeFollowsMain` as things stand. */
  inheritMainPrice?: boolean;
}

export interface SaveVariantCostPricingResult {
  /** The new counter price, or null when the save changed no price. */
  writtenPrice: string | null;
  updatedVariationIds: string[];
}

/** The live price sent back unchanged is always accepted (it may predate the whole-peso rule); a new price is whole pesos above zero. */
function parseTypedPrice(raw: string, livePrice: string | null): string {
  const rawLabel = 'saveVariantCostPricing: manualPrice';
  const humanLabel = 'Manual price';
  const parsed = parseMenuAmount(raw, rawLabel, humanLabel, false);
  if (parsed === livePrice) return parsed;
  const c = centavos(parsed);
  if (c <= 0n) {
    throw refuse(`${rawLabel}: price must be greater than zero.`, `${humanLabel} must be greater than ₱0.`);
  }
  if (c % 100n !== 0n) {
    throw refuse(`${rawLabel}: price must be a whole peso.`, `${humanLabel} must be a whole peso amount (no centavos).`);
  }
  return textOf(c, 2);
}

const offersNow = async (trx: Tx, storeId: string) => menuRepo.offersInForce(trx, storeId, await menuRepo.dbNow(trx));

const writeCounterPrice = (trx: Tx, actor: Actor, storeId: string, variantId: string, amount: string) =>
  setMenuOffer(actor, { storeId, variantId, channel: 'store', pricingMode: 'fixed', amount }, trx);

/** Writes the main item's new price to the sizes that follow it. `before` = the offers in force before the main price was written. */
async function cascadeInheritedPrices(
  trx: Tx,
  actor: Actor,
  storeId: string,
  mainVariant: { id: string; menuItemId: string; isDefault: boolean },
  before: readonly OfferRow[],
  writtenPrice: string,
): Promise<string[]> {
  if (!mainVariant.isDefault) return [];
  const sizes = (await menuRepo.variantsOfItem(trx, actor.orgId, mainVariant.menuItemId)).filter((v) => v.status === 'active' && !v.isDefault);
  const rules = await listPricingRulesForStore(trx, actor.orgId, storeId, sizes.map((v) => v.id));
  const mainPrice = counterPriceOf(before, mainVariant.id).amount;
  const updatedIds: string[] = [];
  for (const v of sizes) {
    if (!sizeFollowsMain(sizeLinkInput(rules.get(v.id), counterPriceOf(before, v.id)), mainPrice)) continue;
    await writeCounterPrice(trx, actor, storeId, v.id, writtenPrice);
    updatedIds.push(v.id);
  }
  return updatedIds;
}

/**
 * Saves per-store, per-variant cost-based pricing rules and, when appropriate, updates the live store offer
 * and any inheriting sibling variations in the same transaction.
 */
export async function saveVariantCostPricing(
  actor: Actor,
  input: SaveVariantCostPricingInput,
  tx?: Tx,
): Promise<SaveVariantCostPricingResult> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'set_menu_price', { storeId: input.storeId });
    const variant = await menuRepo.getVariant(trx, actor.orgId, input.variantId);
    if (!variant) throw gone(`saveVariantCostPricing: variant ${input.variantId} does not exist.`, 'variant');

    const existingRule = (await listPricingRulesForStore(trx, actor.orgId, input.storeId, [input.variantId])).get(input.variantId);
    const manualCostRaw = input.manualCost !== null && input.manualCost.trim() !== '' ? input.manualCost.trim() : null;
    const manualCost =
      manualCostRaw === null
        ? null
        : parseMenuAmount(manualCostRaw, 'saveVariantCostPricing: manualCost', 'Manual cost', false);

    const hasMode = input.costRuleMode !== null;
    const hasValue = input.costRuleValue !== null && input.costRuleValue.trim() !== '';
    if (hasMode !== hasValue) {
      throw refuse(
        'saveVariantCostPricing: costRuleMode and costRuleValue must be set together.',
        'Choose a markup type and enter a markup value, or clear both.',
      );
    }

    let costRuleMode: CostRuleMode | null = null;
    let costRuleValue: string | null = null;
    if (hasMode && hasValue) {
      costRuleMode = input.costRuleMode;
      if (costRuleMode === 'fixed_markup') {
        costRuleValue = parseMenuAmount(
          input.costRuleValue!.trim(),
          'saveVariantCostPricing: costRuleValue',
          'Markup amount',
          false,
        );
      } else if (costRuleMode === 'percent_markup') {
        costRuleValue = parseMarkupPercent(
          input.costRuleValue!.trim(),
          'saveVariantCostPricing: costRuleValue',
          'Markup percent',
        );
      } else {
        throw refuse(
          'saveVariantCostPricing: invalid costRuleMode.',
          'Choose either +₱ (fixed markup) or +% (percent markup).',
        );
      }
    }

    const costs = await variantCostsFor(trx, actor.orgId, [input.variantId]);
    const costEntry = costs.get(input.variantId);
    const lastDeliveryCost = costEntry && costEntry.cost !== null ? costEntry.cost : null;
    const effectiveCost = resolveEffectiveCost(lastDeliveryCost, manualCost);
    const offers = await offersNow(trx, input.storeId);
    const current = counterPriceOf(offers, input.variantId);
    const livePrice = current.amount;

    let writtenPrice: string | null = null;
    // A main item copies nothing, a computed price is a size's own: both keep these values.
    let inheritMainPrice = variant.isDefault;
    if (input.activeSource === 'cost_rule') {
      if (!effectiveCost.canUseCostRule) {
        throw refuse(
          'saveVariantCostPricing: cost_rule requires positive effective cost.',
          'No cost yet. Enter a manual cost or use a manual price instead.',
        );
      }
      if (!costRuleMode || !costRuleValue) {
        throw refuse(
          'saveVariantCostPricing: cost_rule requires mode and value.',
          'Enter a markup rule (+₱ or +%) before using the computed price.',
        );
      }
      const computedPrice = computePriceFromCost(effectiveCost.amount, { mode: costRuleMode, value: costRuleValue });
      if (computedPrice === null) {
        throw refuse(
          'saveVariantCostPricing: computed price must be positive.',
          'The cost rule produces a price of ₱0 or less. Adjust the markup rule.',
        );
      }
      if (computedPrice !== livePrice) writtenPrice = computedPrice;
    } else if (input.activeSource === 'manual') {
      const manualPriceRaw = input.manualPrice !== null && input.manualPrice.trim() !== '' ? input.manualPrice.trim() : null;
      const typed = manualPriceRaw === null ? null : parseTypedPrice(manualPriceRaw, livePrice);
      if (variant.isDefault) {
        if (typed !== livePrice) writtenPrice = typed;
      } else {
        const main = (await menuRepo.variantsOfItem(trx, actor.orgId, variant.menuItemId)).find((v) => v.isDefault);
        const mainPrice = main ? counterPriceOf(offers, main.id).amount : null;
        const copyMain = input.inheritMainPrice ?? sizeFollowsMain(sizeLinkInput(existingRule, current), mainPrice);
        const plan = planSizeSave(copyMain, typed, current, mainPrice);
        writtenPrice = plan.price;
        inheritMainPrice = plan.inheritMainPrice;
        // The screen checks the kitchen for a typed price; a size switched on by copying the main price needs one too.
        if (typed === null && writtenPrice !== null) {
          await assertVariantHasKitchenToSwitchOn(trx, actor.orgId, { storeId: input.storeId, variantId: input.variantId });
        }
      }
    } else {
      throw refuse('saveVariantCostPricing: invalid activeSource.', 'Choose either cost rule or manual price.');
    }

    if (writtenPrice !== null) await writeCounterPrice(trx, actor, input.storeId, input.variantId, writtenPrice);
    await upsertPricingRule(trx, actor.orgId, {
      storeId: input.storeId,
      variantId: input.variantId,
      manualCost: manualCost === null ? null : decimal(manualCost, '14,2'),
      costRuleMode,
      costRuleValue: costRuleValue === null ? null : decimal(costRuleValue, '14,4'),
      activeSource: input.activeSource,
      inheritMainPrice,
      updatedBy: actor.personId,
    });

    const updatedVariationIds =
      writtenPrice !== null ? await cascadeInheritedPrices(trx, actor, input.storeId, variant, offers, writtenPrice) : [];

    await audit(
      trx,
      actor,
      'menu_offer_set',
      input.storeId,
      input.variantId,
      existingRule ? { ...existingRule, livePrice } : { livePrice },
      {
        manualCost,
        costRuleMode,
        costRuleValue,
        activeSource: input.activeSource,
        inheritMainPrice,
        writtenPrice,
        updatedVariationIds,
      },
    );

    return { writtenPrice, updatedVariationIds };
  });
}

/** The stored markup reads back as '25.0000', which the peso parser refuses: the same figure without its trailing zeros. */
const trimZeros = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/**
 * T-794: the menu list's store price box. A typed price on an item that is on sale with one plain price set by hand. It goes through
 * `saveVariantCostPricing` (so sizes follow as on /prices) and passes the saved cost and markup back, because that save replaces the whole rule.
 */
export async function saveQuickStorePrice(
  actor: Actor,
  input: { storeId: string; variantId: string; amount: string },
  tx?: Tx,
): Promise<SaveVariantCostPricingResult> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'set_menu_price', { storeId: input.storeId });
    const variant = await menuRepo.getVariant(trx, actor.orgId, input.variantId);
    if (!variant) throw gone(`saveQuickStorePrice: variant ${input.variantId} does not exist.`, 'variant');
    // The same lock a switch-off takes, so it cannot land between the checks and the write.
    await menuRepo.lockKey(trx, input.variantId);
    const mine = (await offersNow(trx, input.storeId)).filter((r) => r.variantId === input.variantId && r.channel === 'store' && !r.withdrawn);
    if (mine.length === 0) throw refuse('saveQuickStorePrice: not on sale.', 'This item is off. Switch it on first.');
    const livePrice = counterPriceOf(mine, input.variantId).amount;
    if (livePrice === null || mine.some((r) => r.daypartId !== null || r.bundleHeads !== null)) {
      throw refuse('saveQuickStorePrice: the counter price is by hour or a bundle.', 'This item is priced by menu hour or as a bundle. Change it on the Prices page.');
    }
    const rule = (await listPricingRulesForStore(trx, actor.orgId, input.storeId, [input.variantId])).get(input.variantId);
    if (rule?.activeSource === 'cost_rule') {
      throw refuse('saveQuickStorePrice: priced from cost.', 'This item is priced from its cost. Change it on the Prices page.');
    }
    const price = parseTypedPrice(input.amount, livePrice);
    if (price === livePrice) return { writtenPrice: null, updatedVariationIds: [] };
    return saveVariantCostPricing(
      actor,
      {
        storeId: input.storeId,
        variantId: input.variantId,
        manualCost: rule?.manualCost ?? null,
        costRuleMode: rule?.costRuleMode ?? null,
        costRuleValue: rule?.costRuleValue == null ? null : trimZeros(rule.costRuleValue),
        activeSource: 'manual',
        manualPrice: price,
      },
      trx,
    );
  });
}

/**
 * Applies a flagged cost-based price change to the live store offer (and inheriting variations).
 * Refuses if the variant is not currently flagged (`costChanged === false`).
 */
export async function applyFlaggedCostPrice(
  actor: Actor,
  input: { storeId: string; variantId: string },
  tx?: Tx,
): Promise<SaveVariantCostPricingResult> {
  return inTx(tx, actor.orgId, async (trx) => {
    await authorize(trx, actor, 'set_menu_price', { storeId: input.storeId });
    const variant = await menuRepo.getVariant(trx, actor.orgId, input.variantId);
    if (!variant) throw gone(`applyFlaggedCostPrice: variant ${input.variantId} does not exist.`, 'variant');

    const rule = (await listPricingRulesForStore(trx, actor.orgId, input.storeId, [input.variantId])).get(input.variantId);
    if (!rule) {
      throw refuse('applyFlaggedCostPrice: no pricing rule for variant.', 'This item has no cost-based price rule to apply.');
    }

    const costs = await variantCostsFor(trx, actor.orgId, [input.variantId]);
    const costEntry = costs.get(input.variantId);
    const lastDeliveryCost = costEntry && costEntry.cost !== null ? costEntry.cost : null;
    const offers = await offersNow(trx, input.storeId);
    const livePrice = counterPriceOf(offers, input.variantId).amount;

    const resolved = resolveItemPricing({
      lastDeliveryCost,
      manualCost: rule.manualCost,
      costRule:
        rule.costRuleMode && rule.costRuleValue
          ? { mode: rule.costRuleMode, value: rule.costRuleValue }
          : null,
      activeSource: rule.activeSource,
      livePrice,
      manualPrice: null,
    });

    if (!resolved.costChanged || !resolved.computedPrice) {
      throw refuse(
        'applyFlaggedCostPrice: variant price is not flagged as changed.',
        'The live price already matches the computed price.',
      );
    }

    await writeCounterPrice(trx, actor, input.storeId, input.variantId, resolved.computedPrice);
    // A size's computed price is its own: never leave "copies the main price" stored beside it.
    if (!variant.isDefault && rule.inheritMainPrice) {
      await upsertPricingRule(trx, actor.orgId, {
        storeId: input.storeId,
        variantId: input.variantId,
        manualCost: rule.manualCost === null ? null : decimal(rule.manualCost, '14,2'),
        costRuleMode: rule.costRuleMode,
        costRuleValue: rule.costRuleValue === null ? null : decimal(rule.costRuleValue, '14,4'),
        activeSource: rule.activeSource,
        inheritMainPrice: false,
        updatedBy: actor.personId,
      });
    }
    const updatedVariationIds = await cascadeInheritedPrices(trx, actor, input.storeId, variant, offers, resolved.computedPrice);

    await audit(
      trx,
      actor,
      'menu_offer_set',
      input.storeId,
      input.variantId,
      { livePrice, rule },
      {
        appliedFromCostFlag: true,
        writtenPrice: resolved.computedPrice,
        updatedVariationIds,
      },
    );

    return { writtenPrice: resolved.computedPrice, updatedVariationIds };
  });
}
