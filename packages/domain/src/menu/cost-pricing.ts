/**
 * Pure, DB-free cost-based pricing math for `/menu` (whole-peso round UP, never JS floats):
 *   - Effective cost = manualCost ?? lastDeliveryCost.
 *   - Cost-based price setup is disabled when effective cost is null or <= 0; manual price is always allowed.
 *   - A new delivery updates lastDeliveryCost and flags costChanged instead of silently overwriting live till prices.
 *   - Variations inherit the main item's active price until explicitly overridden.
 */
import { decimal } from '@shareat/core/money';
import { pow10, textOf } from '../shared/exact-decimal';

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
