import { describe, expect, it } from 'vitest';
import {
  ceilToPeso,
  computePriceFromCost,
  counterPriceOf,
  resolveEffectiveCost,
  resolveItemPricing,
  sizeFollowsMain,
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
    // A stored markup reads back from numeric(14,4) with four decimals (DEF-1111: this threw, so a saved +₱ rule could not be shown or applied).
    expect(computePriceFromCost('100.00', { mode: 'fixed_markup', value: '25.0000' })).toBe('125.00');
    expect(computePriceFromCost('100.00', { mode: 'fixed_markup', value: '25.0100' })).toBe('126.00');
    expect(computePriceFromCost('100.00', { mode: 'percent_markup', value: '40.0000' })).toBe('140.00');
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

describe('sizeFollowsMain (DEF-1111)', () => {
  const at = (amount: string | null, inheritRule?: boolean) => ({ inheritRule, price: { amount, special: false } });

  it('a size with no saved rule, or a rule that says so, follows when its price equals the main price or it has none', () => {
    for (const rule of [undefined, true]) {
      expect(sizeFollowsMain(at('199.00', rule), '199.00')).toBe(true);
      expect(sizeFollowsMain(at('199', rule), '199.00')).toBe(true); // the same money, written differently
      expect(sizeFollowsMain(at(null, rule), '199.00')).toBe(true);
      expect(sizeFollowsMain(at(null, rule), null)).toBe(true);
    }
  });

  it('a size whose price differs never follows, whatever its saved rule says', () => {
    for (const rule of [undefined, true, false]) {
      expect(sizeFollowsMain(at('299.00', rule), '199.00')).toBe(false);
      expect(sizeFollowsMain(at('199.01', rule), '199.00')).toBe(false);
      expect(sizeFollowsMain(at('299.00', rule), null)).toBe(false);
    }
  });

  it('a rule with inherit off never follows, even at the same price or with none', () => {
    expect(sizeFollowsMain(at('199.00', false), '199.00')).toBe(false);
    expect(sizeFollowsMain(at(null, false), '199.00')).toBe(false);
  });

  it('a size with a bundle, menu-hour or off-sale row never follows', () => {
    expect(sizeFollowsMain({ inheritRule: true, price: { amount: null, special: true } }, '199.00')).toBe(false);
    expect(sizeFollowsMain({ inheritRule: undefined, price: { amount: null, special: true } }, null)).toBe(false);
  });
});

describe('counterPriceOf', () => {
  type Row = Parameters<typeof counterPriceOf>[0][number];
  const row = (over: Partial<Row>): Row => ({ variantId: 'v1', channel: 'store', daypartId: null, withdrawn: false, pricingMode: 'fixed', amount: '199.00', bundleHeads: null, ...over });

  it('reads the plain all-day counter price of that variant only', () => {
    expect(counterPriceOf([row({ variantId: 'v2', amount: '299.00' }), row({})], 'v1')).toEqual({ amount: '199.00', special: false });
  });

  it('no counter row (an online price does not count) = no price, not special', () => {
    expect(counterPriceOf([], 'v1')).toEqual({ amount: null, special: false });
    expect(counterPriceOf([row({ channel: 'online' })], 'v1')).toEqual({ amount: null, special: false });
  });

  it('a bundle, a menu-hour price, a refill with no amount and a withdrawn row are special', () => {
    for (const over of [{ bundleHeads: 4 }, { daypartId: 'lunch' }, { amount: null }, { withdrawn: true, amount: null }]) {
      expect(counterPriceOf([row(over)], 'v1')).toEqual({ amount: null, special: true });
    }
  });
});
