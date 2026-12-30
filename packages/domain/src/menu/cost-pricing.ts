/**
 * Pure, DB-free cost-based pricing math for `/menu` (whole-peso round UP, never JS floats):
 *   - Effective cost = manualCost ?? lastDeliveryCost.
 *   - Cost-based price setup is disabled when effective cost is null or <= 0; manual price is always allowed.
 *   - A new delivery updates lastDeliveryCost and flags costChanged instead of silently overwriting live till prices.
 *   - Variations inherit the main item's active price until explicitly overridden.
 */
import { authorize, type Actor } from '@shareat/auth';
import { listPricingRulesForStore, menuRepo, upsertPricingRule, variantCostsFor, type Tx } from '@shareat/db';
import { decimal } from '@shareat/core/money';
import { pow10, textOf } from '../shared/exact-decimal';
import { gone, refuse } from '../shared/refusal';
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

export interface VariationLink {
  readonly variantId: string;
  readonly inheritMainPrice: boolean;
}

const centavos = (v: string): bigint => BigInt(decimal(v, '14,2').replace('.', ''));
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
    rawCentavos = cost + centavos(rule.value);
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

/** Returns which variations should receive `mainActivePrice` when the main item is saved. */
export function planInheritedVariationPrices(
  mainActivePrice: string,
  variations: readonly VariationLink[],
): { variantId: string; price: string }[] {
  const price = textOf(centavos(mainActivePrice), 2);
  return variations.filter((v) => v.inheritMainPrice).map((v) => ({ variantId: v.variantId, price }));
}

export interface SaveVariantCostPricingInput {
  storeId: string;
  variantId: string;
  manualCost: string | null;
  costRuleMode: CostRuleMode | null;
  costRuleValue: string | null;
  activeSource: 'cost_rule' | 'manual';
  manualPrice: string | null;
  inheritMainPrice?: boolean;
}

export interface SaveVariantCostPricingResult {
  writtenPrice: string | null;
  updatedVariationIds: string[];
}

function parseWholePesoPrice(raw: string, rawLabel: string, humanLabel: string): string {
  const parsed = parseMenuAmount(raw, rawLabel, humanLabel, false);
  const c = centavos(parsed);
  if (c <= 0n) {
    throw refuse(`${rawLabel}: price must be greater than zero.`, `${humanLabel} must be greater than ₱0.`);
  }
  if (c % 100n !== 0n) {
    throw refuse(`${rawLabel}: price must be a whole peso.`, `${humanLabel} must be a whole peso amount (no centavos).`);
  }
  return textOf(c, 2);
}

async function liveStorePriceOf(trx: Tx, storeId: string, variantId: string): Promise<string | null> {
  const now = await menuRepo.dbNow(trx);
  const offers = await menuRepo.offersInForce(trx, storeId, now);
  const row = offers.find(
    (o) =>
      o.variantId === variantId &&
      o.channel === 'store' &&
      o.daypartId === null &&
      !o.withdrawn &&
      o.pricingMode === 'fixed' &&
      o.bundleHeads == null,
  );
  return row?.amount ?? null;
}

async function cascadeInheritedPrices(
  trx: Tx,
  actor: Actor,
  storeId: string,
  mainVariant: { id: string; menuItemId: string; isDefault: boolean },
  writtenPrice: string,
): Promise<string[]> {
  if (!mainVariant.isDefault) return [];
  const allVariants = await menuRepo.variantsOfItem(trx, actor.orgId, mainVariant.menuItemId);
  const siblings = allVariants.filter((v) => v.status === 'active' && !v.isDefault && v.id !== mainVariant.id);
  if (siblings.length === 0) return [];
  const siblingRules = await listPricingRulesForStore(
    trx,
    actor.orgId,
    storeId,
    siblings.map((v) => v.id),
  );
  const links: VariationLink[] = siblings.map((v) => ({
    variantId: v.id,
    inheritMainPrice: siblingRules.get(v.id)?.inheritMainPrice ?? true,
  }));
  const planned = planInheritedVariationPrices(writtenPrice, links);
  const updatedIds: string[] = [];
  for (const p of planned) {
    await setMenuOffer(actor, { storeId, variantId: p.variantId, channel: 'store', pricingMode: 'fixed', amount: p.price }, trx);
    updatedIds.push(p.variantId);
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
    const livePrice = await liveStorePriceOf(trx, input.storeId, input.variantId);

    let writtenPrice: string | null = null;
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
      await setMenuOffer(
        actor,
        { storeId: input.storeId, variantId: input.variantId, channel: 'store', pricingMode: 'fixed', amount: computedPrice },
        trx,
      );
      writtenPrice = computedPrice;
    } else if (input.activeSource === 'manual') {
      const manualPriceRaw = input.manualPrice !== null && input.manualPrice.trim() !== '' ? input.manualPrice.trim() : null;
      if (manualPriceRaw !== null) {
        const normalizedManualPrice = parseWholePesoPrice(
          manualPriceRaw,
          'saveVariantCostPricing: manualPrice',
          'Manual price',
        );
        await setMenuOffer(
          actor,
          { storeId: input.storeId, variantId: input.variantId, channel: 'store', pricingMode: 'fixed', amount: normalizedManualPrice },
          trx,
        );
        writtenPrice = normalizedManualPrice;
      }
    } else {
      throw refuse('saveVariantCostPricing: invalid activeSource.', 'Choose either cost rule or manual price.');
    }

    const inheritMainPrice = variant.isDefault ? true : (input.inheritMainPrice ?? existingRule?.inheritMainPrice ?? true);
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
      writtenPrice !== null ? await cascadeInheritedPrices(trx, actor, input.storeId, variant, writtenPrice) : [];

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
    const livePrice = await liveStorePriceOf(trx, input.storeId, input.variantId);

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

    await setMenuOffer(
      actor,
      { storeId: input.storeId, variantId: input.variantId, channel: 'store', pricingMode: 'fixed', amount: resolved.computedPrice },
      trx,
    );
    const updatedVariationIds = await cascadeInheritedPrices(trx, actor, input.storeId, variant, resolved.computedPrice);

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
