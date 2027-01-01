import { describe, expect, it } from 'vitest';
import { packOf, pricesOfRule, type Pack, type PriceRule } from '../../src/shared/pack';

const SIX: Pack = { unit: 'pack', size: '6' };
const rule = (pricingMode: PriceRule['pricingMode'], figure: string): PriceRule => ({
  pricingMode,
  rate: pricingMode === 'fixed' ? figure : null,
  markupAmount: pricingMode === 'fixed_markup' ? figure : null,
  markupPercent: pricingMode === 'percent_markup' ? figure : null,
});

describe('T-795 both prices of a rule', () => {
  // Cost 10.005: one piece rounds to 13.51, so 6 x the rounded piece (81.06) differs from the exact pack (81.04).
  it('cost + %, per piece and marked per pack, rounds each price once from the exact figure', () => {
    const want = { piece: '13.51', pack: '81.04', below: false };
    expect(pricesOfRule(rule('percent_markup', '35'), '10.005', SIX, false)).toEqual(want);
    expect(pricesOfRule(rule('percent_markup', '35'), '10.005', SIX, true)).toEqual(want);
  });

  it('cost + amount per piece: the amount is added to each piece', () => {
    expect(pricesOfRule(rule('fixed_markup', '1.00'), '10.0033', SIX, false)).toEqual({ piece: '11.00', pack: '66.02', below: false });
  });

  it('cost + amount per pack: the amount is added once, and the piece is the exact pack over the size', () => {
    // exact pack = 10.0033 x 6 + 1.00 = 61.0198; piece = 10.16996..
    expect(pricesOfRule(rule('fixed_markup', '1.00'), '10.0033', SIX, true)).toEqual({ piece: '10.17', pack: '61.02', below: false });
  });

  it('fixed per piece', () => {
    expect(pricesOfRule(rule('fixed', '54.17'), undefined, SIX, false)).toEqual({ piece: '54.17', pack: '325.02', below: false });
  });

  it('fixed per pack', () => {
    expect(pricesOfRule(rule('fixed', '325.00'), undefined, SIX, true)).toEqual({ piece: '54.17', pack: '325.00', below: false });
  });

  it('no pack: only the piece price', () => {
    expect(pricesOfRule(rule('percent_markup', '50'), '7.77', null, false)).toEqual({ piece: '11.66', pack: null, below: false });
  });

  it('a fractional size', () => {
    expect(pricesOfRule(rule('fixed', '10.01'), undefined, { unit: 'sack', size: '2.5' }, false)?.pack).toBe('25.03');
  });

  it('a cost rule with no cost has no price; a discount below zero says so', () => {
    expect(pricesOfRule(rule('percent_markup', '10'), undefined, SIX, false)).toBeNull();
    expect(pricesOfRule(rule('fixed_markup', '-20'), '10', SIX, false)?.below).toBe(true);
  });
});

describe('T-795 packOf', () => {
  it('a container with a size is a pack; a measuring unit or an unusable size is not', () => {
    expect(packOf({ purchaseUnit: 'pack', purchaseFactor: '6.000000' })).toEqual(SIX);
    expect(packOf({ purchaseUnit: 'sack', purchaseFactor: '25.500000' })).toEqual({ unit: 'sack', size: '25.5' });
    expect(packOf({ purchaseUnit: 'kg', purchaseFactor: '1000' })).toBeNull();
    expect(packOf({ purchaseUnit: null, purchaseFactor: null })).toBeNull();
    expect(packOf({ purchaseUnit: 'box', purchaseFactor: '0.333333' })).toBeNull();
  });
});
