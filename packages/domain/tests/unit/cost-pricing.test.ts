import { describe, expect, it } from 'vitest';
import {
  ceilToPeso,
  computePriceFromCost,
  planInheritedVariationPrices,
  resolveEffectiveCost,
  resolveItemPricing,
} from '../../src/menu/cost-pricing';

describe('ceilToPeso', () => {
  it('keeps exact whole pesos and rounds any positive centavo UP to the next peso', () => {
    expect(ceilToPeso(10000n)).toBe(10000n);
    expect(ceilToPeso(10001n)).toBe(10100n);
    expect(ceilToPeso(10050n)).toBe(10100n);
    expect(ceilToPeso(10099n)).toBe(10100n);
    expect(ceilToPeso(0n)).toBe(0n);
  });
});

describe('resolveEffectiveCost', () => {
  it('prefers manual cost over delivery cost, and disables cost rule for null or 0', () => {
    expect(resolveEffectiveCost('50.00', '65.00')).toEqual({
      amount: '65.00',
      source: 'manual',
      deliveryCostAvailable: true,
      canUseCostRule: true,
    });
    expect(resolveEffectiveCost('50.00', null)).toEqual({
      amount: '50.00',
      source: 'delivery',
      deliveryCostAvailable: true,
      canUseCostRule: true,
    });
    expect(resolveEffectiveCost(null, null)).toEqual({
      amount: null,
      source: 'none',
      deliveryCostAvailable: false,
      canUseCostRule: false,
    });
    expect(resolveEffectiveCost('0.00', null).canUseCostRule).toBe(false);
    expect(resolveEffectiveCost('50.00', '0.00').canUseCostRule).toBe(false);
  });
});

describe('computePriceFromCost', () => {
  it('rounds fixed and percent markups UP to a whole peso using exact bigint math', () => {
    // 100.00 + 25.00 = 125.00 (exact)
    expect(computePriceFromCost('100.00', { mode: 'fixed_markup', value: '25.00' })).toBe('125.00');
    // 100.00 + 25.01 = 125.01 -> 126.00
    expect(computePriceFromCost('100.00', { mode: 'fixed_markup', value: '25.01' })).toBe('126.00');
    // 33.33 * 1.50 = 49.995 -> 50.00
    expect(computePriceFromCost('33.33', { mode: 'percent_markup', value: '50' })).toBe('50.00');
    // 100.01 * 1.10 = 110.011 -> 111.00
    expect(computePriceFromCost('100.01', { mode: 'percent_markup', value: '10' })).toBe('111.00');
    // Missing or zero cost returns null
    expect(computePriceFromCost(null, { mode: 'percent_markup', value: '50' })).toBeNull();
    expect(computePriceFromCost('0.00', { mode: 'fixed_markup', value: '50.00' })).toBeNull();
  });
});

describe('resolveItemPricing', () => {
  it('flags costChanged without silently overwriting livePrice when delivery cost changes', () => {
    const r = resolveItemPricing({
      lastDeliveryCost: '110.00',
      manualCost: null,
      costRule: { mode: 'percent_markup', value: '50' }, // 165.00
      activeSource: 'cost_rule',
      livePrice: '150.00',
      manualPrice: null,
    });
    expect(r.computedPrice).toBe('165.00');
    expect(r.activePrice).toBe('150.00'); // live price stays untouched until Apply
    expect(r.costChanged).toBe(true);
    expect(r.computedSuperseded).toBe(false);
  });

  it('grays out computed price when manual price supersedes it, and allows manual price with no cost', () => {
    const overridden = resolveItemPricing({
      lastDeliveryCost: '100.00',
      manualCost: null,
      costRule: { mode: 'percent_markup', value: '50' },
      activeSource: 'manual',
      livePrice: '150.00',
      manualPrice: '199.00',
    });
    expect(overridden.computedPrice).toBe('150.00');
    expect(overridden.computedSuperseded).toBe(true);
    expect(overridden.activePrice).toBe('199.00');
    expect(overridden.costChanged).toBe(false);

    const noCost = resolveItemPricing({
      lastDeliveryCost: null,
      manualCost: null,
      costRule: { mode: 'percent_markup', value: '50' },
      activeSource: 'manual',
      livePrice: '99.00',
      manualPrice: '99.00',
    });
    expect(noCost.costRuleEnabled).toBe(false);
    expect(noCost.computedPrice).toBeNull();
    expect(noCost.activePrice).toBe('99.00');
    expect(noCost.activeSource).toBe('manual');
  });
});

describe('planInheritedVariationPrices', () => {
  it('updates only variations that still inherit the main item price', () => {
    const plan = planInheritedVariationPrices('150.00', [
      { variantId: 'v1', inheritMainPrice: true },
      { variantId: 'v2', inheritMainPrice: false },
      { variantId: 'v3', inheritMainPrice: true },
    ]);
    expect(plan).toEqual([
      { variantId: 'v1', price: '150.00' },
      { variantId: 'v3', price: '150.00' },
    ]);
  });
});
